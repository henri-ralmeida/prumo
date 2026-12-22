import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { cancelQaReview, finishQaReview, openQaReview, proposeQaReview, qaCorrectionPlan, qaReviewBrief,
  qaReviewView, startQaReview, verifyQaCorrectionPlan } from '../scripts/qa-review.mjs'
import { occupancy } from '../scripts/execution-readiness.mjs'
import { falseAlarm, inconclusive, isolation, proven } from './fixtures/investigation.mjs'

const at = '2026-12-08T14:00:00.000Z'
const opts = { agent: 'qa', at, dispatchOwners: () => [], used: 0, cap: 2 }
const complete = () => ({
  run: 'quality', plan: { name: 'Reservas', maxAgents: 2, description: 'Evitar reservas duplicadas' },
  tasks: { T1: { id: 'T1', state: 'done', title: 'Reservar', validationSummary: 'Confirmar a reserva' },
    T2: { id: 'T2', state: 'skipped', title: 'Exportar' } },
})
const artifact = state => proposeQaReview(state, ' Agenda de teste ')
const finding = { id: 'Q1', severity: 'medium', scenarios: ['delivery-T1'], title: 'Corrigir a confirmação',
  observed: 'Duas confirmações', expected: 'Uma confirmação', evidence: 'Duas mensagens para o mesmo pedido sintético' }
const params = { attempt: '1', findings: 'Q1', testCommand: 'node --test' }
const approved = { proposed: true, confirmed: true, dryRun: false }

test('QA exige escopo válido, cobertura do trabalho entregue e agente independente', () => {
  const state = complete(), contract = artifact(state)
  assert.equal(contract.environment, 'Agenda de teste')
  assert.deepEqual(contract.scenarios.map(item => item.tasks), [['T1']])
  assert.throws(() => proposeQaReview(state, ''), /--environment/)
  assert.throws(() => startQaReview(state, contract, { ...opts, agent: ' ' }), /--agent/)
  assert.throws(() => startQaReview(state, contract, { ...opts, used: 2 }), /no agent slot/)
  state.securityAudit = { state: 'running', attempts: [{ agent: ' qa ' }] }
  assert.throws(() => startQaReview(state, contract, opts), /independent/)
  delete state.securityAudit
  for (const invalid of [{ ...contract, run: 'other' }, { ...contract, scope: {} }, { ...contract, schema: 2 }])
    assert.throws(() => startQaReview(state, invalid, opts), /does not match/)
  for (const scenarios of [null, []]) assert.throws(() => startQaReview(state, { ...contract, scenarios }, opts), /whole delivery/)
  const [scenario] = contract.scenarios
  for (const scenarios of [
    [null], [{ ...scenario, id: 2 }], [{ ...scenario, id: '../wrong' }], [scenario, scenario],
    [{ ...scenario, behavior: '' }], [{ ...scenario, expected: '' }], [{ ...scenario, tasks: null }],
    [{ ...scenario, tasks: [] }], [{ ...scenario, tasks: ['T1', 'T1'] }], [{ ...scenario, tasks: ['T2'] }],
  ]) assert.throws(() => startQaReview(state, { ...contract, scenarios }, opts), /Each QA scenario/)
  const attempt = startQaReview(state, contract, opts)
  assert.equal(openQaReview(state), attempt)
  assert.equal(occupancy(state).busy.find(item => item.id === '@qa-review')?.agent, 'qa')
  assert.equal(qaReviewBrief(state).attempt, 1)
  assert.throws(() => cancelQaReview(state, '', at), /--reason/)
  cancelQaReview(state, 'Ambiente desligado', at)
  assert.equal(state.qaReview.attempts[0].cancellation.confirmedByUser, true)
  assert.equal(openQaReview(state), null)
  assert.equal(qaReviewView(state).state, 'available')
  assert.throws(() => cancelQaReview(state, 'Outra tentativa', at), /no running/)
  assert.throws(() => qaReviewBrief(state), /no running/)
  const next = startQaReview(state, contract, opts)
  assert.equal(next.n, 2)
})

