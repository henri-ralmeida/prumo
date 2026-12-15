import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { attemptsForContext } from '../scripts/legacy-attempts.mjs'
import { hydrateDiscoveries } from '../scripts/discovery-history.mjs'
import { planTaskFromState, planningContext, phasePlanningContext, snapshotValue, withPlanningSnapshot } from '../scripts/validation.mjs'
import { overdueQuestions, openQuestionRecords, questionResolutionMap } from '../scripts/execution-readiness.mjs'

// Implementações anteriores, copiadas sem alteração: o hash do contexto é evidência persistida em planos,
// retentativas e recibos, então a montagem por partes precisa produzir exatamente os mesmos bytes.
function previousPlanningContext(state, task, {
  scopeOnly = false, attempt = task.attempts.length + (task.planningReturn ? 0 : 1),
} = {}) {
  const dependencies = new Set()
  const visit = id => {
    if (dependencies.has(id)) return
    dependencies.add(id)
    for (const dep of state.tasks[id]?.deps ?? []) visit(dep)
  }
  task.deps.forEach(visit)
  const contract = t => [planTaskFromState(t), t.contractRevision ?? 0, t.planningRevision ?? 0]
  const { validation, validationMode, inspectionReason, ...scope } = planTaskFromState(task)
  return createHash('sha256').update(JSON.stringify([
    state.plan.name, state.plan.description, state.plan.requireReview, state.plan.planningRevision ?? 0,
    scopeOnly ? [scope, task.scopeRevision ?? 0] : contract(task), attempt,
    [...dependencies].sort().map(id => {
      const dep = state.tasks[id]
      return dep ? [id, contract(dep), dep.state, attemptsForContext(dep.attempts), dep.validations, dep.skipReason] : [id, null]
    }),
  ])).digest('hex')
}

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
function previousPhasePlanningContext(state, task) {
  const dependencies = new Set()
  const visit = id => {
    if (dependencies.has(id)) return
    dependencies.add(id)
    for (const dep of state.tasks[id]?.deps ?? []) visit(dep)
  }
  task.deps.forEach(visit)
  const contract = t => [planTaskFromState(t), t.contractRevision ?? 0, t.scopeRevision ?? 0]
  return createHash('sha256').update(JSON.stringify(canonical([
    state.plan.name, state.plan.description, state.plan.requireReview, state.plan.planningRevision ?? 0,
    contract(task), [...dependencies].sort().map(id => [id, state.tasks[id] ? contract(state.tasks[id]) : null]),
  ]))).digest('hex')
}

const task = (id, fields = {}) => ({
  id, phase: 'F1', title: `Entrega ${id} — conferência “ação”`, deps: [], validation: 'node --test', validationMode: 'automated',
  requireReview: true, maxAttempts: 3, tags: ['api'], touches: [`src/${id}.mjs`], unavailable: [], state: 'pending', attempts: [],
  ...fields,
})

