import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, check } from './fixtures/approved-graph.mjs'
import { phasePlanningContext } from '../scripts/validation.mjs'

for (const lang of ['en', 'pt-BR']) test(`pulo individual preserva a discussão das outras tarefas da fase em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const before = f.state(), events = f.events()
  f.rejects(/confirmed-by-user/, 'skip-discussion', 'T1', '--reason', 'Fluxo operacional já aprovado')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.ok('skip-discussion', 'T1', '--reason', 'Fluxo operacional já aprovado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Procedimento existente suficiente', '--confirmed-by-user')
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user'); f.ok('start', 'T1', '--agent', 'executor')
  const selected = f.state().tasks.T1
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['T2'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.deepEqual(f.state().tasks.T1, selected)
  assert.equal(f.state().tasks.T2.planningSkips.length, 0)
})

test('pulo individual não altera rodada ativa nem dispensa confirmação de contrato', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.ok('begin-phase-discussion', 'F1')
  const before = f.state(), events = f.events()
  f.rejects(/active|ativa/, 'skip-discussion', 'T1', '--reason', 'Ainda há trabalho atribuído', '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

test('adiamento exige motivo antes de alterar a tarefa ou o histórico', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const before = f.state(), events = f.events()
  for (const [args, expected] of [[[], /defer needs --reason/], [['--reason'], /Option --reason requires a value/], [['--reason', '   '], /defer needs --reason/]]) {
    f.rejects(expected, 'defer', 'T1', ...args)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
  f.ok('defer', 'T1', '--reason', 'Dependência externa ainda indisponível')
  assert.equal(f.state().tasks.T1.state, 'blocked')
  assert.deepEqual(f.state().tasks.T2, before.tasks.T2)
})

test('adiar uma tarefa libera os outros planos e retoma somente a tarefa adiada', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('begin-phase-discussion', 'F1'); f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.ok('defer', 'T3', '--reason', 'Publicação externa ainda indisponível')
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const preserved = structuredClone(f.state().tasks.T1.taskPlan)
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user'); f.ok('start', 'T1', '--agent', 'executor')
  f.ok('unblock', 'T3')
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T3'])
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.deepEqual(f.state().tasks.T1.taskPlan, preserved)
})

test('descartar plano mantém histórico e exige planejamento novo somente da tarefa escolhida', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.planPhase('F1')
  const before = f.state(), events = f.events()
  f.rejects(/confirmed-by-user/, 'discard-plan', 'T2', '--reason', 'Entrega externa mudou')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.ok('discard-plan', 'T2', '--reason', 'Entrega externa mudou', '--confirmed-by-user')
  assert.equal(f.state().tasks.T2.taskPlan, undefined)
  assert.deepEqual(f.state().tasks.T2.planningDiscardHistory.at(-1).plan, before.tasks.T2.taskPlan)
  assert.deepEqual(f.state().tasks.T1, before.tasks.T1)
  f.rejects(/planning|planejamento/, 'start', 'T2', '--agent', 'executor')
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T2'])
})

test('fase anexada preserva aliases e usa o próximo identificador disponível', t => {
  const f = fixture(t, { phase: true })
  const state = f.state(); state.taskIdAliases = { T2: 'T1' }; f.importState(state)
  const before = f.state(), events = f.events()
  f.plan.tasks.push({ ...f.plan.tasks[0], id: 'T3', phase: 'F2' }); f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--dry-run')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.plan.tasks.at(-1).id = 'T2'; f.writePlan()
  f.rejects(/alias.*T2|T2.*alias/, 'sync-plan', '--plan', f.source, '--dry-run')
})

test('decisões individuais preservam confirmação pendente, trabalho ativo e histórico bloqueado', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const initial = f.state()
  initial.phaseWorkflows.F1.contractConfirmationRequired = { tasks: ['T1'], proposed: true }
  f.importState(initial)
  f.rejects(/pending contract confirmation/, 'skip-discussion', 'T1', '--reason', 'Não pode ignorar novo contrato', '--confirmed-by-user')
  delete initial.phaseWorkflows.F1.contractConfirmationRequired; f.importState(initial)
  f.planPhase('F1')
  f.ok('defer', 'T2', '--reason', 'Dependência externa')
  f.ok('discard-plan', 'T2', '--reason', 'Artefato externo mudou', '--confirmed-by-user')
  f.rejects(/no task plan/, 'discard-plan', 'T2', '--reason', 'Repetição', '--confirmed-by-user')
  f.ok('unblock', 'T2')
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user'); f.ok('start', 'T1', '--agent', 'executor')
  const active = f.state(), events = f.events()
  f.rejects(/active or terminal/, 'discard-plan', 'T1', '--reason', 'Trabalho ativo', '--confirmed-by-user')
  f.rejects(/assigned work/, 'defer', 'T1', '--reason', 'Trabalho ativo')
  assert.deepEqual(f.state(), active); assert.equal(f.events(), events)
  f.ok('block', 'T1', '--reason', 'Pausa externa')
  f.rejects(/active or terminal/, 'discard-plan', 'T1', '--reason', 'Execução bloqueada', '--confirmed-by-user')
  f.rejects(/assigned work/, 'defer', 'T1', '--reason', 'Execução bloqueada')
})

test('descarte não reativa dispensa antiga e uma nova decisão explícita permanece possível', t => {
  const f = fixture(t)
  f.skipTaskPlan()
  f.ok('plan-task', 'T1', '--agent', 'planner')
  const path = join(f.plans, 'novo-plano.json')
  writeFileSync(path, JSON.stringify({ research: [{ source: 'Contrato', findings: 'Critério conferido' }], decisions: [],
    steps: ['Conferir o comportamento aprovado'], verification: [{ criterion: check.expect, check: 1 }], openQuestions: [] }))
  f.ok('finish-planning', 'T1', '--plan', path)
  f.ok('discard-plan', 'T1', '--reason', 'Plano precisa ser revisto', '--confirmed-by-user')
  f.rejects(/planning/, 'start', 'T1', '--agent', 'executor')
  f.ok('skip-planning', 'T1', '--reason', 'Nova decisão explícita após descarte', '--confirmed-by-user')
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user')
  f.ok('start', 'T1', '--agent', 'executor')
})

test('adiamento de tarefa falhada restaura a rota anterior e encerra o recibo de adiamento', t => {
  const f = fixture(t, { phase: true })
  f.planPhase('F1')
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user')
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('fail', 'T1', '--reason', 'Entrega precisa de correção')
  const previous = f.state().tasks.T1.individualPlanning === true
  f.ok('defer', 'T1', '--reason', 'Aguardando dependência externa antes da nova tentativa')
  f.ok('unblock', 'T1')
  assert.equal(f.state().tasks.T1.state, 'failed')
  assert.equal(f.state().tasks.T1.individualPlanning === true, previous)
  assert.equal(f.state().tasks.T1.phaseDeferred, undefined)
})

test('adiamento preserva a rota individual aprovada sem iniciar execução automaticamente', t => {
  const f = fixture(t, { phase: true })
  f.skipTaskPlan()
  const decision = structuredClone(f.state().tasks.T1.planningSkips.at(-1))
  f.ok('defer', 'T1', '--reason', 'Esperar dependência externa')
  f.ok('unblock', 'T1')
  assert.equal(f.state().tasks.T1.individualPlanning, true)
  assert.equal(f.state().tasks.T1.state, 'pending')
  assert.equal(f.state().tasks.T1.attempts.length, 0)
  assert.deepEqual(f.state().tasks.T1.planningSkips.at(-1), decision)
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user')
  f.ok('start', 'T1', '--agent', 'executor')
})

// Uma pausa interna para replanejamento mantém a tentativa ativa; dispensar o planejamento não pode descartá-la.
test('skip-planning aceita a pausa interna para replanejamento e o unblock retoma a tentativa original', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.skipTaskPlan('T1'); f.ok('start', 'T1', '--agent', 'executor')
  f.ok('pause-replanning', 'T1', '--reason', 'Revisar o plano da entrega')
  f.ok('skip-discussion', 'T1', '--reason', 'Contrato inalterado', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Plano registrado continua suficiente', '--confirmed-by-user')
  const paused = f.state().tasks.T1
  assert.equal(paused.state, 'blocked'); assert.equal(paused.stateBeforeBlock, 'running'); assert.equal(paused.planningSkips.length, 2)
  assert.match(f.ok('ready'), /T1: .*next: unblock T1/)
  f.ok('unblock', 'T1')
  const resumed = f.state().tasks.T1
  assert.equal(resumed.state, 'running'); assert.equal(resumed.attempts.length, 1)
})

test('skip-planning continua recusando a tarefa bloqueada por pergunta externa', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }] })
  f.skipTaskPlan('T1'); f.ok('start', 'T1', '--agent', 'executor')
  f.ok('block', 'T1', '--reason', 'Aguardar decisão do usuário', '--question', 'Qual prazo vale para a entrega?')
  const before = f.state(), events = f.events()
  f.rejects(/T1 is blocked: .*Use unblock/,
    'skip-planning', 'T1', '--reason', 'Plano suficiente', '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

// Quando o contrato muda somente nas dependências, o aceite explícito do usuário para o contrato exato reaproveita o plano anterior.
const pausedWithChangedDeps = (t, change = () => {}, lang = 'en') => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.ok('skip-stages', 'T1', '--stages', 'discussion,planning,execution,review', '--reason', 'Entregue fora do Prumo', '--confirmed-by-user')
  f.skipTaskPlan('T2'); f.ok('start', 'T2', '--agent', 'executor')
  f.ok('pause-replanning', 'T2', '--reason', 'A tarefa passa a depender de T1')
  const previous = f.state()
  f.plan.tasks[1].deps = ['T1']; change(f.plan.tasks[1]); f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  return { f, oldDigest: phasePlanningContext(previous, previous.tasks.T2), digest: phasePlanningContext(f.state(), f.state().tasks.T2) }
}

for (const lang of ['en', 'pt-BR']) test(`mudança só de dependências exige o aceite do contrato exato em ${lang}`, t => {
  const { f, digest } = pausedWithChangedDeps(t)
  const before = f.state(), events = f.events()
  const refused = f.cli('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--confirmed-by-user', '--lang', lang)
  assert.equal(refused.status, 1, refused.stdout + refused.stderr)
  assert.match(refused.stdout + refused.stderr, new RegExp(`show-contract T2 --diff.*skip-planning T2 --reason <(reason|motivo)> --contract ${digest} --confirmed-by-user`))
  assert.match(refused.stdout + refused.stderr, lang === 'en' ? /changed only its dependencies/ : /mudou somente nas dependências/)
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

test('aceite do contrato com dependências alteradas reaproveita o plano anterior e retoma a tentativa', t => {
  const { f, digest } = pausedWithChangedDeps(t)
  const previousSkip = f.state().tasks.T2.planningSkips.at(-1)
  f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  const task = f.state().tasks.T2, decision = task.planningSkips.at(-1)
  assert.equal(task.state, 'blocked'); assert.equal(task.stateBeforeBlock, 'running')
  const { inputDigest, ...acceptance } = decision.contractAcceptance
  assert.match(inputDigest, /^[0-9a-f]{64}$/); assert.notEqual(inputDigest, task.attempts[0].inputDigest)
  assert.deepEqual(acceptance, { digest, fields: ['deps'], confirmedByUser: true, attempt: 1, attemptInputDigest: task.attempts[0].inputDigest })
  assert.equal(decision.reusedPlanningSkip, previousSkip.decisionId)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationHistory.at(-1).result, 'accepted-dependencies')
  assert.match(f.events(), /"contractAcceptance"/)
  f.ok('authorize', '--scope', 'tasks:T2', '--confirmed-by-user')
  f.ok('unblock', 'T2')
  const resumed = f.state().tasks.T2
  assert.equal(resumed.state, 'running'); assert.equal(resumed.attempts.length, 1)
  f.ok('review', 'T2', '--agent', 'reviewer')
  f.ok('validate', 'T2', '--ok', '--evidence', 'Comportamento aprovado conferido', '--cwd', f.project)
  f.ok('done', 'T2')
  assert.equal(f.state().tasks.T2.state, 'done')
})

test('aceite de contrato antigo é recusado sem gravar', t => {
  const { f, oldDigest } = pausedWithChangedDeps(t)
  const before = f.state(), events = f.events()
  f.rejects(/does not match the current contract/, 'skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', oldDigest, '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

test('mudança além das dependências continua exigindo discussão', t => {
  const { f, digest } = pausedWithChangedDeps(t, task => { task.title = 'Entrega revisada' })
  const before = f.state(), events = f.events()
  f.rejects(/requires the pending contract confirmation before an individual skip/, 'skip-planning', 'T2', '--reason', 'Mudou mais que dependências', '--contract', digest, '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

// Uma tarefa adiada depois da discussão aguarda trabalho externo; ela não entra no planejamento da fase até o unblock.
test('tarefa adiada após a discussão fica fora do plan-phase e só ela pede novo ciclo após o unblock', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('begin-phase-discussion', 'F1'); f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('defer', 'T3', '--reason', 'Interface externa ainda não publicada')
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  const round = f.state().phaseWorkflows.F1.planningAttempts.at(-1)
  assert.deepEqual(round.targets, ['T1', 'T2'])
  assert.deepEqual(round.contextTargets, ['T1', 'T2', 'T3'])
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('unblock', 'T3')
  const planned = f.state().tasks
  assert.ok(planned.T1.taskPlan && planned.T2.taskPlan); assert.equal(planned.T3.taskPlan, undefined)
  const ready = f.ok('ready')
  assert.match(ready, /T3 .*ready_to_plan.*→ plan-phase F1/)
  assert.match(ready, /T2 .*→ start T2/)
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T3'])
  assert.deepEqual(f.state().tasks.T2.taskPlan, planned.T2.taskPlan)
})

test('tarefa adiada antes da discussão continua fora da rodada como hoje', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('defer', 'T3', '--reason', 'Interface externa ainda não publicada')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['T1', 'T2'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T1', 'T2'])
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
})

test('tarefa adiada durante o planejamento sai da rodada aberta como hoje', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('begin-phase-discussion', 'F1'); f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.ok('defer', 'T3', '--reason', 'Interface externa ainda não publicada')
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T1', 'T2'])
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
})

for (const lang of ['en', 'pt-BR']) test(`atribuição incompleta de planejadores lista os alvos e sugere defer em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('begin-phase-discussion', 'F1'); f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const before = f.state(), events = f.events()
  const output = f.rejects(lang === 'en'
    ? /phase agent assignments must cover every target exactly once; round targets: T1, T2, T3; not covered: T3\. If a task should not be planned now, run defer <task> --reason <reason>/
    : /as atribuições de agentes da fase devem cobrir cada alvo exatamente uma vez; alvos da rodada: T1, T2, T3; sem atribuição: T3\. Se uma tarefa não deve ser planejada agora, execute defer <tarefa> --reason <motivo>/,
    'plan-phase', 'F1', '--agent', 'T1=planner-a', '--agent', 'T2=planner-b', '--plan-dir', f.plans)
  if (lang === 'pt-BR') assert.doesNotMatch(output, /phase agent assignments/)
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.rejects(lang === 'en' ? /this run uses phase planning; use begin-phase-discussion/ : /esta execução usa planejamento por fase; use begin-phase-discussion/, 'begin-discussion', 'T1')
})

