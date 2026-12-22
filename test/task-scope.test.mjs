import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { messages, createTranslator } from '../scripts/i18n.mjs'
import { assertExplicitScope, isSafeTouch, scopePath, insideTouches, scopeConflicts, sameProject, captureScopeBaseline, scopeEvidenceRequirement, verifyTaskScope } from '../scripts/task-scope.mjs'

function engineFixture(t, tasks, extra = {}, lang = 'en') {
  const home = mkdtempSync(join(tmpdir(), 'prumo-scope-engine-'))
  const root = join(home, 'root'), project = join(home, 'project')
  mkdirSync(root); mkdirSync(project)
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const source = join(root, 'plan.json')
  const plan = { name: 'Escopo aprovado', scopePolicy: 'explicit', planningMode: 'task', ...extra,
    tasks: tasks.map(task => ({ writeScope: 'files', touches: [task.id], title: task.id,
      validation: [{ kind: 'functional', run: 'node -e "process.exit(0)"', expect: 'O comportamento aprovado passa' }], ...task })) }
  const writePlan = () => writeFileSync(source, JSON.stringify(plan))
  writePlan()
  const engine = new URL('../scripts/engine.mjs', import.meta.url).pathname.replace(/^\/(?:([A-Za-z]:))/, '$1')
  const cliFrom = (cwd, ...args) => spawnSync(process.execPath, [engine, ...args], { cwd,
    env: { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: lang }, encoding: 'utf8', windowsHide: true, timeout: 30000 })
  const cli = (...args) => cliFrom(project, ...args)
  const ok = (...args) => { const r = cli(...args); assert.equal(r.status, 0, r.stdout + r.stderr); return r }
  const rejected = (pattern, ...args) => { const r = cli(...args); assert.notEqual(r.status, 0); assert.match(r.stdout + r.stderr, pattern); return r }
  const statePath = join(root, '.specs/graph/scope/state.json')
  return { plan, source, root, project, writePlan, cli, cliFrom, ok, rejected,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    save: value => writeFileSync(statePath, JSON.stringify(value)) }
}

test('início paralelo registra os dois escopos e orienta a revisão independente', t => {
  const f = engineFixture(t, [{ id: 'T1' }, { id: 'T2' }])
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  for (const id of ['T1', 'T2']) {
    f.ok('skip-discussion', id, '--reason', 'Escopo aprovado', '--confirmed-by-user')
    f.ok('skip-planning', id, '--reason', 'Contrato suficiente', '--confirmed-by-user')
  }
  assert.doesNotMatch(f.ok('start', 'T1', '--agent', 'executor-a').stdout, /If concurrent deliveries/)
  assert.match(f.ok('start', 'T2', '--agent', 'executor-b').stdout, /If concurrent deliveries.*validate T2.*--scope-evidence/)
  const state = f.state()
  assert.deepEqual(state.tasks.T1.attempts[0].concurrentScopes, [['T2']])
  assert.deepEqual(state.tasks.T2.attempts[0].concurrentScopes, [['T1']])
})