function realShapedState() {
  return {
    plan: { name: 'Execução', description: 'Plano com acentuação e   separador', requireReview: true, planningRevision: 2 },
    tasks: {
      T1: task('T1', { state: 'done', contractRevision: 1, validations: [{ ok: true, attempt: 1, token: 'v1' }],
        attempts: [{ n: 1, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T01:00:00Z', result: 'done' }] }),
      // Tentativa legada encerrada por migração: o contexto usa a forma original, sem a marca de fechamento.
      T2: task('T2', { deps: ['T1'], state: 'skipped', skipReason: 'Dispensada pelo usuário', planningRevision: 3,
        attempts: [{ n: 1, startedAt: '2026-01-02T00:00:00Z', endedAt: '2026-01-02T05:00:00Z', result: 'legacy-superseded',
          legacyClosure: { context: { version: 1, appliedEndedAt: '2026-01-02T05:00:00Z', resultAdded: true } } }] }),
      T3: task('T3', { deps: ['T1', 'T2', 'T9'], scopeRevision: 4, writeScope: ['src'], project: 'app',
        attempts: [{ n: 1, startedAt: '2026-01-03T00:00:00Z', endedAt: '2026-01-03T00:30:00Z', result: 'failed',
          legacyClosure: { context: { version: 1, appliedEndedAt: '2026-01-03T00:30:00Z', endedAt: '2026-01-03T00:10:00Z' } } }] }),
      T4: task('T4', { deps: ['T3'], planningReturn: true, textRules: ['pt-BR'] }),
    },
  }
}

const variants = task => [{}, { scopeOnly: true }, { attempt: 1 }, { scopeOnly: true, attempt: '1' }, { attempt: undefined },
  { attempt: task.attempts.length }]

test('hash de contexto por partes é idêntico ao anterior, com e sem escopo de leitura', () => {
  const state = realShapedState()
  for (const current of Object.values(state.tasks)) for (const options of variants(current)) {
    const expected = previousPlanningContext(state, current, options)
    assert.equal(planningContext(state, current, options), expected)
    assert.equal(withPlanningSnapshot(state, () => planningContext(state, current, options)), expected)
    // Uma cópia derivada da tarefa (como a visão do engine) produz o mesmo hash do original.
    assert.equal(withPlanningSnapshot(state, () => planningContext(state, { ...current, effective: 'ready' }, options)), expected)
  }
  for (const current of Object.values(state.tasks)) {
    assert.equal(phasePlanningContext(state, current), previousPhasePlanningContext(state, current))
    assert.equal(withPlanningSnapshot(state, () => phasePlanningContext(state, current)), previousPhasePlanningContext(state, current))
  }
})

test('escopo reaproveita hash e índices só para o mesmo objeto de estado e termina com a chamada', () => {
  const state = realShapedState()
  let computed = 0
  const value = () => withPlanningSnapshot(state, () => [snapshotValue(state, 'k', () => ++computed), snapshotValue(state, 'k', () => ++computed)])
  assert.deepEqual(value(), [1, 1])
  assert.deepEqual(value(), [2, 2], 'um novo escopo recalcula')
  assert.equal(snapshotValue(state, 'k', () => ++computed), 3, 'fora do escopo nada é reaproveitado')
  const other = { ...state }
  withPlanningSnapshot(state, () => {
    assert.equal(withPlanningSnapshot(state, () => snapshotValue(state, 'k', () => ++computed)), 4, 'escopo aninhado do mesmo estado é compartilhado')
    assert.equal(snapshotValue(state, 'k', () => ++computed), 4)
    assert.equal(snapshotValue(other, 'k', () => ++computed), 5, 'outro objeto de estado não usa o escopo')
    assert.equal(withPlanningSnapshot(other, () => snapshotValue(other, 'k', () => ++computed)), 6)
    assert.equal(snapshotValue(state, 'k', () => ++computed), 4, 'o escopo externo é restaurado')
  })
  assert.throws(() => withPlanningSnapshot(state, () => { throw new Error('falha') }), /falha/)
  assert.equal(snapshotValue(state, 'k', () => ++computed), 7, 'o escopo termina mesmo após erro')
})

test('estado alterado no lugar depois de um escopo nunca reaproveita o hash anterior', () => {
  const state = realShapedState()
  const target = state.tasks.T4
  const before = withPlanningSnapshot(state, () => planningContext(state, target))
  state.tasks.T1.validations.push({ ok: false, attempt: 2, token: 'v2' })
  const after = withPlanningSnapshot(state, () => planningContext(state, target))
  assert.notEqual(after, before)
  assert.equal(after, previousPlanningContext(state, target))
  assert.equal(planningContext(state, target), after)
  state.plan.planningRevision = 3
  assert.equal(withPlanningSnapshot(state, () => planningContext(state, target)), previousPlanningContext(state, target))
  const phaseBefore = withPlanningSnapshot(state, () => phasePlanningContext(state, target))
  state.tasks.T2.contractRevision = 9
  assert.notEqual(withPlanningSnapshot(state, () => phasePlanningContext(state, target)), phaseBefore)
  // Uma dependência substituída por outro objeto dentro do escopo também não reaproveita o trecho anterior.
  withPlanningSnapshot(state, () => {
    const first = planningContext(state, target)
    state.tasks.T1 = { ...state.tasks.T1, state: 'failed' }
    assert.notEqual(planningContext({ ...state }, target), first)
    assert.equal(planningContext(state, { ...target }), previousPlanningContext(state, target))
  })
})

test('perguntas vencidas usam o índice atual do estado em cada escopo', () => {
  const plan = { completedAt: '2026-01-01T00:00:00Z', openQuestions: [{ question: 'Formato?', decideBy: 'user-now', questionRef: 'Q1' }] }
  const state = { plan: {}, tasks: { T1: { id: 'T1', phase: 'F1', taskPlan: plan }, T2: { id: 'T2', phase: 'F1' } } }
  const scoped = () => withPlanningSnapshot(state, () => [overdueQuestions(state, 'T1').length, overdueQuestions(state, 'T2').length])
  assert.deepEqual(scoped(), [1, 0])
  state.questionResolutions = [{ questionRef: 'Q1', answer: 'CSV' }]
  assert.deepEqual(scoped(), [0, 0])
  assert.equal(overdueQuestions(state, 'T1').length, 0)
  state.questionResolutions = []
  assert.equal(overdueQuestions(state, 'T1').length, 1)
  // Fora do escopo cada leitura devolve estruturas novas, como antes.
  assert.notEqual(questionResolutionMap(state), questionResolutionMap(state))
  assert.notEqual(openQuestionRecords(state), openQuestionRecords(state))
})

// Equivalência opcional com cópias de estados reais grandes: PRUMO_EQUIVALENCE_STATES aponta para uma pasta com
// workspaces (<workspace>/.specs/graph/CURRENT). Sem a variável o teste é ignorado, pois esses dados não são versionados.
const realStates = process.env.PRUMO_EQUIVALENCE_STATES
test('hash de contexto idêntico ao anterior em estados reais grandes', { skip: !realStates }, () => {
  let compared = 0
  for (const workspace of readdirSync(realStates)) {
    const graph = join(realStates, workspace, '.specs', 'graph')
    if (!existsSync(join(graph, 'CURRENT'))) continue
    const run = readFileSync(join(graph, 'CURRENT'), 'utf8').trim()
    const state = hydrateDiscoveries(JSON.parse(readFileSync(join(graph, run, 'state.json'), 'utf8')), join(graph, run))
    const tasks = Object.values(state.tasks)
    // Sem escopo, cada chamada monta os índices do zero, exatamente como antes.
    const unscopedQuestions = tasks.map(current => overdueQuestions(state, current.id, current.phase))
    withPlanningSnapshot(state, () => {
      for (const [index, current] of tasks.entries()) {
        for (const options of variants(current))
          assert.equal(planningContext(state, current, options), previousPlanningContext(state, current, options), `${workspace} ${current.id}`)
        assert.equal(phasePlanningContext(state, current), previousPhasePlanningContext(state, current))
        assert.deepEqual(overdueQuestions(state, current.id, current.phase), unscopedQuestions[index])
        compared++
      }
    })
  }
  assert.ok(compared > 0)
})
