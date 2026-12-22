import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fixture, check } from './fixtures/approved-graph.mjs'

// O mesmo diretório escrito com separador duplicado não é mudança de contrato; outro diretório é.
const doubled = 'C:\\\\work\\\\project'
const single = 'C:\\work\\project'
const failedTask = f => {
  const state = f.state()
  state.tasks.T1.state = 'failed'
  state.tasks.T1.attempts = [{ n: 1, agent: 'executor', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), result: 'failed' }]
  f.importState(state)
}

for (const stored of [single, doubled]) test(`cwd com separador duplicado no plano não gera divergência e permite nova tentativa (estado ${stored === single ? 'normalizado' : 'antigo'})`, t => {
  const f = fixture(t, { tasks: [{ id: 'T1', validation: [{ ...check, cwd: doubled }] }] })
  const state = f.state(); state.tasks.T1.validation[0].cwd = stored; f.importState(state)
  const before = readFileSync(f.source, 'utf8')
  assert.doesNotMatch(f.ok('status'), /contract drift/)
  assert.match(f.ok('sync-plan', '--plan', f.source), /already matches/)
  assert.ok(f.state().tasks.T1.executionAuthorization, 'a autorização é preservada')
  assert.equal(f.state().tasks.T1.validation[0].cwd, stored)
  assert.equal(readFileSync(f.source, 'utf8'), before)
  failedTask(f)
  f.ok('retry', 'T1')
})

test('cwd que aponta para outro diretório continua recusando a nova tentativa', t => {
  const f = fixture(t, { tasks: [{ id: 'T1', validation: [{ ...check, cwd: doubled }] }] })
  f.plan.tasks[0].validation[0].cwd = 'C:\\\\work\\\\outro'; f.writePlan()
  failedTask(f)
  f.rejects(/contract differs from the approved plan \(validation\)/, 'retry', 'T1')
})

test('o histórico não registra mudança de validação quando só a dependência mudou em estado com separador duplicado', t => {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2', validation: [{ ...check, cwd: doubled }] }] })
  const state = f.state(); state.tasks.T2.validation[0].cwd = doubled; f.importState(state)
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  assert.deepEqual(f.state().tasks.T2.contractHistory.at(-1).fields, ['deps'])
})