test('revisão somente leitura após checkout concorrente conclui na mesma tentativa com atribuição independente', t => {
  const f = engineFixture(t, [{ id: 'T1', writeScope: 'read-only', touches: [] }, { id: 'T2', touches: ['other'] }])
  const git = (...args) => {
    const result = spawnSync('git', ['-C', f.project, ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(f.project, 'other'), 'base'); git('add', '.'); git('commit', '-m', 'base')
  const initialHead = git('rev-parse', 'HEAD')
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  for (const id of ['T1', 'T2']) {
    f.ok('skip-discussion', id, '--reason', 'Escopo aprovado', '--confirmed-by-user')
    f.ok('skip-planning', id, '--reason', 'Contrato suficiente', '--confirmed-by-user')
    f.ok('start', id, '--agent', 'executor-' + id)
  }
  writeFileSync(join(f.project, 'other'), 'entrega concorrente'); git('add', '.'); git('commit', '-m', 'delivery')
  const deliveryHead = git('rev-parse', 'HEAD')
  git('checkout', '--detach', initialHead); git('checkout', '--detach', deliveryHead)
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.rejected(/scope-evidence/, 'validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional')
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional', '--summary', 'Verificação independente aprovada', '--scope-evidence', 'O revisor inspecionou other e atribuiu seu conteúdo à entrega concorrente registrada.')
  const reviewed = f.state().tasks.T1
  assert.equal(reviewed.attempts.length, 1)
  assert.deepEqual(reviewed.validations.at(-1).scopeCheck.excludedPaths, ['other'])
  assert.equal(reviewed.validations.at(-1).summary, 'Verificação independente aprovada')
  f.ok('done', 'T1')
  assert.equal(f.state().tasks.T1.state, 'done')
  assert.equal(f.state().tasks.T1.attempts.length, 1)
})

test('recusa de escopo resume o motivo e preserva separadamente o parecer enviado', t => {
  const f = engineFixture(t, [{ id: 'T1', touches: ['allowed'] }])
  assert.equal(spawnSync('git', ['init', f.project], { windowsHide: true }).status, 0)
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Escopo aprovado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Contrato suficiente', '--confirmed-by-user')
  f.ok('start', 'T1', '--agent', 'executor')
  writeFileSync(join(f.project, 'own-write'), 'alteração fora do contrato')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.rejected(/outside approved touches/, 'validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional', '--summary', 'Comandos passaram')
  const refused = f.state().tasks.T1.validations.at(-1)
  assert.equal(refused.ok, false)
  assert.match(refused.summary, /outside approved touches: own-write/)
  assert.equal(refused.submittedSummary, 'Comandos passaram')
})

test('projetos diferentes isolam caminhos, mas recursos compartilhados permanecem globais', () => {
  const a = { project: join(tmpdir(), 'repo-a'), touches: ['src'], sharedResources: [{ id: 'db', access: 'write' }] }
  const b = { project: join(tmpdir(), 'repo-b'), touches: ['src'], sharedResources: [{ id: 'db', access: 'read' }] }
  assert.deepEqual(scopeConflicts(a, b), { paths: [], resources: ['db'] })
  assert.deepEqual(scopeConflicts(a, { ...b, project: a.project }).paths, ['src'])
  assert.equal(sameProject(a, { touches: ['src'] }, a.project), true)
  assert.equal(sameProject({}, {}), true)
  // Comparar muitos pares não pode consultar o disco de novo para o mesmo projeto: isso fazia planos grandes levarem minutos.
  const native = fs.realpathSync.native, asked = []
  fs.realpathSync.native = path => { asked.push(path); return native(path) }
  try {
    const resolved = new Map(), project = tmpdir(), other = dirname(project)
    for (let i = 0; i < 5; i++) {
      assert.equal(sameProject({ project }, { project }, undefined, resolved), true)
      assert.deepEqual(scopeConflicts({ project, touches: ['a'] }, { project: other, touches: ['a'] }, undefined, resolved).paths, [])
    }
    assert.equal(asked.length, 2)
  } finally { fs.realpathSync.native = native }
  for (const project of ['', 'relative/repo', null, 1, '/repo\0'])
    assert.throws(() => assertExplicitScope({ project }), /absolute Git repository root/)
  assert.doesNotThrow(() => assertExplicitScope({ project: a.project }))
  assert.throws(() => assertExplicitScope({ writeScope: 'files', touches: ['../neighbor'] }, 'explicit'), /task.project.*absolute Git root/)
  assert.throws(() => assertExplicitScope({ writeScope: 'files', touches: ['../neighbor'] }, 'explicit'), /paths are relative to the task project, or the run project directory; for another repository declare task.project with its absolute Git root; touches must not contain \.\. or absolute paths/)
})

test('sincronização fora do projeto usa a raiz persistida ao comparar escopos implícitos e explícitos', t => {
  const f = engineFixture(t, [{ id: 'T1', touches: ['left'] }, { id: 'T2', touches: ['right'] }])
  f.plan.tasks[1].project = f.project
  f.writePlan()
  f.ok('init', '--plan', f.source, '--run', 'scope')
  const before = JSON.stringify(f.state())
  f.plan.tasks[0].touches = ['same']
  f.plan.tasks[1].touches = ['same']
  f.writePlan()
  const result = f.cliFrom(f.root, 'sync-plan', '--plan', f.source)
  assert.notEqual(result.status, 0)
  assert.match(result.stdout + result.stderr, /both touch/)
  assert.equal(JSON.stringify(f.state()), before)
})

test('pré-checagem de escopo evita comandos e recibos sem exigir evidência por simultaneidade apenas', t => {
  for (const lang of ['en', 'pt-BR']) for (const git of [false, true]) {
    const f = engineFixture(t, [{ id: 'T1', touches: ['checked'], validation: [{ kind: 'functional',
      run: 'node -e "require(\'node:fs\').writeFileSync(\'checked\',\'resultado\')"', expect: 'A entrega atende o contrato' }] }], {}, lang)
    const marker = join(f.root, 'command-ran').replace(/\\/g, '/')
    f.plan.tasks[0].validation[0].run = `node -e "require('node:fs').writeFileSync('${marker}','resultado')"`
    f.writePlan()
    if (git) assert.equal(spawnSync('git', ['init', f.project], { windowsHide: true }).status, 0)
    f.ok('init', '--plan', f.source, '--run', 'scope')
    f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
    f.ok('skip-discussion', 'T1', '--reason', 'Aprovado', '--confirmed-by-user')
    f.ok('skip-planning', 'T1', '--reason', 'Escopo suficiente', '--confirmed-by-user')
    f.ok('start', 'T1', '--agent', 'executor')
    f.ok('review', 'T1', '--agent', 'reviewer')
    if (git) {
      const state = f.state()
      state.tasks.T1.attempts[0].concurrentScopes = [['other']]
      f.save(state)
      assert.equal(scopeEvidenceRequirement(state.tasks.T1, state.tasks.T1.attempts[0].scopeBaseline, [['other']]), null)
      writeFileSync(join(f.project, 'other'), 'Entrega simultânea')
    }
    const statePath = join(f.root, '.specs/graph/scope/state.json')
    const eventsPath = join(f.root, '.specs/graph/scope/events.ndjson')
    const before = readFileSync(statePath), events = readFileSync(eventsPath)
    const refused = f.rejected(/--scope-evidence/, 'validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Conferido')
    assert.match(refused.stdout + refused.stderr, lang === 'en' ? /no checks or receipt were recorded/ : /nenhum comando nem recibo foi registrado/)
    assert.deepEqual(readFileSync(statePath), before)
    assert.deepEqual(readFileSync(eventsPath), events)
    assert.equal(fs.existsSync(marker), false)
    f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Conferido', '--scope-evidence', 'Atribuição independente dos arquivos inspecionados')
    assert.equal(fs.existsSync(marker), true)
    assert.equal(f.state().tasks.T1.validations.at(-1).ok, true)
  }
})

test('execução usa o projeto aprovado sem cwd e valida a entrega no repositório correto', async t => {
  const f = engineFixture(t, [{ id: 'T1', touches: ['src'] }, { id: 'T2', touches: ['src'] }])
  const repoB = join(f.project, '..', 'neighbor')
  mkdirSync(repoB)
  for (const repo of [f.project, repoB]) {
    assert.equal(spawnSync('git', ['init', repo], { encoding: 'utf8', windowsHide: true }).status, 0)
    mkdirSync(join(repo, 'src'))
  }
  f.plan.tasks[0].project = f.project
  f.plan.tasks[1].project = repoB
  f.writePlan()
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  for (const id of ['T1', 'T2']) {
    f.ok('skip-discussion', id, '--reason', 'Contrato aprovado', '--confirmed-by-user')
    f.ok('skip-planning', id, '--reason', 'Escopo suficiente', '--confirmed-by-user')
    f.ok('start', id, '--agent', `executor-${id}`)
  }
  assert.equal(f.state().tasks.T2.attempts[0].scopeBaseline.cwd, fs.realpathSync.native(repoB))
  assert.deepEqual(f.state().tasks.T2.attempts[0].concurrentScopes, [])
  writeFileSync(join(repoB, 'src', 'result.txt'), 'Entrega aprovada')
  f.ok('review', 'T2', '--agent', 'revisor')
  f.ok('validate', 'T2', '--ok', '--evidence', 'Entrega conferida')
  assert.deepEqual(f.state().tasks.T2.validations.at(-1).scopeCheck.paths, ['src/result.txt'])
  assert.match(f.ok('validate', 'T2', '--ok', '--cwd', f.project, '--evidence', 'Inspeção na raiz aprovada').stdout, /differs from task project/)
  const { contractDrift } = await import('../scripts/contract-drift.mjs')
  f.plan.tasks[1].project = f.project
  assert.ok(contractDrift(f.state(), { plan: f.plan }).tasks.find(task => task.task === 'T2').fields.includes('project'))
})

test('projeto inacessível recusa início sem criar tentativa', t => {
  const f = engineFixture(t, [{ id: 'T1', project: join(tmpdir(), 'prumo-root-that-does-not-exist') }])
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Aprovado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Escopo suficiente', '--confirmed-by-user')
  f.rejected(/accessible Git repository root/, 'start', 'T1', '--agent', 'executor')
  assert.equal(f.state().tasks.T1.attempts.length, 0)
})

test('motor recusa limites e escopos inválidos e serializa recursos compartilhados de escrita', t => {
  const f = engineFixture(t, [{ id: 'T1' }, { id: 'T2' }])
  for (const maxAgents of [0, -1, 1.5, '3', null]) {
    f.plan.maxAgents = maxAgents; f.writePlan()
    f.rejected(/maxAgents must be a positive integer/, 'init', '--plan', f.source, '--run', 'invalid')
  }
  delete f.plan.maxAgents
  delete f.plan.tasks[0].writeScope; f.writePlan()
  f.rejected(/explicit scope requires writeScope/, 'init', '--plan', f.source, '--run', 'invalid')
  f.plan.tasks[0].writeScope = 'files'
  f.plan.tasks[0].sharedResources = [{ id: 'database', access: 'read' }]
  f.plan.tasks[1].sharedResources = [{ id: 'database', access: 'write' }]
  f.writePlan()
  f.rejected(/T1 reads and T2 writes shared resources: database/, 'init', '--plan', f.source, '--run', 'invalid')
  f.ok('init', '--plan', f.source, '--run', 'scope', '--allow-overlap')
  assert.deepEqual(f.state().tasks.T1.sharedResources, [{ id: 'database', access: 'read' }])
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  for (const id of ['T1', 'T2']) {
    f.ok('skip-discussion', id, '--reason', 'Contrato confirmado', '--confirmed-by-user')
    f.ok('skip-planning', id, '--reason', 'Escopo suficiente', '--confirmed-by-user')
  }
  f.ok('start', 'T1', '--agent', 'executor-one')
  f.rejected(/Execution scope conflicts with T1: database/, 'start', 'T2', '--agent', 'executor-two')
  f.ok('block', 'T1', '--reason', 'Recurso externo pendente')
  const historical = f.state()
  delete historical.tasks.T1.attempts.at(-1).concurrentScopes
  f.save(historical)
  f.ok('unblock', 'T1')
  assert.deepEqual(f.state().tasks.T1.attempts.at(-1).concurrentScopes, [])
  delete f.plan.scopePolicy; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--allow-overlap')
  assert.equal(f.state().plan.scopePolicy, 'explicit', 'sincronizar plano antigo não pode remover a regra de escopo')
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('init', '--plan', f.source, '--run', 'ordered')
  f.plan.tasks[0].deps = ['T2']; delete f.plan.tasks[1].deps; f.writePlan()
  f.ok('init', '--plan', f.source, '--run', 'reverse-ordered')
})

test('init lista todos os pares e distingue leitura contra escrita de escrita contra escrita', t => {
  // Qualquer escritor de um recurso compartilhado continua exigindo ordem em relação a leitores e outros
  // escritores; a mensagem só precisa dizer qual tarefa lê e qual escreve para orientar a dependência certa.
  const tasks = [
    { id: 'T1', sharedResources: [{ id: 'svc:x', access: 'write' }] },
    { id: 'T2', sharedResources: [{ id: 'svc:x', access: 'write' }] },
    { id: 'T3', writeScope: 'read-only', touches: [], sharedResources: [{ id: 'svc:z', access: 'read' }] },
    { id: 'T4', sharedResources: [{ id: 'svc:z', access: 'write' }] },
    { id: 'T5', sharedResources: [{ id: 'svc:z', access: 'write' }] },
    { id: 'T6', writeScope: 'read-only', touches: [], sharedResources: [{ id: 'svc:w', access: 'read' }] },
    { id: 'T7', writeScope: 'read-only', touches: [], sharedResources: [{ id: 'svc:w', access: 'read' }] },
  ]
  const en = engineFixture(t, tasks)
  const output = en.rejected(/T1 and T2 share write resources: svc:x/, 'init', '--plan', en.source, '--run', 'pairs')
  const text = output.stdout + output.stderr
  assert.match(text, /T3 reads and T4 writes shared resources: svc:z/)
  assert.match(text, /T3 reads and T5 writes shared resources: svc:z/)
  assert.match(text, /T4 and T5 share write resources: svc:z/)
  assert.doesNotMatch(text, /T3 and T[45] share write resources/)
  assert.doesNotMatch(text, /T6|T7/, 'leitores do mesmo recurso podem rodar em paralelo')
  const pt = engineFixture(t, [
    { id: 'T1', sharedResources: [{ id: 'svc:z', access: 'write' }] },
    { id: 'T2', writeScope: 'read-only', touches: [], sharedResources: [{ id: 'svc:z', access: 'read' }] },
  ], {}, 'pt-BR')
  const ptText = pt.rejected(/T2 lê e T1 escreve recursos compartilhados: svc:z/, 'init', '--plan', pt.source, '--run', 'pairs')
  assert.doesNotMatch(ptText.stdout + ptText.stderr, /compartilham recursos de escrita/)
})

test('sem Git, execução exige evidência independente e done reconfere a atribuição do revisor', t => {
  const f = engineFixture(t, [{ id: 'T1' }])
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Contrato confirmado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Escopo suficiente', '--confirmed-by-user')
  f.rejected(/not running or reviewing/, 'validate', 'T1', '--ok', '--evidence', 'Ainda não executada')
  f.ok('start', 'T1', '--agent', 'executor')
  f.rejected(/independent reviewer/, 'validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional')
  f.ok('review', 'T1', '--agent', 'reviewer')
  const beforeMissingEvidence = JSON.stringify(f.state())
  f.rejected(/--scope-evidence/, 'validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional')
  assert.equal(JSON.stringify(f.state()), beforeMissingEvidence)
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional', '--scope-evidence', 'Inspeção independente dos arquivos entregues')
  assert.equal(f.state().tasks.T1.validations.at(-1).scopeCheck.method, 'independent-review')
  const receipt = f.state()
  f.ok('done', 'T1')
  assert.equal(f.state().tasks.T1.state, 'done')
  receipt.tasks.T1.validations.at(-1).scopeCheck.agent = 'other-reviewer'
  f.save(receipt)
  f.rejected(/independent reviewer/, 'done', 'T1')
  receipt.tasks.T1.validations.at(-1).scopeCheck.independentEvidence = { agent: 'reviewer', evidence: 'Inspeção independente confirmada' }
  f.save(receipt)
  f.ok('done', 'T1')
  assert.equal(f.state().tasks.T1.state, 'done')
})

test('validação do executor sem revisão obrigatória ainda confere escopo Git antes de concluir', t => {
  const f = engineFixture(t, [{ id: 'T1', touches: ['delivery'] }], { requireReview: false })
  assert.equal(spawnSync('git', ['-C', f.project, 'init']).status, 0)
  f.ok('init', '--plan', f.source, '--run', 'scope')
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Contrato confirmado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Escopo suficiente', '--confirmed-by-user')
  f.ok('start', 'T1', '--agent', 'executor')
  writeFileSync(join(f.project, 'delivery'), 'Resultado verificado')
  const printed = f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'Verificação funcional e conferência Git')
  assert.match(printed.stdout, /Scope check: method git; paths: delivery; excluded paths: none/)
  assert.equal(f.state().tasks.T1.validations.at(-1).by, 'executor')
  assert.equal(f.state().tasks.T1.validations.at(-1).scopeCheck.method, 'git')
  f.ok('done', 'T1')
  assert.equal(f.state().tasks.T1.state, 'done')
})

test('contratos explícitos exigem escopo seguro e mantêm contratos históricos', () => {
  assert.doesNotThrow(() => assertExplicitScope({}))
  for (const task of [{ writeScope: 'files', touches: ['src'] }, { writeScope: 'read-only', touches: [] }, { writeScope: 'unknown', touches: [] }]) assert.doesNotThrow(() => assertExplicitScope(task, 'explicit'))
  assert.throws(() => assertExplicitScope({}, 'invalid'))
  assert.throws(() => assertExplicitScope({}, 'explicit'))
  for (const touches of [null, ['../x'], ['/x'], ['C:x'], [''], [1], ['a\0b']]) assert.throws(() => assertExplicitScope({ writeScope: 'files', touches }, 'explicit'))
  assert.throws(() => assertExplicitScope({ writeScope: 'files', touches: [] }, 'explicit'))
  assert.throws(() => assertExplicitScope({ writeScope: 'read-only', touches: ['x'] }, 'explicit'))
  for (const sharedResources of [null, [null], [{ id: '' }], [{ id: 'x', access: 'bad' }]]) assert.throws(() => assertExplicitScope({ sharedResources }))
  assert.doesNotThrow(() => assertExplicitScope({ sharedResources: [{ id: 'db', access: 'read' }] }))
  assert.equal(scopePath('./src\\file'), 'src/file')
  assert.equal(insideTouches('src/file', ['src']), true)
  assert.equal(insideTouches('src2/file', ['src']), false)
  assert.equal(insideTouches('any', ['.']), true)
  assert.equal(insideTouches('SRC/file', ['src']), process.platform === 'win32')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  try {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    assert.equal(insideTouches('SRC/file', ['src']), false)
    Object.defineProperty(process, 'platform', { value: 'win32' })
    assert.equal(insideTouches('SRC/file', ['src']), true)
  } finally { Object.defineProperty(process, 'platform', platform) }
})

test('repositório aninhado criado ou removido durante a entrega exige evidência independente', t => {
  const base = fs.realpathSync.native(tmpdir()), cwd = mkdtempSync(join(base, 'prumo-scope-new-nested-'))
  t.after(() => { assert.equal(dirname(fs.realpathSync.native(cwd)), base); rmSync(cwd, { recursive: true, force: true }) })
  const git = (directory, ...args) => {
    const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }
  git(cwd, 'init')
  const baseline = captureScopeBaseline(cwd)
  assert.equal(baseline.method, 'git')
  assert.equal(baseline.nestedRepositories, undefined)
  const nested = join(cwd, 'nested')
  mkdirSync(nested); git(nested, 'init'); writeFileSync(join(nested, 'delivery.txt'), 'entrega')
  const task = { agent: 'executor', writeScope: 'files', touches: ['nested'] }
  assert.match(scopeEvidenceRequirement(task, baseline), /Nested repositories/)
  assert.throws(() => verifyTaskScope(task, baseline), /Nested repositories.*independent/)
  const evidence = { agent: 'reviewer', evidence: 'Raiz Git e inventário de nested inspecionados separadamente' }
  assert.throws(() => verifyTaskScope(task, baseline, { ...evidence, agent: task.agent }), /independent/)
  const result = verifyTaskScope(task, baseline, evidence)
  assert.deepEqual(result.paths, ['nested'])
  assert.deepEqual(result.independentEvidence, evidence)
  const nestedBaseline = captureScopeBaseline(cwd)
  assert.equal(dirname(fs.realpathSync.native(nested)), cwd)
  rmSync(nested, { recursive: true, force: true })
  assert.throws(() => verifyTaskScope(task, nestedBaseline), /Nested repositories.*independent/)
  const removedEvidence = { ...evidence, evidence: 'Remoção de nested conferida contra o inventário inicial' }
  const removed = verifyTaskScope(task, nestedBaseline, removedEvidence)
  assert.deepEqual(removed.paths, ['nested'])
  assert.deepEqual(removed.independentEvidence, removedEvidence)
})

test('nomes especiais de arquivos continuam visíveis na conferência do escopo', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prumo-scope-proto-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['-C', cwd, 'init']).status, 0)
  const baseline = captureScopeBaseline(cwd)
  writeFileSync(join(cwd, '__proto__'), 'delivery')
  assert.equal(Object.hasOwn(captureScopeBaseline(cwd).files, '__proto__'), true)
  assert.throws(() => verifyTaskScope({ writeScope: 'files', touches: ['src'] }, baseline), /outside approved touches: __proto__/)
})