// Tarefas que dependem de outra da mesma fase bloqueada externamente continuam na rodada; o aviso só oferece o defer.
for (const lang of ['en', 'pt-BR']) test(`rodada de fase avisa dependentes de tarefa bloqueada sem mudar os alvos em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2', deps: ['T1'] }, { id: 'T3', deps: ['T1'] }, { id: 'T4' }] })
  f.ok('block', 'T1', '--reason', 'Aguardar publicação externa')
  const discussion = f.ok('begin-phase-discussion', 'F1')
  const warning = lang === 'en'
    ? /T2 and T3 depend on T1, blocked in this phase; they stay in this round\. To plan them later, run: defer T2 --reason <reason>; defer T3 --reason <reason>/
    : /T2 e T3 dependem de T1, bloqueada nesta fase; elas continuam nesta rodada\. Para planejá-las depois, execute: defer T2 --reason <motivo>; defer T3 --reason <motivo>/
  assert.match(discussion, warning)
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['T2', 'T3', 'T4'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.match(f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans), warning)
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T2', 'T3', 'T4'])
})

test('no modo por tarefa, o aceite de dependências alteradas também reaproveita o plano e retoma a tentativa', t => {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.ok('skip-stages', 'T1', '--stages', 'discussion,planning,execution,review', '--reason', 'Entregue fora do Prumo', '--confirmed-by-user')
  f.skipTaskPlan('T2'); f.ok('start', 'T2', '--agent', 'executor')
  f.ok('pause-replanning', 'T2', '--reason', 'A tarefa passa a depender de T1')
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  assert.ok(f.state().tasks.T2.contractConfirmationRequired)
  const digest = phasePlanningContext(f.state(), f.state().tasks.T2)
  f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  const task = f.state().tasks.T2
  assert.equal(task.contractConfirmationRequired, null)
  assert.equal(task.contractConfirmations.at(-1).result, 'accepted-dependencies')
  f.ok('authorize', '--scope', 'tasks:T2', '--confirmed-by-user')
  f.ok('unblock', 'T2')
  assert.equal(f.state().tasks.T2.state, 'running')
})

test('o aceite de dependências reaproveita o plano de fase registrado', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.ok('skip-stages', 'T1', '--stages', 'discussion,planning,execution,review', '--reason', 'Entregue fora do Prumo', '--confirmed-by-user')
  f.planPhase('F1'); f.ok('start', 'T2', '--agent', 'executor')
  f.ok('pause-replanning', 'T2', '--reason', 'A tarefa passa a depender de T1')
  const planDigest = f.state().tasks.T2.taskPlan.digest
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  const digest = phasePlanningContext(f.state(), f.state().tasks.T2)
  f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  assert.equal(f.state().tasks.T2.planningSkips.at(-1).reusedPlanDigest, planDigest)
})

test('mudança na descrição do plano e --contract sem mudança pendente continuam recusados', t => {
  const { f, digest } = pausedWithChangedDeps(t)
  f.plan.description = 'Descrição revisada do plano'; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  const current = phasePlanningContext(f.state(), f.state().tasks.T2)
  assert.notEqual(current, digest)
  const before = f.state(), events = f.events()
  f.rejects(/requires the pending contract confirmation before an individual skip/, 'skip-planning', 'T2', '--reason', 'Só dependências', '--contract', current, '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  const g = fixture(t, { tasks: [{ id: 'T1' }] })
  g.ok('skip-discussion', 'T1', '--reason', 'Escopo aprovado', '--confirmed-by-user')
  const snapshot = g.state(), log = g.events()
  g.rejects(/has no pending contract change limited to its dependencies/, 'skip-planning', 'T1', '--reason', 'Sem discussão', '--contract', 'abc', '--confirmed-by-user')
  assert.deepEqual(g.state(), snapshot); assert.equal(g.events(), log)
})

for (const lang of ['en', 'pt-BR']) test(`aviso de dependentes concorda com uma tarefa e com várias bloqueadas em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3', deps: ['T1', 'T2'] }, { id: 'T4' }] })
  f.ok('block', 'T1', '--reason', 'Aguardar publicação externa'); f.ok('block', 'T2', '--reason', 'Aguardar publicação externa')
  assert.match(f.ok('begin-phase-discussion', 'F1'), lang === 'en'
    ? /WARNING: T3 depends on T1 and T2, all blocked in this phase; it stays in this round\. To plan it later, run: defer T3 --reason <reason>/
    : /AVISO: T3 depende de T1 e T2, bloqueadas nesta fase; ela continua nesta rodada\. Para planejá-la depois, execute: defer T3 --reason <motivo>/)
})

