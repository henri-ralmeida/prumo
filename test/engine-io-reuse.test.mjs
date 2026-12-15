import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { fixture } from './fixtures/approved-graph.mjs'
import { captureDelivery, checkDelivery } from '../scripts/delivery-evidence.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const engine = resolve(here, '../scripts/engine.mjs')
const preload = pathToFileURL(join(here, 'fixtures/io-counter.mjs')).href
let calls = 0

// Roda um comando do motor contando leituras do state.json, listagens do Git e gravações de descobertas; change altera
// arquivos no meio do comando e neverReuse obriga cada leitura a voltar ao disco, como antes do reaproveitamento.
function counted(f, args, { change, neverReuse } = {}) {
  const log = join(f.home, `io-${++calls}.ndjson`), changes = join(f.home, `io-change-${calls}.json`)
  if (change) writeFileSync(changes, JSON.stringify(change))
  const result = spawnSync(process.execPath, [engine, ...args, '--run', 'audit'], { cwd: f.project, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HOME: f.home, USERPROFILE: f.home, PRUMO_ROOT: f.root, PRUMO_HOME: f.home, PRUMO_LANG: 'en', PRUMO_TEST_IO_LOG: log,
      ...(change ? { PRUMO_TEST_IO_CHANGE: changes } : {}), ...(neverReuse ? { PRUMO_TEST_IO_NEVER_REUSE: '1' } : {}),
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim() } })
  return { ...result, output: result.stdout + result.stderr, counts: JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)) }
}
// Durações contam o tempo até agora; só elas podem variar entre duas execuções do mesmo comando.
const withoutClock = output => output.replace(/\b(?:\d+[hms] ?)+/g, '<tempo>')
const stateFile = f => join(f.root, '.specs/graph/audit/state.json')
const taskFrom = f => f.state().tasks.T1

test('comandos de leitura leem o estado uma vez e respondem exatamente como relendo a cada consulta', t => {
  const f = fixture(t, { phase: true }); f.planPhase()
  for (const args of [['status'], ['ready'], ['graph'], ['show-contract', 'T1'], ['show-check', 'T1'], ['audit-status'], ['qa-status']]) {
    const reused = counted(f, args), reread = counted(f, args, { neverReuse: true })
    assert.equal(reused.status, 0, reused.output)
    assert.equal(reused.counts.stateReads, 1, args[0])
    assert.ok(reread.counts.stateReads > 1, args[0])
    assert.equal(withoutClock(reused.output), withoutClock(reread.output), args[0])
  }
})

test('alteracao do estado durante o comando de leitura e servida, nunca a leitura anterior', t => {
  const f = fixture(t, { phase: true }); f.planPhase()
  const changed = f.state(); changed.tasks.T1.title = 'Titulo gravado por outro processo'
  const result = counted(f, ['ready'], { change: { on: 'state-read', changes: { [stateFile(f)]: JSON.stringify(changed) } } })
  assert.equal(result.status, 0, result.output)
  assert.equal(result.counts.stateReads, 2)
  assert.match(result.output, /Titulo gravado por outro processo/)
  assert.equal(withoutClock(counted(f, ['ready']).output), withoutClock(result.output))
})

test('arquivo de descoberta alterado durante o comando obriga nova leitura do estado', t => {
  const f = fixture(t, { phase: true }); f.planPhase()
  const directory = join(f.root, '.specs/graph/audit/discoveries'), [archive] = readdirSync(directory)
  const result = counted(f, ['status'], { change: { on: 'archive-read', changes: { [join(directory, archive)]: null } } })
  assert.equal(result.status, 0, result.output)
  assert.equal(result.counts.stateReads, 2)
})

test('comando de escrita le o estado uma vez sob a trava e registra o evento no log certo, sem regravar descobertas', t => {
  const f = fixture(t, { phase: true }); f.planPhase()
  const before = f.events()
  const note = counted(f, ['note', 'T1', '--text', 'Observacao registrada'])
  assert.equal(note.status, 0, note.output)
  // Uma leitura no preludio, uma depois de adquirir a trava e uma na comparacao feita antes de gravar.
  assert.deepEqual(note.counts, { stateReads: 3, gitLsFiles: 0, discoveryWrites: 0 })
  assert.equal(taskFrom(f).notes.at(-1).text, 'Observacao registrada')
  assert.equal(f.events().slice(before.length).trim().split('\n').length, 1)
  assert.equal(JSON.parse(f.events().slice(before.length)).type, 'task_note')
})

test('evento vai para o log indicado pelo estado atual, mesmo se ele mudar depois da gravacao', t => {
  const f = fixture(t); f.skipTaskPlan()
  const log = 'task-id-backups/00000000-0000-4000-8000-000000000000/events.ndjson'
  mkdirSync(dirname(join(f.root, '.specs/graph/audit', log)), { recursive: true })
  const moved = { ...f.state(), eventLog: log }, before = f.events()
  const note = counted(f, ['note', 'T1', '--text', 'Observacao registrada'],
    { change: { on: 'state-rename', changes: { [stateFile(f)]: JSON.stringify(moved) } } })
  assert.equal(note.status, 0, note.output)
  assert.equal(note.counts.stateReads, 4)
  assert.equal(f.events(), before)
  assert.equal(JSON.parse(readFileSync(join(f.root, '.specs/graph/audit', log), 'utf8')).type, 'task_note')
  // Com o caminho ja gravado no estado, os proximos eventos seguem no mesmo log.
  f.ok('note', 'T1', '--text', 'Outra observacao')
  assert.equal(readFileSync(join(f.root, '.specs/graph/audit', log), 'utf8').trim().split('\n').length, 2)
  assert.equal(f.events(), before)
})