test('recusa de escopo explica outra tarefa, nova tentativa e que --force nao se aplica em en e pt-BR', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prumo-scope-message-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['-C', cwd, 'init']).status, 0)
  const baseline = captureScopeBaseline(cwd)
  writeFileSync(join(cwd, 'outside.txt'), 'delivery')
  const current = captureScopeBaseline(cwd)
  let message
  try { verifyTaskScope({ writeScope: 'files', touches: ['src'] }, baseline) } catch (caught) { message = caught.message }
  const context = `unavailable; baseline branch ${baseline.branch}; current branch ${current.branch}. File scope digests: outside.txt: baseline absent; current ${current.files['outside.txt']}`
  assert.equal(message, 'Delivery changes are outside approved touches: outside.txt. These changes may belong to another task or be absorbed by a new attempt; --force does not apply to scope. Git scope context: baseline HEAD unavailable; current HEAD ' + context + '. HEAD changes alone do not establish authorship.')
  const pt = createTranslator(messages, 'pt-BR')
  const expected = 'Mudanças da entrega fora dos touches aprovados: outside.txt. Essas mudanças podem pertencer a outra tarefa ou ser absorvidas por uma nova tentativa; --force não se aplica ao escopo. Contexto Git do escopo: HEAD inicial unavailable; HEAD atual ' + context + '. Mudanças de HEAD, isoladamente, não comprovam autoria.'
  assert.equal(pt(message), expected)
  assert.equal(pt('[prumo] ERROR: ' + message), '[prumo] ERRO: ' + expected)
})