test('QA recusa evidência incompleta, resultado obsoleto e achado sem cenário comprovado', () => {
  const state = complete(), contract = artifact(state)
  startQaReview(state, contract, opts)
  const result = { id: 'delivery-T1', outcome: 'fail', evidence: 'Duas confirmações observadas' }
  const report = { attempt: 1, delivery: contract.delivery, summary: 'Confirmação duplicada.', isolation, results: [result], findings: [{ ...finding, proof: proven }] }
  for (const invalid of [null, { ...report, attempt: 2 }, { ...report, delivery: 'outro' }, { ...report, summary: ' ' },
    { ...report, results: null }, { ...report, findings: null }])
    assert.throws(() => finishQaReview(state, invalid, at), /current attempt/)
  for (const results of [[], [null], [result, result], [{ ...result, outcome: 'unknown' }], [{ ...result, evidence: '' }]])
    assert.throws(() => finishQaReview(state, { ...report, results }, at), /each approved QA scenario/)
  for (const findings of [[null], [{ ...finding, id: 4 }], [{ ...finding, id: 'T3' }], [finding, finding],
    [{ ...finding, severity: 'unknown' }], [{ ...finding, scenarios: null }], [{ ...finding, scenarios: [] }],
    [{ ...finding, scenarios: [result.id, result.id] }], [{ ...finding, scenarios: ['outside'] }], [{ ...finding, observed: '' }]])
    assert.throws(() => finishQaReview(state, { ...report, findings }, at), /QA findings need/)
  assert.throws(() => finishQaReview(state, { ...report, results: [{ ...result, outcome: 'limited' }] }, at), /failed scenarios/)
  assert.throws(() => finishQaReview(state, { ...report, findings: [finding] }, at), /needs a proof/)
  const passing = [{ ...result, outcome: 'pass' }]
  for (const proof of [proven, inconclusive]) assert.throws(() => finishQaReview(structuredClone(state), { ...report, results: passing, findings: [{ ...finding, proof }] }, at), /scenarios/, 'Cenário aprovado não tem problema a comprovar')
  assert.deepEqual(finishQaReview(structuredClone(state), { ...report, results: passing, findings: [{ ...finding, proof: falseAlarm }] }, at).report.proofs.map(item => item.verdict), ['false-alarm'])
  state.tasks.T1.state = 'running'
  assert.throws(() => finishQaReview(state, report, at), /Delivery changed/)
  state.tasks.T1.state = 'done'
  state.tasks.T1.title = 'Nova entrega'
  assert.throws(() => finishQaReview(state, report, at), /Delivery changed/)
  state.tasks.T1.title = 'Reservar'
  finishQaReview(state, report, at)
  assert.throws(() => finishQaReview(state, report, at), /no running/)
  assert.equal(qaReviewView(state).state, 'ready')
  assert.throws(() => qaCorrectionPlan(state, { ...params, attempt: '2' }), /current finished/)
  const alarm = structuredClone(state)
  alarm.qaReview.attempts[0].report.proofs = [{ id: 'Q1', ...falseAlarm }]
  assert.throws(() => qaCorrectionPlan(alarm, { ...params, findings: undefined }), /No finding was proven/)
  assert.throws(() => qaCorrectionPlan(alarm, params), /Only proven findings/)
  assert.throws(() => qaCorrectionPlan(state, { ...params, findings: 5 }), /unique findings/)
  assert.throws(() => qaCorrectionPlan(state, { ...params, testCommand: ' ' }), /trusted functional/)
  state.removedTasks = { T3: {} }
  state.taskIdAliases = { T4: 'T1' }
  const proposal = qaCorrectionPlan(state, params)
  assert.equal(proposal.tasks.at(-1).id, 'T5')
  assert.deepEqual(verifyQaCorrectionPlan(state, proposal, '1', approved), proposal.qaCorrections)
  assert.equal(verifyQaCorrectionPlan(state, { tasks: [] }, undefined, approved), null)
  assert.throws(() => verifyQaCorrectionPlan(state, proposal, '1', { ...approved, proposed: false }), /explicit consent/)
  assert.throws(() => verifyQaCorrectionPlan(state, { ...proposal, qaCorrections: undefined }, '1', approved), /explicit consent/)
  state.tasks.T1.summary = 'Comportamento acordado mudou'
  assert.equal(qaReviewView(state).state, 'outdated')
  assert.throws(() => qaCorrectionPlan(state, params), /current finished/)
})

