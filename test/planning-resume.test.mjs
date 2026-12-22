import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, check } from './fixtures/approved-graph.mjs'
import { phasePlanningContext } from '../scripts/validation.mjs'

// Dispensar o replanejamento não muda o que a tentativa pausada recebeu: ela precisa poder retomar, e só uma
// mudança real nas entradas (dependência refeita ou acrescentada sem aceite) pode impedi-la.
function plan(f, id) {
  const path = join(f.plans, `individual-${id}.json`)
  writeFileSync(path, JSON.stringify({ research: [{ source: 'Contrato', findings: 'Criterio conferido' }], decisions: [],
    steps: ['Conferir o comportamento aprovado'], verification: [{ criterion: check.expect, check: 1 }], openQuestions: [] }))
  f.ok('skip-discussion', id, '--reason', 'Escopo aprovado', '--confirmed-by-user')
  f.ok('plan-task', id, '--agent', 'planner')
  f.ok('finish-planning', id, '--plan', path)
}
function finish(f, id) {
  f.ok('start', id, '--agent', 'builder'); f.ok('review', id, '--agent', 'reviewer')
  f.ok('validate', id, '--ok', '--evidence', 'ok', '--summary', 'ok', '--cwd', f.project)
  f.ok('done', id)
}
function pausedWithPlan(t, { legacy = false, deps = ['T1'] } = {}) {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2', deps }] })
  f.skipTaskPlan('T1'); finish(f, 'T1')
  plan(f, 'T2'); f.ok('start', 'T2', '--agent', 'executor')
  // Execuções gravadas antes não registravam o recibo de entradas na tentativa com plano individual.
  if (legacy) {
    const state = f.state(), attempt = state.tasks.T2.attempts.at(-1)
    delete attempt.inputDigest; delete attempt.inputReceipt; f.importState(state)
  }
  f.ok('pause-replanning', 'T2', '--reason', 'Rever o plano')
  return f
}
const dispense = (f, ...args) => {
  f.ok('skip-discussion', 'T2', '--reason', 'Nada mudou', '--confirmed-by-user')
  f.ok('skip-planning', 'T2', '--reason', 'Plano anterior suficiente', '--confirmed-by-user', ...args)
}
const redo = f => {
  const state = f.state()
  state.tasks.T1.validations.at(-1).at = new Date(Date.now() + 60000).toISOString()
  state.tasks.T1.validations.at(-1).evidence = 'Entrada refeita'
  f.importState(state)
}

for (const legacy of [false, true]) {
  const label = legacy ? 'sem recibo gravado' : 'com plano individual'

  test(`tentativa ${label} retoma após dispensar o replanejamento sem mudança de entrada`, t => {
    const f = pausedWithPlan(t, { legacy })
    dispense(f)
    f.ok('unblock', 'T2')
    assert.equal(f.state().tasks.T2.state, 'running')
  })

  test(`tentativa ${label} continua recusada quando a entrada foi refeita depois do início`, t => {
    const f = pausedWithPlan(t, { legacy })
    redo(f); dispense(f)
    f.rejects(/dependency input receipt changed/, 'unblock', 'T2')
  })

  test(`tentativa ${label} retoma quando só mudaram as dependências aceitas`, t => {
    const f = pausedWithPlan(t, { legacy, deps: [] })
    f.plan.tasks[1].deps = ['T1']; f.writePlan()
    f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
    const digest = phasePlanningContext(f.state(), f.state().tasks.T2)
    f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
    f.ok('authorize', '--scope', 'tasks:T2', '--confirmed-by-user')
    f.ok('unblock', 'T2')
    assert.equal(f.state().tasks.T2.state, 'running')
    // O aceite vale para a tentativa inteira: uma segunda pausa sem mudança não pode prendê-la.
    f.ok('pause-replanning', 'T2', '--reason', 'Rever de novo')
    dispense(f)
    f.ok('unblock', 'T2')
    assert.equal(f.state().tasks.T2.state, 'running')
    f.ok('pause-replanning', 'T2', '--reason', 'Entrada refeita')
    redo(f); dispense(f)
    f.rejects(/dependency input receipt changed/, 'unblock', 'T2')
  })
}