test('recursos aceitam leituras concorrentes e serializam qualquer escrita', () => {
  assert.deepEqual(scopeConflicts({}, {}), { paths: [], resources: [] })
  const a = { touches: ['src'], sharedResources: [{ id: 'db', access: 'read' }] }
  assert.deepEqual(scopeConflicts(a, { touches: ['src/file'], sharedResources: [{ id: 'db', access: 'read' }] }), { paths: ['src'], resources: [] })
  assert.deepEqual(scopeConflicts(a, { touches: ['src2'], sharedResources: [{ id: 'db', access: 'write' }] }), { paths: [], resources: ['db'] })
  assert.deepEqual(scopeConflicts({ touches: ['src/file'], sharedResources: [{ id: 'db', access: 'write' }] }, a), { paths: ['src/file'], resources: ['db'] })
  assert.deepEqual(scopeConflicts(a, { sharedResources: [{ id: 'different', access: 'write' }] }).resources, [])
  assert.deepEqual(scopeConflicts(a, {}), { paths: [], resources: [] })
})

test('Git confere novos, removidos e alterados sem atribuir sujeira anterior inalterada', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prumo-scope-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => { const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr) }
  git('init'); writeFileSync(join(cwd, 'old'), 'old'); git('add', 'old')
  writeFileSync(join(cwd, 'dirty'), 'preexisting')
  const baseline = captureScopeBaseline(cwd)
  assert.equal(baseline.method, 'git', baseline.limitation)
  const task = { agent: 'executor', writeScope: 'files', touches: ['old', 'new'] }
  writeFileSync(join(cwd, 'new'), 'new'); rmSync(join(cwd, 'old'))
  assert.deepEqual(verifyTaskScope(task, baseline).paths, ['old', 'new'])
  writeFileSync(join(cwd, 'dirty'), 'changed')
  assert.throws(() => verifyTaskScope(task, baseline), /outside/)
  const evidence = { agent: 'reviewer', evidence: 'Outro executor alterou dirty, conforme revisão independente' }
  assert.throws(() => verifyTaskScope(task, baseline, evidence), /outside/)
  assert.deepEqual(verifyTaskScope(task, baseline, evidence, [['dirty']]).excludedPaths, ['dirty'])
  assert.throws(() => verifyTaskScope(task, baseline, { ...evidence, agent: 'executor' }, [['dirty']]), /outside/)
  assert.throws(() => verifyTaskScope({ ...task, writeScope: 'read-only' }, baseline), /outside/)
  mkdirSync(join(cwd, 'nested'))
  assert.equal(captureScopeBaseline(join(cwd, 'nested')).method, 'unavailable')
  writeFileSync(join(cwd, 'nested/file'), 'nested')
  const originalStat = fs.lstatSync
  const statMock = t.mock.method(fs, 'lstatSync', (path, options) => {
    if (String(path).endsWith('nested')) return { isSymbolicLink: () => true }
    return originalStat(path, options)
  }); syncBuiltinESMExports()
  assert.match(captureScopeBaseline(cwd).limitation, /symbolic link/)
  statMock.mock.restore(); syncBuiltinESMExports()
  const readMock = t.mock.method(fs, 'readSync', () => { throw new Error('read failed') }); syncBuiltinESMExports()
  assert.match(captureScopeBaseline(cwd).limitation, /read failed/)
  readMock.mock.restore(); syncBuiltinESMExports()
  const directoryMock = t.mock.method(fs, 'lstatSync', () => ({ isDirectory: () => true, isSymbolicLink: () => false })); syncBuiltinESMExports()
  assert.match(captureScopeBaseline(cwd).limitation, /submodule/)
  directoryMock.mock.restore(); syncBuiltinESMExports()
  const linkMock = t.mock.method(fs, 'lstatSync', (path, options) => String(path).endsWith('dirty') ? { isDirectory: () => false, isSymbolicLink: () => true, mode: 0 } : originalStat(path, options))
  const targetMock = t.mock.method(fs, 'readlinkSync', () => 'target'); syncBuiltinESMExports()
  assert.equal(captureScopeBaseline(cwd).method, 'git')
  linkMock.mock.restore(); targetMock.mock.restore(); syncBuiltinESMExports()
})