test('QA carrega decisões de negócio, usa o projeto do achado e preserva o relatório se a tarefa sair do grafo', () => {
  const state = complete()
  state.plan.phases = [{ id: 'design', title: 'Entrega original' }]
  const task = state.tasks.T1
  delete task.validationSummary
  task.discovery = { decisions: [{ answer: 'Somente um aviso' }] }
  task.taskPlan = { decisions: [{ answer: 'Chave da reserva permanece estável' }] }
  task.project = 'agenda'
  state.tasks.T3 = { id: 'T3', state: 'done', title: 'Resumo', project: 'resumo' }
  const contract = artifact(state)
  assert.deepEqual(contract.scope.tasks[0].decisions.map(item => item.answer), ['Somente um aviso', 'Chave da reserva permanece estável'])
  assert.equal(contract.scenarios[0].expected, task.title)
  startQaReview(state, contract, opts)
  finishQaReview(state, { attempt: 1, delivery: contract.delivery, summary: 'Confirmação e resumo divergentes', isolation,
    results: contract.scenarios.map(({ id }) => ({ id, outcome: 'fail', evidence: 'Dados sintéticos conferidos' })),
    findings: [{ ...finding, proof: proven }, { ...finding, id: 'Q2', scenarios: ['delivery-T1', 'delivery-T3'], proof: proven }],
  }, at)
  const proposal = qaCorrectionPlan(state, { ...params, findings: 'Q1,Q2' })
  assert.equal(proposal.phases.at(-1).id, 'FQA')
  assert.equal(proposal.tasks.at(-2).project, 'agenda')
  assert.equal(proposal.tasks.at(-1).project, undefined)
  state.qaReview.attempts[0].corrections = { findings: ['Q1'] }
  assert.equal(qaReviewView(state).findings[0].correctionTask, null)
})

test('contrato antecipado continua válido quando só muda o andamento de tarefa não avaliada', () => {
  const base = complete()
  base.tasks.T2 = { id: 'T2', state: 'pending', title: 'Exportar', summary: 'Exportar as reservas' }
  const contract = proposeQaReview(base, 'Agenda de teste', { allowInProgress: true })
  const moved = structuredClone(base)
  Object.assign(moved.tasks.T2, { state: 'running', discovery: { decisions: [{ answer: 'Em planilha' }] }, validations: [{ ok: false, summary: 'Revisão pendente' }] })
  const attempt = startQaReview(moved, contract, opts)
  assert.deepEqual(attempt.contract, contract, 'A revisão registra exatamente o contrato aprovado')
  // O que muda o escopo aprovado continua exigindo novo aceite.
  for (const change of [
    state => { state.tasks.T2.state = 'done' },
    state => { state.tasks.T2.state = 'skipped' },
    state => { state.tasks.T2.title = 'Importar' },
    state => { state.tasks.T1.title = 'Outra entrega' },
    state => { state.plan.description = 'Outra regra de negócio' },
    state => { state.tasks.T3 = { id: 'T3', state: 'pending', title: 'Nova tarefa' } },
  ]) {
    const changed = structuredClone(base)
    change(changed)
    assert.throws(() => startQaReview(changed, contract, opts), /does not match/)
  }
  assert.throws(() => startQaReview(structuredClone(base), { ...contract, delivery: 'alterado' }, opts), /does not match/)
})

test('correção usa o comando e a pasta da tarefa de origem, nunca os de outro projeto', () => {
  const state = complete()
  const api = resolve('projetos', 'api'), web = resolve('projetos', 'web'), app = join(web, 'app')
  const check = (run, cwd) => [{ kind: 'functional', run, expect: 'Passa', ...(cwd ? { cwd } : {}) }]
  state.plan.cwd = api
  Object.assign(state.tasks.T1, { project: api, validation: check('dotnet test') })
  state.tasks.T3 = { id: 'T3', state: 'done', title: 'Tela', project: web, validation: check('npm test', app) }
  const contract = artifact(state)
  startQaReview(state, contract, opts)
  finishQaReview(state, { attempt: 1, delivery: contract.delivery, summary: 'Duas divergências', isolation,
    results: contract.scenarios.map(({ id }) => ({ id, outcome: 'fail', evidence: 'Dados sintéticos conferidos' })),
    findings: [{ ...finding, proof: proven }, { ...finding, id: 'Q2', scenarios: ['delivery-T3'], proof: proven }],
  }, at)
  const request = { attempt: '1', findings: 'Q1,Q2' }
  const proposal = qaCorrectionPlan(state, request)
  const steps = proposal.tasks.slice(-2).map(task => [task.validation[0].run, task.validation[0].cwd])
  assert.deepEqual(steps, [['dotnet test', undefined], ['npm test', app]])
  assert.deepEqual(verifyQaCorrectionPlan(state, proposal, '1', approved), proposal.qaCorrections)
  // Sem checagem no projeto do achado, o motor pede o comando em vez de tomar o de outro projeto.
  delete state.tasks.T1.validation
  const stale = structuredClone(state)
  stale.qaReview.attempts[0].contract.scope = proposeQaReview(state, 'Agenda de teste').scope
  stale.qaReview.attempts[0].contract.delivery = proposeQaReview(state, 'Agenda de teste').delivery
  assert.throws(() => qaCorrectionPlan(stale, { attempt: '1', findings: 'Q1' }), /Finding Q1 .*--test-command/)
  assert.equal(qaCorrectionPlan(stale, { attempt: '1', findings: 'Q1', testCommand: 'dotnet test' }).tasks.at(-1).validation[0].run, 'dotnet test')
})