for (const lang of ['en', 'pt-BR']) test(`plan-phase explica agente atribuído a tarefa fora da rodada e fase sem alvos em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }, { id: 'T3' }] })
  f.ok('begin-phase-discussion', 'F1'); f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('defer', 'T3', '--reason', 'Interface externa ainda não publicada')
  const before = f.state(), events = f.events()
  f.rejects(lang === 'en'
    ? /phase agent assignment T3=planner-c does not name a target of this round; round targets: T1, T2\. A task deferred or blocked after the discussion stays out of the round until unblock/
    : /a atribuição de agente da fase T3=planner-c não indica um alvo desta rodada; alvos da rodada: T1, T2\. Uma tarefa adiada ou bloqueada depois da discussão fica fora da rodada até o unblock/,
    'plan-phase', 'F1', '--agent', 'T1=planner-a', '--agent', 'T2=planner-b', '--agent', 'T3=planner-c', '--plan-dir', f.plans)
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.artifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.rejects(lang === 'en' ? /F1 has no task requiring a phase plan/ : /F1 não tem tarefa que exija plano de fase/, 'plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
})

// O ready e a confirmação do aceite apontam o comando exato e a autorização revogada pelo sync-plan antes do unblock.
for (const lang of ['en', 'pt-BR']) test(`ready indica o aceite das dependências e a nova autorização antes do unblock em ${lang}`, t => {
  const { f, digest } = pausedWithChangedDeps(t, () => {}, lang)
  const before = f.ok('ready')
  assert.match(before, new RegExp(`skip-planning T2 --reason <(reason|motivo)> --contract ${digest} --confirmed-by-user`))
  assert.match(before, /begin-discussion T2/)
  const accepted = f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  const next = lang === 'en' ? /next: authorize --scope tasks:T2 --confirmed-by-user, then unblock T2/ : /próximo(?: passo)?: authorize --scope tasks:T2 --confirmed-by-user e depois unblock T2/
  assert.match(accepted, next)
  assert.match(f.ok('ready'), next)
  f.ok('authorize', '--scope', 'tasks:T2', '--confirmed-by-user')
  assert.match(f.ok('ready'), lang === 'en' ? /T2: .*next: unblock T2/ : /T2: .*próximo(?: passo)?: unblock T2/)
})

// O aceite vale só para o recibo de entradas apresentado; uma mudança posterior nas dependências volta a ser detectada.
test('mudança no recibo de entradas depois do aceite das dependências volta a recusar a retomada', t => {
  const { f, digest } = pausedWithChangedDeps(t)
  f.ok('skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  f.ok('authorize', '--scope', 'tasks:T2', '--confirmed-by-user')
  const changed = f.state()
  changed.tasks.T1.completionDecision.reason = 'Entrega externa substituída depois do aceite'
  f.importState(changed)
  f.rejects(/T2 dependency input receipt changed after execution started/, 'unblock', 'T2')
})

test('aceite de dependências ainda pendentes é recusado até que elas terminem', t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.skipTaskPlan('T2'); f.ok('start', 'T2', '--agent', 'executor')
  f.ok('pause-replanning', 'T2', '--reason', 'A tarefa passa a depender de T1')
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  const digest = phasePlanningContext(f.state(), f.state().tasks.T2)
  const before = f.state(), events = f.events()
  f.rejects(/T2 must wait for its new dependencies before the user accepts the changed contract: T2 still waiting on: T1/,
    'skip-planning', 'T2', '--reason', 'Só as dependências mudaram', '--contract', digest, '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

// Enquanto as novas dependências não terminam, o aceite seria recusado; o ready orienta aguardar antes de aceitar.
for (const lang of ['en', 'pt-BR']) test(`ready pede para aguardar dependências novas antes do aceite do contrato em ${lang}`, t => {
  const f = fixture(t, { phase: true, lang, tasks: [{ id: 'T1' }, { id: 'T2' }] })
  f.skipTaskPlan('T2'); f.ok('start', 'T2', '--agent', 'executor')
  f.ok('pause-replanning', 'T2', '--reason', 'A tarefa passa a depender de T1')
  f.plan.tasks[1].deps = ['T1']; f.writePlan()
  f.ok('sync-plan', '--plan', f.source, '--confirm-invalidation')
  for (const output of [f.ok('ready'), f.ok('status')]) {
    assert.match(output, lang === 'en'
      ? /T2 changed only its dependencies: wait until T1 are done or skipped, then ask the user to accept the exact contract with skip-planning T2 --reason <reason> --contract <digest> --confirmed-by-user/
      : /o contrato de T2 mudou somente nas dependências: aguarde até que T1 estejam concluídas ou puladas e depois peça ao usuário que aceite o contrato exato com skip-planning T2 --reason <motivo> --contract <digest> --confirmed-by-user/)
    assert.doesNotMatch(output, /--contract [0-9a-f]{64}/)
  }
})