test('ausência de Git requer evidência independente e mantém limitação explícita', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prumo-no-git-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  assert.equal(captureScopeBaseline().method, 'unavailable')
  const baseline = captureScopeBaseline(cwd)
  assert.equal(baseline.method, 'unavailable')
  const task = { agent: 'executor' }
  assert.throws(() => verifyTaskScope(task, baseline), /independent reviewer/)
  assert.throws(() => verifyTaskScope(task, baseline, { agent: 'executor', evidence: 'inspected' }), /independent reviewer/)
  const receipt = verifyTaskScope(task, baseline, { agent: 'reviewer', evidence: 'inspected paths' })
  assert.equal(receipt.method, 'independent-review')
  assert.ok(receipt.limitation)
  assert.equal(verifyTaskScope(task, undefined, { agent: 'reviewer', evidence: 'inspected' }).method, 'independent-review')
})

test('motor mantém paralelismo disjunto com revisão de atribuição e rejeita entrega externa', t => {
  const home = mkdtempSync(join(tmpdir(), 'prumo-scope-cli-')), root = join(home, 'storage'), cwd = join(home, 'project')
  mkdirSync(root); mkdirSync(cwd)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['-C', cwd, 'init']).status, 0)
  const plan = { name: 'Escopo verificável', scopePolicy: 'explicit', planningMode: 'task', tasks: [
    { id: 'T1', title: 'Primeiro arquivo', touches: ['one', 'src'], writeScope: 'files' },
    { id: 'T2', title: 'Segundo arquivo', touches: ['two', 'src2'], writeScope: 'files' },
    { id: 'T3', title: 'Escopo pendente', touches: [], writeScope: 'unknown' },
  ].map(task => ({ ...task, validation: [{ kind: 'functional', run: 'node -e "process.exit(0)"', expect: 'O comportamento é válido' }] })) }
  const source = join(root, 'plan.json'); writeFileSync(source, JSON.stringify(plan))
  const engine = new URL('../scripts/engine.mjs', import.meta.url)
  const cli = (...args) => spawnSync(process.execPath, [engine.pathname.replace(/^\/(?:([A-Za-z]:))/, '$1'), ...args], { cwd, env: { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: 'en' }, encoding: 'utf8' })
  const ok = (...args) => { const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr); return result }
  const reject = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern) }
  ok('init', '--plan', source, '--run', 'scope')
  writeFileSync(source, JSON.stringify({ ...plan, tasks: plan.tasks.map(task => task.id === 'T2' ? { ...task, touches: ['SRC'] } : task) }))
  if (process.platform === 'win32') reject(/both touch/, 'init', '--plan', source, '--run', 'alias')
  else ok('init', '--plan', source, '--run', 'alias')
  writeFileSync(source, JSON.stringify(plan))
  // A criação de outro cenário não deve mudar o alvo dos comandos desta regressão.
  writeFileSync(join(root, '.specs/graph/CURRENT'), 'scope')
  for (const id of ['T1', 'T2', 'T3']) { ok('skip-discussion', id, '--reason', 'Escopo aprovado', '--confirmed-by-user'); ok('skip-planning', id, '--reason', 'Contrato suficiente', '--confirmed-by-user') }
  reject(/scope/i, 'start', 'T3', '--agent', 'unknown')
  ok('start', 'T1', '--agent', 'first'); ok('block', 'T1', '--reason', 'Aguardando recurso')
  ok('start', 'T2', '--agent', 'second'); ok('unblock', 'T1')
  writeFileSync(join(cwd, 'one'), 'first'); writeFileSync(join(cwd, 'two'), 'second')
  ok('review', 'T1', '--agent', 'reviewer-one')
  reject(/outside/, 'validate', 'T1', '--ok', '--cwd', cwd, '--evidence', 'Inspecionado')
  const printed = ok('validate', 'T1', '--ok', '--cwd', cwd, '--evidence', 'Inspecionado', '--scope-evidence', 'two foi entregue por second; one está dentro do escopo')
  assert.match(printed.stdout, /Scope check: method git; paths: one, two; excluded paths: two/)
  const statePath = join(root, '.specs/graph/scope/state.json'), state = () => JSON.parse(readFileSync(statePath))
  assert.deepEqual(state().tasks.T1.validations.at(-1).scopeCheck.excludedPaths, ['two'])
  writeFileSync(join(cwd, 'external'), 'out of scope')
  reject(/outside/, 'done', 'T1')
  reject(/outside approved touches: external/, 'validate', 'T1', '--ok', '--cwd', cwd, '--evidence', 'Inspecionado', '--scope-evidence', 'Declaração independente não autoriza external')
  rmSync(join(cwd, 'external'))
  ok('validate', 'T1', '--ok', '--cwd', cwd, '--evidence', 'Inspecionado', '--scope-evidence', 'two foi entregue por second')
  writeFileSync(join(cwd, 'one'), 'changed after validation')
  reject(/changed after scope validation/, 'done', 'T1')
  ok('block', 'T1', '--reason', 'A entrega mudou e requer nova inspeção independente')
  ok('unblock', 'T1', '--reviewer', 'reviewer-one')
  ok('validate', 'T1', '--ok', '--cwd', cwd, '--evidence', 'Inspecionado', '--scope-evidence', 'two foi entregue por second'); ok('done', 'T1')
  const graph = JSON.parse(ok('graph').stdout)
  assert.equal(graph.derived.T3.executionReadiness.ready, false)
  assert.ok(graph.derived.T3.executionReadiness.reasons.some(reason => reason.code === 'scope_unknown'))
  ok('fail', 'T2', '--reason', 'Correção necessária'); ok('retry', 'T2'); ok('start', 'T2', '--agent', 'second-retry')
  assert.deepEqual(state().tasks.T2.attempts.at(-1).concurrentScopes, [])
})

test('isSafeTouch accepts repository-relative paths and refuses each unsafe shape on its own', () => {
  for (const value of ['src', 'a/b.txt', 'a\\b', '.']) assert.equal(isSafeTouch(value), true, value)
  // One refusal per operand of the rule, so each branch is exercised: type, empty, absolute or drive, NUL byte and parent segment.
  for (const value of [7, ' ', '/abs', '\\abs', 'C:/win', 'a\0b', '../x', 'a\\..\\b']) assert.equal(isSafeTouch(value), false, String(value))
})
