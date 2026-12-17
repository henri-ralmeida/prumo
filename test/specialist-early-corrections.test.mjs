import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixtures/approved-graph.mjs'
import { inconclusive, isolation, proven } from './fixtures/investigation.mjs'

const ENVIRONMENT = 'Isolated fixture, plus staging at https://staging.example.test'

/** Entrega com a parte funcional pronta (T1) e só a publicação (T2) e a conferência depois dela (T3) em aberto. */
function beforePublication(t, proofs = [proven]) {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2', deps: ['T1'] }, { id: 'T3', deps: ['T2'] }] })
  const path = name => join(f.home, name), read = (...args) => JSON.parse(f.ok(...args))
  f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'builder')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--evidence', 'ok', '--summary', 'ok', '--cwd', f.project)
  f.ok('done', 'T1')
  f.ok('qa-propose', '--environment', ENVIRONMENT, '--allow-in-progress', '--out', path('contract.json'))
  const started = f.ok('qa-start', '--contract', path('contract.json'), '--agent', 'qa', '--confirmed-by-user')
  const contract = JSON.parse(readFileSync(path('contract.json'), 'utf8'))
  writeFileSync(path('report.json'), JSON.stringify({
    attempt: 1, delivery: contract.delivery, summary: 'Divergences recorded.', isolation,
    results: contract.scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: proofs.map((proof, index) => ({ id: 'Q' + (index + 1), title: 'Correct the order', expected: 'One confirmation', observed: 'Two confirmations',
      severity: 'medium', evidence: 'Synthetic order', scenarios: contract.scenarios.map(item => item.id), proof })),
  }))
  f.ok('qa-finish', '--report', path('report.json'))
  const fixPlan = (...args) => ['qa-fix-plan', '--attempt', '1', '--findings', 'Q1', '--test-command', 'node --version', ...args]
  const apply = (file, ...args) => ['sync-plan', '--plan', file, '--propose', '--complete-qa', '1', '--confirmed-by-user', ...args]
  return { f, path, read, started, fixPlan, apply }
}

test('o relatório antecipado cria correções sem esperar o fim, e a publicação espera por elas quando a pessoa escolhe', t => {
  const { f, path, read, fixPlan, apply } = beforePublication(t)
  assert.deepEqual(read('qa-status').holdable, ['T2', 'T3'])
  f.rejects(/have not started can wait.*T2, T3/, ...fixPlan('--before', 'T1'))
  f.ok(...fixPlan('--before', 'T2,T3', '--out', path('fixes.json')))
  const changed = JSON.parse(readFileSync(path('fixes.json'), 'utf8'))
  changed.tasks.find(task => task.id === 'T2').deps = ['T1']
  writeFileSync(path('changed.json'), JSON.stringify(changed))
  f.rejects(/proposal changed/, ...apply(path('changed.json')))
  const before = f.state().tasks
  f.ok(...apply(path('fixes.json')))
  const { tasks } = f.state()
  assert.deepEqual(tasks.T4.tags, ['qa-finding:1:Q1', 'qa-fix'])
  assert.deepEqual([tasks.T2.deps, tasks.T3.deps], [['T1', 'T4'], ['T2']], 'A publicação espera a correção; o que vem depois dela já espera por ela')
  assert.deepEqual(tasks.T1, before.T1, 'A entrega aprovada não muda')
  const view = read('qa-status')
  assert.equal(view.state, 'corrections')
  assert.equal(view.partial, true, 'A verificação final continua disponível depois da entrega')
  f.rejects(/current finished QA review/, ...fixPlan())
})

test('com outra tarefa em andamento, o relatório continua valendo e a correção entra ao lado dela', t => {
  const { f, path, read, fixPlan, apply } = beforePublication(t)
  f.skipTaskPlan('T2')
  f.ok('start', 'T2', '--agent', 'builder-2')
  assert.equal(read('qa-status').state, 'partial', 'O que estava em aberto pode andar sem invalidar o que foi verificado')
  assert.deepEqual(read('qa-status').holdable, ['T3'])
  f.rejects(/have not started can wait.*T3/, ...fixPlan('--before', 'T2'))
  f.ok(...fixPlan('--out', path('fixes.json')))
  f.ok(...apply(path('fixes.json')))
  const { tasks } = f.state()
  assert.deepEqual([tasks.T2.state, tasks.T2.deps, tasks.T3.deps, tasks.T4.phase], ['running', ['T1'], ['T2'], 'FQA'])
})