test('init lista os arquivos do Git uma vez e mantem um aviso por tarefa', t => {
  const f = fixture(t, { git: true, tasks: ['T1', 'T2', 'T3'].map((id, index) => ({ id, writeScope: 'files', touches: [`src/ausente-${index}.txt`] })) })
  const init = counted(f, ['init', '--plan', f.source, '--cwd', f.project, '--force'])
  assert.equal(init.status, 0, init.output)
  assert.equal(init.counts.gitLsFiles, 1)
  for (const [index, id] of ['T1', 'T2', 'T3'].entries()) assert.match(init.output, new RegExp(`task ${id} path "src/ausente-${index}\\.txt" was not found`))
})

test('inventario compartilhado do Git da a mesma evidencia de cada tarefa, com ou sem Git', t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'prumo-delivery-inventory-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const git = (...args) => assert.equal(spawnSync('git', ['-C', directory, ...args], { windowsHide: true }).status, 0)
  mkdirSync(join(directory, 'src')); mkdirSync(join(directory, 'docs'))
  writeFileSync(join(directory, 'src/a.txt'), 'um\ndois\n'); writeFileSync(join(directory, 'docs/b.txt'), 'tres\n')
  const tasks = [{ touches: ['src'] }, { touches: ['docs/b.txt'] }, { touches: ['src', 'docs'] }]
  const compare = () => {
    const inventory = new Map()
    for (const task of tasks) assert.deepEqual(captureDelivery(task, directory, false, false, inventory), captureDelivery(task, directory))
    return inventory
  }
  const untracked = compare()
  assert.equal(untracked.get(directory).status === 0, false)
  git('init'); git('add', '.')
  const listed = compare()
  assert.equal(listed.size, 1)
  // Um arquivo criado depois so aparece em um novo inventario: por isso ele vale apenas para um comando.
  writeFileSync(join(directory, 'src/novo.txt'), 'novo\n')
  assert.deepEqual(Object.keys(captureDelivery(tasks[0], directory, false, false, listed).files), ['src/a.txt'])
  assert.deepEqual(Object.keys(captureDelivery(tasks[0], directory, false, false, new Map()).files), ['src/a.txt', 'src/novo.txt'])
  assert.deepEqual(Object.keys(captureDelivery(tasks[0], directory).files), ['src/a.txt', 'src/novo.txt'])
})

test('identificadores em todas as linhas sao apontados como se cada linha compilasse sua propria expressao', t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'prumo-delivery-identifiers-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const lines = ['T1 no inicio', 'sem id', 'texto (t1) entre parenteses', 'T10 nao e T1x', 'xT1', 'audit, T1', 'C++ e T.2', 'a.T.2!', 'F1', 'T1 T1']
  writeFileSync(join(directory, 'nota.txt'), lines.join('\n'))
  const state = { run: 'audit', plan: { name: 'Plano', phases: [{ id: 'F1' }] }, tasks: { T1: {}, 'T.2': {} } }
  const task = { touches: ['nota.txt'], deliveries: ['nota.txt'], attempts: [{ deliveryBaseline: { files: {} } }] }
  const identifiers = ['t1', 't.2', 'audit', 'plano', 'f1']
  const expected = lines.flatMap((line, index) => identifiers.some(id => new RegExp('(^|[^\\p{L}\\p{N}])' +
    id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}\\p{N}])', 'iu').test(line)) ? [`nota.txt:${index + 1}`] : [])
  assert.ok(expected.length > 3 && expected.length < lines.length)
  assert.throws(() => checkDelivery(state, task, directory), { message: 'Delivery identifiers refused: ' + expected.join(', ') })
})

test('revisao e retomada capturam a entrega uma vez e registram a mesma identidade de uma conferencia nova', t => {
  const f = fixture(t, { git: true, tasks: [{ id: 'T1', writeScope: 'files', touches: ['check.cjs'] }] }); f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'executor')
  writeFileSync(join(f.project, 'check.cjs'), "require('node:assert/strict').equal(2, 2)\n")
  const recorded = () => { const attempt = taskFrom(f).attempts.at(-1); return [attempt.reviewDelivery, attempt.reviewProgress] }
  const fresh = () => { const state = f.state(), { fingerprint, contentFingerprint } = checkDelivery(state, state.tasks.T1, f.project); return { fingerprint, contentFingerprint } }
  const review = counted(f, ['review', 'T1', '--agent', 'revisor'])
  assert.equal(review.status, 0, review.output)
  assert.equal(review.counts.gitLsFiles, 1)
  assert.deepEqual(recorded()[0], fresh())
  f.ok('block', 'T1', '--reason', 'Aguardando decisao')
  writeFileSync(join(f.project, 'check.cjs'), "require('node:assert/strict').equal(3, 3)\n")
  const resume = counted(f, ['unblock', 'T1', '--reviewer', 'outro-revisor', '--confirmed-by-user'])
  assert.equal(resume.status, 0, resume.output)
  assert.equal(resume.counts.gitLsFiles, 1)
  assert.deepEqual(recorded()[0], fresh())
  assert.equal(recorded()[1].deliveryFingerprint, fresh().fingerprint)
  assert.equal(recorded()[1].agent, 'outro-revisor')
})