test('se a tarefa verificada mudar, o relatório antecipado deixa de criar correções', async t => {
  const { f, path } = beforePublication(t)
  const { qaReviewView, qaCorrectionPlan } = await import('../scripts/qa-review.mjs')
  const state = f.state()
  state.tasks.T1.summary = 'Outra entrega'
  assert.equal(qaReviewView(state).state, 'outdated')
  assert.throws(() => qaCorrectionPlan(state, { attempt: '1', findings: 'Q1', testCommand: 'node --version' }), /current finished QA review/)
  assert.ok(path('report.json'))
})

test('dúvida do relatório antecipado pode ser resolvida e até lá segura as correções', t => {
  const { f, path, read, fixPlan } = beforePublication(t, [proven, inconclusive])
  f.rejects(/Settle these inconclusive findings.*Q2/, ...fixPlan())
  f.ok('finding-resolve', '--role', 'qa', '--attempt', '1', '--finding', 'Q2', '--decision', 'Not now', '--set-aside', '--confirmed-by-user')
  assert.equal(read('qa-status').state, 'partial')
  f.ok(...fixPlan('--out', path('fixes.json')))
})

test('o Spec Segurança também corrige antes do fim, e a auditoria da entrega pronta continua disponível', t => {
  const { f, path, read } = beforePublication(t), local = 'http://localhost:3000'
  f.ok('audit-propose', '--environment', local, '--allow-in-progress', '--out', path('audit.json'))
  f.ok('audit-start', '--contract', path('audit.json'), '--agent', 'auditor', '--environment', local, '--allow-in-progress', '--confirmed-by-user')
  writeFileSync(path('audit-report.json'), JSON.stringify({ summary: 'Local audit completed', environment: local, isolation,
    findings: [['F1', proven], ['F2', inconclusive]].map(([id, proof]) => ({ id, severity: 'low', title: 'Missing header ' + id, cwe: 'CWE-693', taskRefs: ['T1'], attackPath: 'Inspect the response',
      evidence: 'Header absent', reproduction: 'Read the response', remediation: 'Send the header', proof })) }))
  f.ok('audit-finish', '--report', path('audit-report.json'))
  const plan = (...args) => ['audit-fix-plan', '--attempt', '1', '--findings', 'F1', '--test-command', 'node --version', ...args]
  f.rejects(/Settle these inconclusive findings.*F2/, ...plan())
  f.ok('finding-resolve', '--role', 'security', '--attempt', '1', '--finding', 'F2', '--decision', 'Not now', '--set-aside', '--confirmed-by-user')
  assert.equal(read('audit-status').state, 'partial', 'Resolver a dúvida não encerra a auditoria')
  f.ok(...plan('--before', 'T2', '--out', path('security.json')))
  f.ok('sync-plan', '--plan', path('security.json'), '--propose', '--complete-audit', '1', '--confirmed-by-user', '--confirm-invalidation')
  const { tasks, securityAudit } = f.state()
  assert.deepEqual([tasks.T4.phase, tasks.T4.tags[0], tasks.T2.deps], ['FS', 'security-finding:1:F1', ['T1', 'T4']])
  assert.equal(securityAudit.state, 'partial')
  assert.equal(read('audit-status').earlyCorrections, undefined, 'O mesmo relatório não cria as correções duas vezes')
  f.rejects(/no blocked security audit|Select unique open findings/, ...plan())
})

test('a abertura do Spec QA mostra o que foi aprovado, e o arquivo repetido explica o que fazer', t => {
  const { f, path, started } = beforePublication(t)
  // Um contrato antigo só é percebido se a abertura disser onde e o que será testado.
  assert.match(started, /https:\/\/staging\.example\.test/)
  assert.match(started, /Scenarios: 1/)
  assert.match(started, /Early check.*T2, T3/)
  const before = readFileSync(path('contract.json'), 'utf8')
  const repeated = f.cli('qa-propose', '--environment', 'Another place', '--allow-in-progress', '--out', path('contract.json'))
  assert.notEqual(repeated.status, 0)
  assert.match(repeated.stderr, /contract\.json already exists.*nothing was saved.*--out/)
  assert.doesNotMatch(repeated.stderr, /EEXIST/)
  assert.equal(readFileSync(path('contract.json'), 'utf8'), before)
})

test('o Spec QA desfaz em homologação só o que o produto permite e declara o que ficou', async () => {
  const { investigationGuide } = await import('../scripts/investigation.mjs')
  const guide = investigationGuide('qa', { isolation: '/tmp/copy' })
  const rules = JSON.stringify(guide)
  assert.match(rules, /undo at the end what the product itself lets you undo/)
  assert.match(rules, /list in the report every record that stays/)
  assert.doesNotMatch(rules, /undo them at the end/)
  const skill = readFileSync(new URL('../references/spec-qa/SKILL.md', import.meta.url), 'utf8')
  assert.match(skill, /records that will stay/)
})
