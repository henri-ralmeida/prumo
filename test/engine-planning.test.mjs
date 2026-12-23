import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as validationRuntime from '../scripts/validation.mjs'
import * as readinessRuntime from '../scripts/execution-readiness.mjs'
import { hydrateDiscoveries } from '../scripts/discovery-history.mjs'
import { isReadyForReview } from '../scripts/review-readiness.mjs'
import { currentStageSkips } from '../scripts/stage-skips.mjs'
import { initializeLegacyPlanFixture } from './fixtures/legacy-plan-init.mjs'

const engine = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/engine.mjs')
const validation = [{ kind: 'functional', run: 'node check.cjs', expect: 'delivery behavior passes' }]

test('planejamento aberto com vínculo legado conclui sem perder a discussão aprovada', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega aprovada' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const state = f.state(), round = state.phaseWorkflows.F1.planningAttempts.at(-1)
  const digest = round.discussionDigest
  round.discoveryDigest = digest
  delete round.discussionDigest
  delete round.discussionDecision
  f.save(state)
  const events = f.events()
  assert.match(f.ok('status').stdout, /phase F1 planning round 1: current/)
  assert.deepEqual(f.state(), state)
  assert.equal(f.events(), events)
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const completed = f.state()
  assert.equal(completed.tasks.A.taskPlan.phaseDecision, 'discussed')
  assert.equal(completed.tasks.A.taskPlan.phaseDecisionDigest, digest)
  assert.equal(completed.tasks.A.taskPlan.phaseDiscoveryDigest, digest)
  assert.equal(completed.phaseWorkflows.F1.planningAttempts.at(-1).result, 'planned')
  assert.deepEqual(completed.phaseWorkflows.F1.discussionAttempts, state.phaseWorkflows.F1.discussionAttempts)
  assert.equal(completed.tasks.A.attempts.length, 0)
})

test('status reconhece planejamento encerrado com vínculo legado da discussão sem alterar o histórico', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega aprovada' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const state = f.state(), round = state.phaseWorkflows.F1.planningAttempts.at(-1)
  assert.equal(typeof round.discussionDigest, 'string')
  round.discoveryDigest = round.discussionDigest
  delete round.discussionDigest
  f.save(state)
  const events = f.events(), output = f.ok('status').stdout
  assert.match(output, /phase F1 planning round 1: current/)
  assert.deepEqual(f.state(), state)
  assert.equal(f.events(), events)
})

for (const lang of ['en', 'pt-BR']) test(`discussao da vizinha nao indica replanejamento de execucao valida em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega aprovada' },
    { id: 'B', phase: 'F1', title: 'Entrega vizinha' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const plan = f.state().tasks.A.taskPlan
  f.ok('start', 'A', '--agent', 'executor')
  f.plan.tasks[1].title = 'Contrato novo da vizinha'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['B'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const before = f.state().tasks.A
  const hydrated = hydrateDiscoveries(f.state(), join(f.root, '.specs/graph/phase-negative'))
  assert.equal(validationRuntime.hasCurrentTaskScope(hydrated, hydrated.tasks.A), true)
  const output = f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user').stdout
  assert.doesNotMatch(output, /pause-replanning A/)
  f.ok('review', 'A', '--agent', 'reviewer')
  f.ok('validate', 'A', '--ok', '--evidence', 'Entrega inalterada inspecionada', '--cwd', f.project)
  assert.deepEqual(f.state().tasks.A.taskPlan, plan)
  assert.equal(f.state().tasks.A.attempts.length, 1)
  const stale = f.state()
  stale.tasks.A.title = 'Contrato realmente alterado'
  f.save(stale)
  assert.match(f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user').stdout, /pause-replanning A/)
  const events = f.events(), beforeRefusal = f.state()
  f.rejects(/execution scope needs current planning|escopo de execução/, 'validate', 'A', '--ok',
    '--evidence', 'Um aviso nao dispensa contrato vigente', '--cwd', f.project)
  assert.deepEqual(f.state(), beforeRefusal)
  assert.equal(f.events(), events)
})

for (const lang of ['en', 'pt-BR']) test(`planejamento distingue proposta, resposta sem origem e resposta literal em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), plan = JSON.parse(readFileSync(path, 'utf8'))
  plan.externalDeliverables = [{ location: '/entregas/resultado.sql', purpose: 'Execução manual após revisão' }]
  plan.openQuestions = [
    { question: 'Keep the approved phase behavior?', answer: 'Yes.', blocking: false, decideBy: 'user-now' },
    { question: 'Formato legado?', answer: 'CSV', blocking: false, decideBy: 'user-now' },
    { question: 'Destino?', proposedAnswer: 'Pasta de entregas', blocking: false, decideBy: 'user-now' },
    { question: 'Implementação?', proposedAnswer: 'Reusar função', blocking: false, decideBy: 'executor' },
  ]
  writeFileSync(path, JSON.stringify(plan))
  const output = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans).stdout
  assert.match(output, lang === 'en' ? /user-discussion/ : /discussão com o usuário/)
  assert.match(output, lang === 'en' ? /unverified/ : /não verificada/)
  assert.match(output, lang === 'en' ? /not a user answer/ : /não é uma resposta do usuário/)
  assert.match(output, /resultado.sql/)
  assert.deepEqual(f.state().tasks.A.taskPlan.externalDeliverables, plan.externalDeliverables)
  f.rejects(/unresolved questions|sem resposta|pergunta/i, 'start', 'A', '--agent', 'executor')
  const legacy = f.state().tasks.A.taskPlan.openQuestions[1]
  f.ok('answer-question', legacy.questionRef, '--answer', 'CSV', '--confirmed-by-user')
  const question = f.state().tasks.A.taskPlan.openQuestions[2]
  f.ok('answer-question', question.questionRef, '--answer', 'Destino confirmado', '--confirmed-by-user')
  const shown = JSON.parse(f.ok('show-contract', 'A').stdout)
  assert.equal(shown.questionResolutions.at(-1).confirmedByUser, true)
  assert.equal(shown.questionResolutions.at(-1).answer, 'Destino confirmado')
  f.ok('start', 'A', '--agent', 'executor')
})

for (const lang of ['en', 'pt-BR']) test(`resposta do planejador sem origem verificada mantém a pergunta pendente para o usuário em ${lang}`, t => {
  // Uma pergunta para o usuário agora só deixa de bloquear o despacho com a resposta dele: a resposta escrita
  // pelo planejador vira proposta, enquanto a resposta igual à discussão registrada (pergunta respondida ou
  // decisão) continua aceita e não é pedida de novo.
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  const discoveryPath = f.discovery('F1'), discovery = JSON.parse(readFileSync(discoveryPath, 'utf8'))
  discovery.decisions = [{ question: 'Formato do relatório?', answer: 'CSV' }]
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  f.ok('finish-phase-discussion', 'F1', '--context', discoveryPath)
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), plan = JSON.parse(readFileSync(path, 'utf8'))
  plan.openQuestions = [
    { question: 'Keep the approved phase behavior?', answer: 'Yes.', blocking: false, decideBy: 'user-now' },
    { question: 'Qual pasta de destino?', answer: 'Pasta de entregas', blocking: false, decideBy: 'user-now' },
    { question: 'Formato do relatório?', answer: 'CSV', blocking: false, decideBy: 'user-now' },
  ]
  writeFileSync(path, JSON.stringify(plan))
  const output = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans).stdout
  assert.equal(f.state().tasks.A.taskPlan.userNowAnswerRule, 'user-verified')
  const [verified, planner, decided] = f.state().tasks.A.taskPlan.openQuestions.map(item => item.questionRef)
  const pendingHeading = lang === 'en' ? 'open questions for the user now:' : 'perguntas em aberto para o usuário agora:'
  const answeredHeading = lang === 'en' ? 'answered questions recorded in the plan:' : 'perguntas respondidas registradas no plano:'
  const pending = output.slice(output.indexOf(pendingHeading)), answered = output.slice(output.indexOf(answeredHeading), output.indexOf(pendingHeading))
  assert.ok(output.includes(pendingHeading))
  assert.ok(pending.includes(`${planner} (A): Qual pasta de destino?`))
  assert.match(answered, new RegExp(verified))
  assert.match(answered, new RegExp(decided))
  assert.doesNotMatch(answered, new RegExp(planner))
  const records = readinessRuntime.openQuestionRecords(f.state())
  assert.equal(records.find(item => item.ref === planner).question.answer, undefined)
  assert.equal(records.find(item => item.ref === planner).question.proposedAnswer, 'Pasta de entregas')
  assert.equal(records.find(item => item.ref === verified).question.answer, 'Yes.')
  assert.equal(records.find(item => item.ref === decided).question.answer, 'CSV')
  const status = f.ok('status').stdout
  assert.match(status, new RegExp(planner))
  assert.doesNotMatch(status, new RegExp(verified))
  assert.doesNotMatch(status, new RegExp(decided))
  const refusal = f.rejects(new RegExp(planner), 'start', 'A', '--agent', 'executor')
  assert.ok((refusal.stdout + refusal.stderr).includes(lang === 'en'
    ? `for questions for the user now (${planner}), ask the user and record the literal answer with answer-question <ref> --answer "..." --confirmed-by-user`
    : `para perguntas ao usuário agora (${planner}), pergunte ao usuário e registre a resposta literal com answer-question <ref> --answer "..." --confirmed-by-user`))
  f.ok('answer-question', planner, '--answer', 'Pasta confirmada pelo usuário', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor')
})

test('plano gravado antes da regra de resposta verificada continua iniciando com a resposta registrada', t => {
  // Planos anteriores à atualização não têm a marca: a resposta registrada pelo planejador continua valendo, para
  // que execuções existentes ainda não iniciadas não travem, e a identidade (digest) do plano não muda.
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), plan = JSON.parse(readFileSync(path, 'utf8'))
  plan.openQuestions = [{ question: 'Qual pasta de destino?', answer: 'Pasta de entregas', blocking: false, decideBy: 'user-now' }]
  writeFileSync(path, JSON.stringify(plan))
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const state = f.state(), recorded = state.tasks.A.taskPlan
  f.rejects(/unresolved questions due before it starts/, 'start', 'A', '--agent', 'executor')
  delete recorded.userNowAnswerRule
  assert.equal(validationRuntime.taskPlanDigest(recorded), recorded.digest)
  f.save(state)
  assert.deepEqual(readinessRuntime.overdueQuestions(f.state(), 'A'), [])
  f.ok('start', 'A', '--agent', 'executor')
})

for (const lang of ['en', 'pt-BR']) test(`replanejamento com execução pausada não aceita resposta do planejador em ${lang}`, t => {
  // O novo plano nasce na mesma tentativa já iniciada; mesmo assim a resposta do planejador não vale como resposta
  // do usuário, e a entrega só conclui depois que o usuário responder.
  const f = fixture(t, false, { lang })
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('pause-replanning', 'T1', '--reason', 'Contract needs a user decision')
  f.ok('begin-discussion', 'T1')
  const before = f.state().tasks.T1, round = before.discussionAttempts.at(-1)
  const discoveryPath = join(dirname(f.planPath), 'replanning-discovery.json')
  writeFileSync(discoveryPath, JSON.stringify({ ...before.discovery, roundId: round.roundId, nonce: round.nonce,
    questions: before.discovery.questions.map(question => ({ ...question, roundId: round.roundId })) }))
  f.ok('finish-discussion', 'T1', '--context', discoveryPath)
  f.ok('plan-task', 'T1', '--agent', 'new-planner')
  const planPath = join(dirname(f.planPath), 'replanning-plan.json')
  writeFileSync(planPath, JSON.stringify({ research: [{ source: 'delivery', findings: 'Implementation inspected.' }], decisions: [],
    steps: ['Correct the implementation and run its check.'], verification: [{ criterion: 'delivery behavior passes', check: 1 }],
    openQuestions: [{ question: 'Qual pasta de destino?', answer: 'Pasta do planejador', blocking: false, decideBy: 'user-now' }] }))
  f.ok('finish-planning', 'T1', '--plan', planPath)
  const task = f.state().tasks.T1, ref = task.taskPlan.openQuestions[0].questionRef
  assert.equal(task.taskPlan.attempt, task.attempts.length)
  assert.equal(task.taskPlan.userNowAnswerRule, 'user-verified')
  assert.match(f.ok('status').stdout, new RegExp(ref))
  f.ok('authorize', '--scope', 'tasks:T1', '--mode', 'auto', '--confirmed-by-user')
  f.ok('unblock', 'T1')
  const refusal = f.rejects(new RegExp(ref), 'done', 'T1')
  assert.match(refusal.stdout + refusal.stderr, lang === 'en' ? /answer-question <ref>/ : /registre a resposta literal com answer-question <ref>/)
  f.ok('answer-question', ref, '--answer', 'Pasta escolhida pelo usuário', '--confirmed-by-user')
  assert.deepEqual(readinessRuntime.overdueQuestions(f.state(), 'T1'), [])
})

for (const lang of ['en', 'pt-BR']) test(`progresso lista lacunas e aceita relato retroativo sem alterar revisão em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), plan = JSON.parse(readFileSync(path, 'utf8'))
  plan.steps = ['Primeiro', 'Segundo', 'Terceiro']
  writeFileSync(path, JSON.stringify(plan))
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(f.ok('start', 'A', '--agent', 'executor').stdout, /--step <N>/)
  f.ok('progress', 'A', '--step', '3', '--agent', 'executor')
  const output = f.ok('review', 'A', '--agent', 'reviewer').stdout
  assert.match(output, lang === 'en' ? /steps without a record: 2;/ : /Passos sem registro: 2;/)
  f.rejects(/current executor|executor atual/, 'progress', 'A', '--step', '2', '--agent', 'reviewer')
  const before = f.state().tasks.A.attempts.at(-1).reviewProgress
  f.ok('progress', 'A', '--step', '2', '--agent', 'executor')
  assert.deepEqual(f.state().tasks.A.attempts.at(-1).executionSteps, [1, 3, 2])
  assert.deepEqual(f.state().tasks.A.attempts.at(-1).reviewProgress, before)
  f.ok('block', 'A', '--reason', 'Aguardar revisão independente')
  const resumed = f.ok('unblock', 'A', '--reviewer', 'reviewer').stdout
  assert.doesNotMatch(resumed, /executor progress stayed|progresso do executor permaneceu|steps without a record|Passos sem registro/)
  f.ok('progress', 'A', '--step', '3', '--agent', 'executor')
  assert.match(f.ok('progress', 'A', '--step', '3', '--agent', 'executor').stdout, /already|já/)
  const validationOutput = f.ok('validate', 'A', '--ok', '--evidence', 'Inspeção independente', '--cwd', f.project).stdout
  assert.doesNotMatch(validationOutput, /steps without a record|passos sem registro/)
})

test('contrato mostra notas e decisões sem alterar digest, contrato ou autorização', t => {
  const f = fixture(t)
  const before = JSON.parse(f.ok('show-contract', 'T1', '--full').stdout)
  const authorization = f.state().tasks.T1.executionAuthorization
  f.ok('note', 'T1', '--text', 'O usuário pediu revisar o destino antes da entrega')
  const state = f.state()
  state.questionResolutions = [
    { byTask: 'T1', questionRef: 'T2:plan:anterior', answer: 'Decisão que afeta outra tarefa' },
    { questionRef: 'T2:plan:outra', answer: 'Contexto exclusivo de outra tarefa' }, {},
  ]
  f.save(state)
  const shown = JSON.parse(f.ok('show-contract', 'T1', '--full').stdout)
  assert.equal(shown.notes.at(-1).text, state.tasks.T1.notes.at(-1).text)
  assert.deepEqual(shown.decisions, state.tasks.T1.taskPlan.decisions)
  assert.deepEqual(shown.questionResolutions, [state.questionResolutions[0]])
  assert.equal(shown.contractDigest, before.contractDigest)
  assert.deepEqual(shown.contract, before.contract)
  assert.match(shown.contextNote, /do not amend or approve/)
  assert.deepEqual(f.state().tasks.T1.executionAuthorization, authorization)
  delete state.tasks.T1.notes
  f.save(state)
  const legacy = JSON.parse(f.ok('show-contract', 'T1', '--full').stdout)
  assert.deepEqual(legacy.notes, [])
  assert.equal(legacy.contractDigest, before.contractDigest)
  assert.deepEqual(f.state(), state)
})

for (const lang of ['en', 'pt-BR']) test(`reordenação exige dependências coerentes e preserva execução histórica em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Antes' }, { id: 'B', phase: 'F2', title: 'Depois', deps: ['A'] }], { lang })
  const before = f.state(), events = f.events()
  f.plan.phases.reverse()
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.rejects(/B <- A/, 'sync-plan', '--plan', f.planPath, '--dry-run')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  f.plan.tasks[0].deps = ['B']; f.plan.tasks[1].deps = []
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  assert.match(f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout, /F2 -> F1/)
  assert.deepEqual(f.state(), before)
  f.ok('sync-plan', '--plan', f.planPath)
  assert.deepEqual(f.state().plan.phases.map(phase => phase.id), ['F2', 'F1'])
  assert.deepEqual(f.state().tasks.A.deps, ['B'])
  assert.match(f.events(), /phaseOrder/)
  const state = f.state(); state.tasks.B.attempts.push({ n: 1, result: 'failed', endedAt: new Date().toISOString() }); f.save(state)
  f.plan.phases.reverse(); f.plan.tasks[0].deps = []; f.plan.tasks[1].deps = ['A']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const historical = f.state(), historicalEvents = f.events()
  const refused = f.rejects(/execution history|histórico de execução/, 'sync-plan', '--plan', f.planPath)
  assert.match(refused.stderr, /sync-plan.*renumber-tasks.*(?:do not renumber phases|não renumeram fases)/)
  assert.match(refused.stderr, /reorder-phases --order/)
  assert.deepEqual(f.state(), historical)
  assert.equal(f.events(), historicalEvents)
})

test('alterar descrição lista fases e tarefas concluídas, mas dispensa fases sem rodadas', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Primeira' }, { id: 'T2', phase: 'F1', title: 'Segunda' },
    { id: 'T3', phase: 'F2', title: 'Terceira' }])
  f.plan.description = 'Primeiro escopo'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  assert.doesNotMatch(f.ok('sync-plan', '--plan', f.planPath).stdout, /confirm-invalidation|completed/)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const legacy = f.state()
  delete legacy.phaseWorkflows.F1.planningAttempts.at(-1).contextTargets
  f.save(legacy)
  const before = JSON.stringify(f.state()), events = f.events()
  f.plan.description = 'Segundo escopo'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const output = f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout
  assert.match(output, /completed discussion for phase F1; tasks: T1, T2/)
  assert.match(output, /completed planning for phase F1; tasks: T1, T2/)
  assert.match(output, /completed planning for task T1/)
  assert.doesNotMatch(output, /completed .* F2|completed .* T3/)
  f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath)
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.ok(f.state().phaseWorkflows.F1.contractConfirmationRequired)
})

function fixture(t, dependent = false, { requireReview = true, lang = 'en' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'prumo-corrective-retry-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), project = join(home, 'project')
  mkdirSync(root); mkdirSync(project)
  writeFileSync(join(project, 'check.cjs'), "require('node:assert/strict').equal(1, 1)\n")
  const planPath = join(root, 'plan.json')
  writeFileSync(planPath, JSON.stringify({ name: 'Corrective retry', requireReview, tasks: [
    ...(dependent ? [{ id: 'T2', title: 'Dependency', validation }] : []),
    { id: 'T1', title: 'Delivery', deps: dependent ? ['T2'] : [], validation },
  ] }))
  const discovery = {
    research: [{ source: 'delivery', findings: 'Current behavior inspected.' }],
    questions: [{ question: 'Preserve the contract?', answer: 'Yes.', channel: 'chat-fallback', round: 1 }],
    coverage: { problem: 'Incorrect delivery.', affected: 'Users.', outcome: 'Correct delivery.', currentBehavior: 'Reviewed.',
      desiredBehavior: 'Approved behavior.', rules: 'Keep contract.', exceptions: 'None.', scope: 'T1.', acceptance: 'Check passes.' },
    decisions: [], deferred: [], executionBoundary: { deferredToExecutor: ['T1'], prematureTaskWork: [] },
    closure: 'No gray area remains.',
  }
  const discoveryPath = join(root, 'discovery.json'), taskPlanPath = join(root, 'task-plan.json')
  writeFileSync(taskPlanPath, JSON.stringify({ research: [{ source: 'delivery', findings: 'Implementation inspected.' }], decisions: [],
    steps: ['Correct the implementation and run its check.'], verification: [{ criterion: 'delivery behavior passes', check: 1 }], openQuestions: [] }))
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: lang }
  const cli = (...args) => spawnSync(process.execPath, [engine, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true })
  const ok = (...args) => {
    if (args[0] === 'start' && !JSON.parse(readFileSync(join(root, '.specs/graph/retry/state.json'), 'utf8')).tasks[args[1]]?.executionAuthorization) {
      const authorization = cli('authorize', '--scope', `tasks:${args[1]}`, '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr)
    if (args[0] === 'init') {
      const authorization = cli('authorize', '--scope', 'run', '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    return result
  }
  const rejects = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern); return result }
  ok('init', '--plan', planPath, '--run', 'retry')
  if (dependent) ok('skip', 'T2', '--reason', 'Dependency explicitly waived')
  ok('begin-discussion', 'T1')
  const round = JSON.parse(readFileSync(join(root, '.specs/graph/retry/state.json'), 'utf8')).tasks.T1.discussionAttempts.at(-1)
  discovery.roundId = round.roundId
  discovery.nonce = round.nonce
  discovery.questions = discovery.questions.map(question => ({ ...question, roundId: round.roundId }))
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  ok('finish-discussion', 'T1', '--context', discoveryPath)
  ok('plan-task', 'T1', '--agent', 'planner')
  ok('finish-planning', 'T1', '--plan', taskPlanPath)
  const statePath = join(root, '.specs/graph/retry/state.json')
  return { project, planPath, ok, rejects, state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    save: state => writeFileSync(statePath, JSON.stringify(state)) }
}

test('staged contract receives one exact acceptance without reusing generic approval', t => {
  const f = fixture(t)
  const oldDiscovery = structuredClone(f.state().tasks.T1.discovery)
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks[0].touches = ['src/Preview.ps1', 'tests/Preview.Tests.ps1']
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  assert.ok(f.state().tasks.T1.contractConfirmationRequired)
  assert.equal(f.state().tasks.T1.contractConfirmationRequired.proposed, true)
  assert.equal(f.state().tasks.T1.executionAuthorization, undefined)
  for (const action of ['start', 'review', 'validate', 'done'])
    f.rejects(/exact user acceptance/, action, 'T1', ...(action === 'start' || action === 'review' ? ['--agent', 'executor'] : []))
  f.rejects(/fresh answered contract confirmation/, 'skip-discussion', 'T1', '--reason', 'An earlier generic approval', '--confirmed-by-user')
  f.ok('begin-discussion', 'T1')
  const round = f.state().tasks.T1.discussionAttempts.at(-1)
  const shown = JSON.parse(f.ok('show-contract', 'T1', '--full').stdout)
  assert.equal(shown.contractDigest, round.confirmsContract[0].digest)
  assert.deepEqual(shown.contract.touches, plan.tasks[0].touches)
  assert.equal(shown.contract.validation[0].run, validation[0].run)
  const path = join(dirname(f.planPath), 'exact-acceptance.json')
  writeFileSync(path, JSON.stringify(oldDiscovery))
  f.rejects(/roundId and nonce/, 'finish-discussion', 'T1', '--context', path)
  const discovery = { ...oldDiscovery, roundId: round.roundId, nonce: round.nonce,
    questions: [{ question: 'Accept this exact contract and continue automatically for this task?',
      answer: 'Yes, accept this contract and continue automatically for this task.', channel: 'chat-fallback', round: 1,
      roundId: round.roundId, confirmsContract: round.confirmsContract }] }
  writeFileSync(path, JSON.stringify({ ...discovery, questions: [{ ...discovery.questions[0],
    confirmsContract: [{ task: 'T1', digest: 'a'.repeat(64) }] }] }))
  f.rejects(/confirmsContract matching/, 'finish-discussion', 'T1', '--context', path)
  writeFileSync(path, JSON.stringify(discovery))
  f.ok('finish-discussion', 'T1', '--context', path)
  assert.equal(f.state().tasks.T1.contractConfirmationRequired, null)
  assert.equal(f.state().tasks.T1.contractConfirmations.at(-1).roundId, round.roundId)
  f.ok('authorize', '--scope', 'tasks:T1', '--mode', 'auto', '--confirmed-by-user')
  assert.equal(f.state().tasks.T1.executionAuthorization.mode, 'auto')
  assert.equal(f.state().tasks.T1.discussionAttempts.filter(item => item.roundId === round.roundId).length, 1)
  // A changed proposal needs a new round, not another use of the old acceptance.
  plan.tasks[0].touches.push('src/Other.ps1')
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  f.ok('begin-discussion', 'T1')
  f.rejects(/roundId and nonce/, 'finish-discussion', 'T1', '--context', path)
  plan.tasks[0].touches.push('src/Later.ps1')
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  f.rejects(/discussion is stale/, 'finish-discussion', 'T1', '--context', path)
})

test('contract proposal keeps a paused execution attempt and original planning history', t => {
  const f = fixture(t)
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('pause-replanning', 'T1', '--reason', 'Contract needs revised scope')
  const before = f.state().tasks.T1
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks[0].touches = ['out']
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  f.ok('begin-discussion', 'T1')
  const current = f.state().tasks.T1
  assert.deepEqual(current.attempts, before.attempts)
  assert.deepEqual(current.planningHistory, before.planningHistory)
  assert.equal(current.planningReturn.stateBeforeBlock, 'running')
  assert.equal(current.discussionAttempts.at(-1).attempt, 1)
  const round = current.discussionAttempts.at(-1), path = join(dirname(f.planPath), 'resumption-acceptance.json')
  const discovery = { ...before.discovery, roundId: round.roundId, nonce: round.nonce,
    questions: [{ question: 'Accept this exact scope and resume automatically?', answer: 'Yes, accept and resume.',
      channel: 'chat-fallback', round: 1, roundId: round.roundId, confirmsContract: round.confirmsContract }] }
  writeFileSync(path, JSON.stringify(discovery))
  f.ok('finish-discussion', 'T1', '--context', path)
  f.ok('plan-task', 'T1', '--agent', 'new-planner')
  f.ok('finish-planning', 'T1', '--plan', join(dirname(f.planPath), 'task-plan.json'))
  f.ok('authorize', '--scope', 'tasks:T1', '--mode', 'auto', '--confirmed-by-user')
  f.ok('unblock', 'T1')
  assert.equal(f.state().tasks.T1.state, 'running')
  assert.deepEqual(f.state().tasks.T1.attempts, before.attempts)
})

test('phase proposals require acceptance for affected targets before any dispatch', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivery' }])
  f.plan.tasks[0].touches = ['out']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  assert.ok(f.state().phaseWorkflows.F1.contractConfirmationRequired)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired.proposed, true)
  f.rejects(/exact user acceptance/, 'start', 'A', '--agent', 'executor')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
})

test('a contract proposal refuses legacy gates before saving or replacing the recovery backup', t => {
  const f = fixture(t), state = f.state()
  state.tasks.T1.planningRequired = false
  state.tasks.T1.discussionRequired = false
  f.save(state)
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks[0].touches = ['out']
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.rejects(/current discussion and planning gates/, 'sync-plan', '--plan', f.planPath, '--propose')
  assert.deepEqual(f.state(), state)
})

test('contract proposals preserve terminal dependencies when global context changes', t => {
  const f = fixture(t, true), before = f.state().tasks.T2
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.description = 'Candidate behavior with preserved delivered dependencies'
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose', '--confirm-invalidation')
  assert.deepEqual(f.state().tasks.T2, before)
  assert.ok(f.state().tasks.T1.contractConfirmationRequired)
})

test('a task-local proposal preserves unrelated nonterminal execution authorization', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'First delivery' },
    { id: 'B', phase: 'F2', title: 'Independent delivery' }])
  const before = f.state().tasks.B
  f.plan.tasks[0].touches = ['out']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  assert.deepEqual(f.state().tasks.B, before)
  assert.equal(f.state().phaseWorkflows.F2.contractConfirmationRequired, undefined)
})

test('STOP de execucao mostra espera e review inicia apenas o despacho da revisao', t => {
  const f=fixture(t)
  f.ok('start','T1','--agent','executor')
  f.ok('activity-start','T1','--role','execution','--agent','executor')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective,'running')
  f.ok('activity-stop','T1','--role','execution','--agent','executor')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective,'ready_for_review')
  assert.equal(f.state().tasks.T1.state,'running','a projecao preserva compatibilidade com os planos persistidos')
  assert.equal(f.state().tasks.T1.attempts[0].reviewStartedAt,undefined)
  f.ok('review','T1','--agent','reviewer')
  const reviewing=JSON.parse(f.ok('graph').stdout)
  assert.equal(reviewing.derived.T1.effective,'reviewing')
  assert.ok(reviewing.tasks.T1.attempts[0].reviewStartedAt)
  assert.equal(reviewing.tasks.T1.attempts[0].activityIntervals.filter(interval=>interval.role==='review').length,0,'despacho ainda exige START antes de medir trabalho')
})

test('bounded reviewer correction reuses the immutable approved plan and reason', t => {
  const f = fixture(t)
  const planned = structuredClone(f.state().tasks.T1.taskPlan)
  f.ok('start', 'T1', '--agent', 'executor-1')
  f.ok('review', 'T1', '--agent', 'reviewer-1')
  f.ok('fail', 'T1', '--reason', 'The normal-delivery branch still returns the wrong value')
  const failed = structuredClone(f.state().tasks.T1)
  f.ok('retry', 'T1')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective, 'ready')
  assert.deepEqual(f.state().tasks.T1.taskPlan, planned)
  assert.deepEqual(f.state().tasks.T1.planningHistory, failed.planningHistory)
  f.ok('start', 'T1', '--agent', 'executor-2')
  const running = f.state().tasks.T1
  assert.equal(running.attempts.length, 2)
  assert.equal(running.attempts[1].planSourceAttempt, 1)
  assert.equal(running.attempts[1].correctionOf, 1)
  assert.equal(running.attempts[1].correctionReason, failed.attempts[0].reason)
  f.rejects(/independent reviewer/, 'validate', 'T1', '--ok', '--evidence', 'self check', '--cwd', f.project)
  f.ok('review', 'T1', '--agent', 'reviewer-2')
  f.ok('validate', 'T1', '--ok', '--evidence', 'reviewed correction', '--cwd', f.project)
  f.ok('done', 'T1')
})

test('skip encerra tentativa ativa sem inventar recibo de validação', t => {
  for (const phase of ['running', 'reviewing', 'blocked']) {
    const f = fixture(t)
    f.ok('start', 'T1', '--agent', 'executor-1')
    if (phase === 'reviewing') f.ok('review', 'T1', '--agent', 'reviewer-1')
    if (phase === 'blocked') f.ok('block', 'T1', '--reason', 'Pause before cancellation')
    if (phase === 'blocked') {
      f.rejects(/Use unblock before/, 'skip', 'T1', '--reason', 'Approved cancellation')
      f.ok('unblock', 'T1')
    }
    const before = f.state().tasks.T1
    f.ok('skip', 'T1', '--reason', 'Approved cancellation')
    const task = f.state().tasks.T1
    const attempt = task.attempts.at(-1)
    assert.equal(task.state, 'skipped')
    assert.equal(task.skipReason, 'Approved cancellation')
    assert.equal(task.validations.length, before.validations.length)
    assert.equal(attempt.result, 'skipped')
    assert.equal(attempt.reason, 'Approved cancellation')
    assert.ok(attempt.endedAt)
    assert.ok(attempt.endedAt >= attempt.startedAt)
    const unchanged = JSON.stringify(task)
    f.rejects(/already terminal/, 'skip', 'T1', '--reason', 'Second decision')
    assert.equal(JSON.stringify(f.state().tasks.T1), unchanged)
  }
})

test('skip exige motivo explícito antes de alterar estado ou histórico', t => {
  const f = fixture(t)
  const before = f.state()
  f.rejects(/requires --reason/, 'skip', 'T1')
  assert.deepEqual(f.state(), before)
})

test('retry recusa mudança global aprovada antes de mutar a tarefa falha', t => {
  const f = fixture(t, false, { requireReview: false })
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  f.ok('start', 'T1', '--agent', 'executor-1')
  f.ok('review', 'T1', '--agent', 'reviewer-1')
  f.ok('fail', 'T1', '--reason', 'The reviewed implementation needs correction')
  plan.requireReview = true
  writeFileSync(f.planPath, JSON.stringify(plan))
  const before = f.state()
  f.rejects(/global plan decisions differ.*requireReview.*sync-plan/, 'retry', 'T1')
  assert.deepEqual(f.state(), before)
})

test('retry requires new planning when the validation contract changes after failure', t => {
  const f = fixture(t)
  f.ok('start', 'T1', '--agent', 'executor-1')
  f.ok('review', 'T1', '--agent', 'reviewer-1')
  f.ok('fail', 'T1', '--reason', 'The bounded implementation still fails review')
  const approved = JSON.parse(readFileSync(f.planPath, 'utf8'))
  approved.tasks[0].validation[0].expect = 'updated delivery behavior passes'
  writeFileSync(f.planPath, JSON.stringify(approved))
  f.ok('refresh-contract', 'T1', '--plan', f.planPath)
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user')
  f.ok('retry', 'T1')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective, 'ready_for_discussion')
  assert.equal(f.state().tasks.T1.retryPlan, undefined)
  f.rejects(/completed current planning/, 'start', 'T1', '--agent', 'executor-2')
})

test('retry binding rejects a contract revision change with the same checks', t => {
  const f = fixture(t)
  f.ok('start', 'T1', '--agent', 'executor-1')
  f.ok('review', 'T1', '--agent', 'reviewer-1')
  f.ok('fail', 'T1', '--reason', 'The bounded implementation still fails review')
  f.ok('retry', 'T1')
  const state = f.state()
  state.tasks.T1.contractRevision = (state.tasks.T1.contractRevision ?? 0) + 1
  f.save(state)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective, 'ready_for_discussion')
  f.rejects(/completed current planning/, 'start', 'T1', '--agent', 'executor-2')
})

test('successive retries preserve plan origin and correct the immediate failed attempt', t => {
  const f = fixture(t)
  const planned = structuredClone(f.state().tasks.T1.taskPlan)
  const history = structuredClone(f.state().tasks.T1.planningHistory)
  f.ok('start', 'T1', '--agent', 'executor-1')
  f.ok('review', 'T1', '--agent', 'reviewer-1')
  f.ok('fail', 'T1', '--reason', 'First reviewed defect')
  f.ok('retry', 'T1')
  f.ok('start', 'T1', '--agent', 'executor-2')
  f.ok('review', 'T1', '--agent', 'reviewer-2')
  f.ok('fail', 'T1', '--reason', 'Second reviewed defect')
  f.ok('retry', 'T1')
  const retry = f.state().tasks.T1.retryPlan
  assert.equal(retry.planSourceAttempt, 1)
  assert.equal(retry.failedAttempt, 2)
  f.ok('start', 'T1', '--agent', 'executor-3')
  const task = f.state().tasks.T1
  assert.equal(task.attempts[2].planSourceAttempt, 1)
  assert.equal(task.attempts[2].correctionOf, 2)
  assert.equal(task.attempts[2].correctionReason, 'Second reviewed defect')
  assert.deepEqual(task.taskPlan, planned)
  assert.deepEqual(task.planningHistory, history)
})

test('plan defects and missing reviewer reasons force a new planning round', t => {
  for (const failure of [
    ['--reason', 'The approved execution steps omit a required branch', '--plan-defect'],
    [],
  ]) {
    const f = fixture(t)
    f.ok('start', 'T1', '--agent', 'executor')
    f.ok('review', 'T1', '--agent', 'reviewer')
    f.ok('fail', 'T1', ...failure)
    f.ok('retry', 'T1')
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective, 'ready_for_discussion')
    f.rejects(/completed current planning/, 'start', 'T1', '--agent', 'executor-2')
  }
})

test('material discovery, task scope and dependency changes invalidate a retry binding', t => {
  for (const [dependent, mutate] of [
    [false, state => state.tasks.T1.discovery.decisions.push({ question: 'New scope?', answer: 'Yes.' })],
    [false, state => { state.tasks.T1.title = 'Materially changed delivery' }],
    [true, state => { state.tasks.T2.skipReason = 'Changed dependency outcome' }],
  ]) {
    const f = fixture(t, dependent)
    f.ok('start', 'T1', '--agent', 'executor')
    f.ok('review', 'T1', '--agent', 'reviewer')
    f.ok('fail', 'T1', '--reason', 'Correct the bounded implementation defect')
    f.ok('retry', 'T1')
    const state = f.state()
    mutate(state)
    f.save(state)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.T1.effective, 'ready_for_discussion')
    f.rejects(/completed current planning/, 'start', 'T1', '--agent', 'executor-2')
  }
})

for (const lang of ['en', 'pt-BR']) for (const confirmation of [false, true])
test(`rodada aberta recupera os mesmos identificadores sem alterar historico em ${lang}, aceite ${confirmation}`, t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Entrega aprovada' }], { lang })
  if (confirmation) {
    f.ok('begin-phase-discussion', 'F1')
    f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
    f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
    f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
    f.plan.tasks[0].title = 'Entrega com contrato atualizado'
    writeFileSync(f.planPath, JSON.stringify(f.plan))
    f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  }
  f.ok('begin-phase-discussion', 'F1')
  const before = f.state(), events = f.events(), round = before.phaseWorkflows.F1.discussionAttempts.at(-1)
  const recovered = f.ok('begin-phase-discussion', 'F1', '--agent', 'T1=outro-agente').stdout
  assert.match(recovered, new RegExp(round.roundId))
  assert.match(recovered, new RegExp(round.nonce))
  for (const item of round.confirmsContract ?? []) assert.ok(recovered.includes(item.digest))
  assert.equal(Boolean(round.requiresContractConfirmation), confirmation)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  const path = f.discovery('F1'), discovery = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...discovery, nonce: 'nonce-de-outra-rodada' }))
  f.rejects(/roundId and nonce|roundId e nonce/, 'finish-phase-discussion', 'F1', '--context', path)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  writeFileSync(path, JSON.stringify(discovery))
  f.ok('finish-phase-discussion', 'F1', '--context', path)
})

function phaseFixture(t, tasks, { planningMode = 'phase', maxAgents, lang = 'en' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'prumo-phase-negative-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), project = join(home, 'project'), plans = join(root, 'plans')
  mkdirSync(root); mkdirSync(project); mkdirSync(plans)
  writeFileSync(join(project, 'check.cjs'), "require('node:assert/strict').equal(1, 1)\n")
  const planPath = join(root, 'plan.json')
  const plan = { name: 'Phase negative cases', planningMode, ...(maxAgents === undefined ? {} : { maxAgents }),
    phases: [{ id: 'F1', title: 'First' }, { id: 'F2', title: 'Second' }],
    tasks: tasks.map(task => ({ validation, ...task })) }
  writeFileSync(planPath, JSON.stringify(plan))
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: lang }
  const cli = (...args) => spawnSync(process.execPath, [engine, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true })
  const ok = (...args) => {
    if (args[0] === 'start' && !JSON.parse(readFileSync(join(root, '.specs/graph/phase-negative/state.json'), 'utf8')).tasks[args[1]]?.executionAuthorization) {
      const authorization = cli('authorize', '--scope', `tasks:${args[1]}`, '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr)
    if (args[0] === 'init') {
      const authorization = cli('authorize', '--scope', 'run', '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    return result
  }
  const rejects = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern); return result }
  const statePath = join(root, '.specs/graph/phase-negative/state.json')
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const save = value => writeFileSync(statePath, JSON.stringify(value))
  const events = () => readFileSync(join(root, '.specs/graph/phase-negative/events.ndjson'), 'utf8')
  const discovery = phaseId => {
    const round = state().phaseWorkflows[phaseId].discussionAttempts.at(-1)
    const value = { research: [{ source: 'fixture', findings: 'Current phase contracts inspected.' }],
      questions: [{ question: 'Keep the approved phase behavior?', answer: 'Yes.', channel: 'chat-fallback', round: 1, roundId: round.roundId,
        ...(round.confirmsContract ? { confirmsContract: round.confirmsContract } : {}) }],
      coverage: { problem: 'A phase needs planning.', affected: 'Graph users.', outcome: 'Stable phase plans.', currentBehavior: 'Inspected.',
        desiredBehavior: 'Approved.', rules: 'Keep task bindings.', exceptions: 'None.', scope: phaseId, acceptance: 'Current receipts only.' },
      decisions: [], deferred: [], executionBoundary: { deferredToExecutor: round.targets, prematureTaskWork: [] },
      closure: 'No gray area remains.', roundId: round.roundId, nonce: round.nonce }
    const path = join(root, `discovery-${phaseId}.json`); writeFileSync(path, JSON.stringify(value)); return path
  }
  const writeArtifacts = phaseId => {
    const current = state(), round = current.phaseWorkflows[phaseId].planningAttempts.at(-1)
    const binding = { phaseId, discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    for (const id of round.targets) writeFileSync(join(plans, `task-plan-${id}.json`), JSON.stringify({
      research: [{ source: 'fixture', findings: `${id} inspected.` }], decisions: [], steps: [`Deliver ${id}.`],
      verification: [{ criterion: 'delivery behavior passes', check: 1 }], openQuestions: [], phaseBinding: binding,
      unresolvedInputs: round.requiredInputs[id],
    }))
  }
  const initialized = initializeLegacyPlanFixture(cli, planPath, root, 'phase-negative')
  assert.equal(initialized.status, 0, initialized.stdout + initialized.stderr)
  ok('authorize', '--scope', 'run', '--confirmed-by-user')
  return { root, project, plans, plan, planPath, ok, rejects, state, save, events, discovery, writeArtifacts }
}

function individualConfirmationFixture(t, mixed = false) {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega individual' },
    ...(mixed ? [{ id: 'B', phase: 'F1', title: 'Entrega coletiva' }] : [])])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('skip-phase-planning', 'F1', '--reason', 'Planejamento dispensado pelo usuário', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('pause-replanning', 'A', '--reason', 'Reconhecer entrega externa no contrato')
  f.plan.description = 'Base externa reconhecida no contrato vigente'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  return f
}

function individualAcceptance(f) {
  const round = f.state().tasks.A.discussionAttempts.at(-1)
  const path = f.discovery('F1'), discovery = JSON.parse(readFileSync(path, 'utf8'))
  discovery.roundId = round.roundId; discovery.nonce = round.nonce
  discovery.questions[0].roundId = round.roundId
  discovery.questions[0].confirmsContract = [{ task: 'A', digest: validationRuntime.phasePlanningContext(f.state(), f.state().tasks.A) }]
  discovery.executionBoundary.deferredToExecutor = ['A']
  writeFileSync(path, JSON.stringify(discovery))
  return path
}

test('aceite individual reconcilia somente sua pendência de fase sem retomar execução', t => {
  for (const mixed of [false, true]) {
    const f = individualConfirmationFixture(t, mixed)
    assert.ok(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks.includes('A'))
    if (!mixed) {
      const ready = f.ok('ready').stdout
      assert.match(ready, /begin-discussion A/)
      assert.doesNotMatch(ready, /begin-phase-discussion F1/)
      f.rejects(/no nonterminal tasks to discuss/, 'begin-phase-discussion', 'F1')
    }
    f.ok('begin-discussion', 'A')
    const round = f.state().tasks.A.discussionAttempts.at(-1)
    assert.equal(round.requiresContractConfirmation, true)
    const path = individualAcceptance(f)
    f.ok('finish-discussion', 'A', '--context', path)
    assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired?.tasks ?? [], mixed ? ['B'] : [])
    assert.equal(f.state().tasks.A.state, 'blocked')
    assert.equal(f.state().tasks.A.attempts.length, 1)
    if (!mixed) assert.doesNotMatch(f.ok('ready').stdout, /begin-phase-discussion F1|contract confirmation required/)
    const before = f.state(), events = f.events()
    f.ok('finish-discussion', 'A', '--context', path)
    assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
    f.ok('plan-task', 'A', '--agent', 'planner')
  }
})

test('discussão individual recusa aceite ausente, de outra tarefa, digest ou rodada', t => {
  const f = individualConfirmationFixture(t)
  f.rejects(/pending contract confirmation/, 'skip-discussion', 'A', '--reason', 'Sem aceite', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
  const path = individualAcceptance(f), valid = JSON.parse(readFileSync(path, 'utf8'))
  for (const mutate of [
    value => { delete value.questions[0].confirmsContract },
    value => { value.questions[0].confirmsContract[0].task = 'B' },
    value => { value.questions[0].confirmsContract[0].digest = '0'.repeat(64) },
    value => { value.questions[0].roundId = 'rodada-antiga' },
    value => { value.nonce = 'outra-rodada' },
  ]) {
    const value = structuredClone(valid); mutate(value); writeFileSync(path, JSON.stringify(value))
    const before = f.state(), events = f.events()
    f.rejects(/confirmsContract|fresh answered question|roundId and nonce/, 'finish-discussion', 'A', '--context', path)
    assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  }
  writeFileSync(path, JSON.stringify(valid))
  f.ok('finish-discussion', 'A', '--context', path)
})

for (const planned of [false, true]) test(`recuperação individual exige a descoberta aceita e vigente sem duplicar efeitos, planejamento ${planned}`, t => {
  const f = individualConfirmationFixture(t)
  const pending = structuredClone(f.state().phaseWorkflows.F1.contractConfirmationRequired)
  f.ok('begin-discussion', 'A')
  const path = individualAcceptance(f)
  f.ok('finish-discussion', 'A', '--context', path)
  if (planned) {
    f.ok('plan-task', 'A', '--agent', 'planner')
    const plan = join(f.plans, 'individual.json')
    writeFileSync(plan, JSON.stringify({ research: [{ source: 'fixture', findings: 'Contrato vigente inspecionado' }],
      decisions: [], steps: ['Conferir a entrega aprovada'], verification: [{ criterion: validation[0].expect, check: 1 }], openQuestions: [] }))
    f.ok('finish-planning', 'A', '--plan', plan)
  }
  // Simula apenas a omissão da versão antiga em um workspace descartável.
  const legacy = f.state()
  legacy.phaseWorkflows.F1.contractConfirmationRequired = pending
  delete legacy.phaseWorkflows.F1.contractConfirmationHistory
  delete legacy.tasks.A.discussionAttempts.at(-1).requiresContractConfirmation
  delete legacy.tasks.A.discussionAttempts.at(-1).confirmsContract
  f.save(legacy)
  const valid = JSON.parse(readFileSync(path, 'utf8'))
  for (const mutate of [
    value => { delete value.questions[0].confirmsContract },
    value => { value.questions[0].confirmsContract[0].digest = '0'.repeat(64) },
    value => { value.roundId = 'outra-rodada' },
    value => { value.questions[0].answer = 'Outra resposta não registrada' },
  ]) {
    const value = structuredClone(valid); mutate(value); writeFileSync(path, JSON.stringify(value))
    const before = f.state(), events = f.events()
    f.rejects(/confirmsContract|roundId and nonce|recorded discussion/, 'finish-discussion', 'A', '--context', path)
    assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  }
  writeFileSync(path, JSON.stringify(valid))
  f.ok('finish-discussion', 'A', '--context', path)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
  assert.deepEqual(f.state().tasks, legacy.tasks)
  assert.match(f.events(), /phase_contract_confirmed/)
  const before = f.state(), events = f.events()
  f.ok('finish-discussion', 'A', '--context', path)
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
})

test('aceite coletivo não confirma a tarefa individual pendente', t => {
  const f = individualConfirmationFixture(t, true)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks, ['A'])
  f.ok('begin-discussion', 'A')
  f.ok('finish-discussion', 'A', '--context', individualAcceptance(f))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
})

test('nova sincronização preserva o aceite individual pendente quando só outra tarefa muda', t => {
  const f = individualConfirmationFixture(t, true)
  f.plan.tasks.find(task => task.id === 'B').title = 'Entrega coletiva revisada'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose', '--confirm-invalidation')
  assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks.sort(), ['A', 'B'])
  f.ok('begin-discussion', 'A')
  f.ok('finish-discussion', 'A', '--context', individualAcceptance(f))
  assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks, ['B'])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
  for (const task of f.plan.tasks) task.title += ' com novo contrato'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks.sort(), ['A', 'B'])
})

test('proposta preserva confirmações históricas e específicas de fases sem executar tarefas', t => {
  const f = phaseFixture(t, ['A', 'B', 'C', 'D'].map((id, index) => ({ id,
    phase: index < 2 ? 'F1' : 'F2', title: `Entrega ${id}` })))
  const historical = f.state()
  historical.tasks.A.individualPlanning = true
  historical.tasks.C.individualPlanning = true
  historical.phaseWorkflows.F1.contractConfirmationRequired = { at: new Date().toISOString(), source: f.planPath }
  historical.phaseWorkflows.F2.contractConfirmationRequired = { at: new Date().toISOString(), source: f.planPath, tasks: ['C', 'D'] }
  f.save(historical)
  for (const task of f.plan.tasks) task.title += ' revisada'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose', '--confirm-invalidation')
  assert.deepEqual(f.state().phaseWorkflows.F1.contractConfirmationRequired.tasks.sort(), ['A', 'B'])
  assert.deepEqual(f.state().phaseWorkflows.F2.contractConfirmationRequired.tasks.sort(), ['C', 'D'])
  for (const task of Object.values(f.state().tasks)) {
    assert.equal(task.state, historical.tasks[task.id].state)
    assert.deepEqual(task.attempts, historical.tasks[task.id].attempts)
  }
})

test('discussão coletiva pode encerrar após o último aceite pendente chegar pela discussão individual', t => {
  const f = individualConfirmationFixture(t, true)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('begin-phase-discussion', 'F1')
  const collectivePath = f.discovery('F1')
  const collective = readFileSync(collectivePath, 'utf8')
  f.ok('begin-discussion', 'A')
  f.ok('finish-discussion', 'A', '--context', individualAcceptance(f))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
  writeFileSync(collectivePath, collective)
  f.ok('finish-phase-discussion', 'F1', '--context', collectivePath)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
  assert.equal(f.state().tasks.A.state, 'blocked')
})

test('aceite individual preserva modo manual e pausa até planejamento e retomada explícitos', t => {
  const f = individualConfirmationFixture(t)
  f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
  const authorization = f.state().tasks.A.executionAuthorization
  f.ok('begin-discussion', 'A')
  const path = individualAcceptance(f)
  f.ok('pause-run', '--reason', 'Aguardar decisão humana')
  const paused = f.state(), events = f.events()
  f.rejects(/Run is paused/, 'finish-discussion', 'A', '--context', path)
  assert.deepEqual(f.state(), paused); assert.equal(f.events(), events)
  f.ok('resume-run')
  f.ok('finish-discussion', 'A', '--context', path)
  assert.deepEqual(f.state().tasks.A.executionAuthorization, authorization)
  f.rejects(/confirmed-by-user/, 'unblock', 'A')
  f.ok('plan-task', 'A', '--agent', 'planner')
  const plan = join(f.plans, 'individual.json')
  writeFileSync(plan, JSON.stringify({ research: [{ source: 'fixture', findings: 'Contrato vigente inspecionado' }],
    decisions: [], steps: ['Conferir a entrega aprovada'], verification: [{ criterion: validation[0].expect, check: 1 }], openQuestions: [] }))
  f.ok('finish-planning', 'A', '--plan', plan)
  assert.equal(f.state().tasks.A.state, 'blocked')
  f.ok('unblock', 'A', '--confirmed-by-user')
  assert.equal(f.state().tasks.A.state, 'running')
  assert.equal(f.state().tasks.A.executionAuthorization.mode, 'manual')
  assert.equal(f.state().tasks.A.attempts.length, 1)
})

test('novo contrato ou invalidação posterior exige novo aceite individual', t => {
  const f = individualConfirmationFixture(t)
  f.ok('begin-discussion', 'A')
  const path = individualAcceptance(f)
  f.ok('finish-discussion', 'A', '--context', path)
  f.plan.tasks[0].title = 'Contrato posterior com nova entrega'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  const before = f.state(), events = f.events()
  f.rejects(/no open discussion round|stale/, 'finish-discussion', 'A', '--context', path)
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.ok('begin-discussion', 'A')
  f.rejects(/roundId and nonce/, 'finish-discussion', 'A', '--context', path)
  f.ok('finish-discussion', 'A', '--context', individualAcceptance(f))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
})

test('repetição do aceite não reativa tarefas terminais nem cobre invalidação posterior', t => {
  const f = individualConfirmationFixture(t)
  const pending = structuredClone(f.state().phaseWorkflows.F1.contractConfirmationRequired)
  f.ok('begin-discussion', 'A')
  const path = individualAcceptance(f)
  f.ok('finish-discussion', 'A', '--context', path)
  const accepted = f.state()
  for (const taskState of ['done', 'skipped']) {
    const terminal = structuredClone(accepted); terminal.tasks.A.state = taskState; f.save(terminal)
    const events = f.events()
    f.rejects(/no open discussion round/, 'finish-discussion', 'A', '--context', path)
    assert.deepEqual(f.state(), terminal); assert.equal(f.events(), events)
  }
  accepted.phaseWorkflows.F1.contractConfirmationRequired = { ...pending,
    at: new Date(Date.parse(accepted.tasks.A.discussionAttempts.at(-1).endedAt) + 1000).toISOString() }
  f.save(accepted)
  const events = f.events()
  f.rejects(/discussion is stale/, 'finish-discussion', 'A', '--context', path)
  assert.deepEqual(f.state(), accepted); assert.equal(f.events(), events)
})

for (const lang of ['en', 'pt-BR']) test(`abertura e recusa da discussao mostram os IDs atuais em ${lang}`, t => {
  const f = phaseFixture(t, [
    { id: 'T1', phase: 'F1', title: 'Concluida' },
    { id: 'T2', phase: 'F1', title: 'Primeiro alvo' },
    { id: 'T3', phase: 'F1', title: 'Segundo alvo' },
    { id: 'T4', phase: 'F2', title: 'Outra fase' },
  ])
  f.ok('skip', 'T1', '--reason', 'Fora do escopo aprovado')
  const opened = f.ok('begin-phase-discussion', 'F1', '--lang', lang)
  assert.match(opened.stdout, lang === 'en' ? /discussion targets: T2, T3/ : /alvos da discussão: T2, T3/)
  const path = f.discovery('F1')
  const context = JSON.parse(readFileSync(path, 'utf8'))
  context.executionBoundary.deferredToExecutor = ['T12e', 'T12f']
  writeFileSync(path, JSON.stringify(context))
  const before = JSON.stringify(f.state())
  const diagnostic = lang === 'en' ? /expected targets: \[T2, T3\]; received targets: \[T12e, T12f\]/
    : /alvos esperados: \[T2, T3\]; alvos recebidos: \[T12e, T12f\]/
  f.rejects(diagnostic, 'finish-phase-discussion', 'F1', '--context', path, '--lang', lang)
  assert.equal(JSON.stringify(f.state()), before, 'uma descoberta com IDs antigos nao fecha a rodada nem altera tarefas')
  context.executionBoundary.deferredToExecutor = ['T3', 'T2']
  writeFileSync(path, JSON.stringify(context))
  f.ok('finish-phase-discussion', 'F1', '--context', path, '--lang', lang)
})

test('discussão registra dúvidas pendentes e reaproveita respostas anteriores sem forjar vínculo da rodada', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('note', 'A', '--text', 'Dúvida pendente: qual exceção permanece no escopo?')
  assert.equal(f.state().phaseWorkflows.F1.discussionAttempts.length, 0)
  f.ok('begin-phase-discussion', 'F1')
  const path = f.discovery('F1')
  const discovery = JSON.parse(readFileSync(path, 'utf8'))
  const fresh = structuredClone(discovery.questions)
  discovery.decisions.push({ question: 'Qual regra foi aprovada antes da rodada?', answer: 'Preservar o comportamento existente.' })
  discovery.questions = [{ question: 'Qual regra foi aprovada antes da rodada?', answer: 'Preservar o comportamento existente.',
    channel: 'chat-fallback', round: 1 }]
  writeFileSync(path, JSON.stringify(discovery))
  const before = f.state(), events = f.events()
  f.rejects(/fresh answered question/, 'finish-phase-discussion', 'F1', '--context', path)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  discovery.questions = fresh
  writeFileSync(path, JSON.stringify(discovery))
  f.ok('finish-phase-discussion', 'F1', '--context', path)
  const recorded = f.state().phaseWorkflows.F1.discovery
  assert.deepEqual(recorded.decisions, discovery.decisions)
  assert.deepEqual(recorded.questions, fresh)
  assert.equal(recorded.roundId, before.phaseWorkflows.F1.discussionAttempts.at(-1).roundId)
})

function printedPhasePlanFragments(output) {
  return [...output.matchAll(/task-plan-([A-Za-z0-9._-]+)\.json:\r?\n```json\r?\n([\s\S]*?)\r?\n```/g)]
    .map(([, id, json]) => [id, JSON.parse(json)])
}

test('lote persistido sem caminho de origem preserva o plano ao concluir a fila', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Primeira entrega' }, { id: 'B', phase: 'F1', title: 'Segunda entrega' }], { maxAgents: 2 })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const discussed = f.state()
  discussed.plan.maxAgents = 1
  f.save(discussed)
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const state = f.state(), round = state.phaseWorkflows.F1.planningAttempts.at(-1)
  assert.equal(round.stagedPlans.length, 1)
  const first = round.stagedPlans[0].task, plan = structuredClone(round.stagedPlans[0].plan)
  delete round.stagedPlans[0].sourcePath
  f.save(state)
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const current = f.state()
  assert.equal(current.phaseWorkflows.F1.state, 'planned')
  assert.deepEqual(current.tasks[first].taskPlan.steps, plan.steps)
  assert.equal(current.tasks[first].taskPlan.sourcePath, undefined)
  assert.ok(current.tasks[first].taskPlan.digest)
  assert.equal(current.tasks[first].planningHistory.length, 1)
})

test('discussões de tarefa e fase recusam decisões ausentes e perguntas sem vínculo sem gravar resultado', t => {
  const task = fixture(t)
  task.ok('begin-discussion', 'T1')
  const taskState = task.state(), taskRound = taskState.tasks.T1.discussionAttempts.at(-1)
  const taskDiscovery = structuredClone(taskState.tasks.T1.discovery)
  taskDiscovery.roundId = taskRound.roundId
  taskDiscovery.nonce = taskRound.nonce
  taskDiscovery.questions = taskDiscovery.questions.map(question => ({ ...question, roundId: taskRound.roundId }))
  const phase = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  phase.ok('begin-phase-discussion', 'F1')
  const phaseDiscovery = JSON.parse(readFileSync(phase.discovery('F1'), 'utf8'))
  for (const [f, id, command, valid] of [
    [task, 'T1', 'finish-discussion', taskDiscovery],
    [phase, 'F1', 'finish-phase-discussion', phaseDiscovery],
  ]) {
    const statePath = join(dirname(f.planPath), '.specs', 'graph', id === 'T1' ? 'retry' : 'phase-negative', 'state.json')
    const eventsPath = join(dirname(statePath), 'events.ndjson')
    const before = [readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')]
    for (const missing of ['decisions', 'roundId']) {
      const invalid = structuredClone(valid)
      if (missing === 'decisions') delete invalid.decisions
      else invalid.questions.forEach(question => delete question.roundId)
      const path = join(dirname(f.planPath), `invalid-discovery-${id}-${missing}.json`)
      writeFileSync(path, JSON.stringify(invalid))
      f.rejects(missing === 'decisions' ? /decisions/ : /fresh answered question/, command, id, '--context', path)
      assert.deepEqual([readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')], before)
    }
  }
})

test('discussão de fase aberta pode concluir enquanto a migração estrutural aguarda essa rodada', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  const context = f.discovery('F1')
  const state = f.state()
  delete state.phaseWorkflows.F2
  f.save(state)
  const original = structuredClone(state.phaseWorkflows.F1.discussionAttempts.at(-1))
  const result = f.ok('finish-phase-discussion', 'F1', '--context', context)
  assert.match(result.stdout + result.stderr, /Migration deferred/)
  const current = f.state()
  assert.equal(current.phaseWorkflows.F1.discussionAttempts.at(-1).roundId, original.roundId)
  assert.equal(current.phaseWorkflows.F1.discussionAttempts.at(-1).result, 'discussed')
  assert.equal(current.phaseWorkflows.F2, undefined)
})

test('planejamento de fase aberto pode concluir enquanto outra fase exige migração', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  const state = f.state()
  delete state.phaseWorkflows.F2
  f.save(state)
  const original = structuredClone(state.phaseWorkflows.F1.planningAttempts.at(-1))
  const result = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(result.stdout + result.stderr, /Migration deferred/)
  const current = f.state()
  assert.equal(current.phaseWorkflows.F1.planningAttempts.at(-1).n, original.n)
  assert.equal(current.phaseWorkflows.F1.planningAttempts.at(-1).result, 'planned')
  assert.equal(current.phaseWorkflows.F2, undefined)
  assert.equal(current.tasks.A.taskPlan.phaseId, 'F1')
})

test('discussão de tarefa aberta preserva seu vínculo quando a migração foi adiada', t => {
  const f = fixture(t)
  f.ok('begin-discussion', 'T1')
  const state = f.state(), round = state.tasks.T1.discussionAttempts.at(-1)
  const discovery = structuredClone(state.tasks.T1.discovery)
  discovery.roundId = round.roundId
  discovery.nonce = round.nonce
  discovery.questions = discovery.questions.map(question => ({ ...question, roundId: round.roundId }))
  const path = join(dirname(f.planPath), 'continued-discovery.json')
  writeFileSync(path, JSON.stringify(discovery))
  delete state.plan.planningMode
  f.save(state)
  const result = f.ok('finish-discussion', 'T1', '--context', path)
  assert.match(result.stdout + result.stderr, /Migration deferred/)
  const current = f.state()
  assert.equal(current.tasks.T1.discussionAttempts.at(-1).roundId, round.roundId)
  assert.equal(current.tasks.T1.discussionAttempts.at(-1).result, 'discussed')
  assert.equal(current.plan.planningMode, undefined)
})

test('planejamento de tarefa aberto pode concluir durante migração adiada sem perder histórico', t => {
  const f = fixture(t)
  f.ok('plan-task', 'T1', '--agent', 'planner')
  const state = f.state(), task = state.tasks.T1
  const originalRound = structuredClone(task.planningAttempts.at(-1))
  const history = structuredClone(task.planningHistory)
  const attempts = structuredClone(task.attempts)
  delete state.plan.planningMode
  f.save(state)
  const root = dirname(f.planPath), statePath = join(root, '.specs', 'graph', 'retry', 'state.json')
  const eventsPath = join(dirname(statePath), 'events.ndjson')
  const before = [readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')]
  f.rejects(/migration is blocked by unsafe in-flight planning/, 'plan-task', 'T1', '--agent', 'another-planner')
  const invalidPath = join(root, 'invalid-task-plan.json')
  const invalid = JSON.parse(readFileSync(join(root, 'task-plan.json'), 'utf8'))
  invalid.steps = []
  writeFileSync(invalidPath, JSON.stringify(invalid))
  f.rejects(/steps/, 'finish-planning', 'T1', '--plan', invalidPath)
  assert.deepEqual([readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')], before)
  const result = f.ok('finish-planning', 'T1', '--plan', join(root, 'task-plan.json'))
  assert.match(result.stdout + result.stderr, /Migration deferred/)
  const current = f.state(), completed = current.tasks.T1.planningAttempts.at(-1)
  assert.equal(current.plan.planningMode, undefined)
  assert.equal(current.tasks.T1.state, 'pending')
  assert.equal(completed.n, originalRound.n)
  assert.equal(completed.context, originalRound.context)
  assert.equal(completed.discoveryDigest, originalRound.discoveryDigest)
  assert.equal(completed.result, 'planned')
  assert.ok(completed.endedAt)
  assert.deepEqual(current.tasks.T1.attempts, attempts)
  assert.deepEqual(current.tasks.T1.planningHistory.slice(0, history.length), history)
  assert.equal(current.tasks.T1.planningHistory.length, history.length + 1)
})

test('replanejamento de execução histórica usa a mesma tentativa ao importar descoberta explícita', t => {
  const f = fixture(t)
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('pause-replanning', 'T1', '--reason', 'É necessário revisar a implementação')
  const state = f.state(), task = state.tasks.T1
  task.discussionRequired = false
  const context = join(dirname(f.planPath), 'legacy-replanning-discovery.json')
  writeFileSync(context, JSON.stringify(task.discovery))
  f.save(state)
  const original = structuredClone(task.attempts.at(-1))
  f.ok('plan-task', 'T1', '--agent', 'planner', '--context', context)
  const current = f.state().tasks.T1
  assert.equal(current.state, 'planning')
  assert.equal(current.discovery.attempt, 1)
  assert.equal(current.planningReturn.stateBeforeBlock, 'running')
  assert.deepEqual(current.attempts, [original])
})

test('artefato de fase aceita ID com ponto e recusa identificador adulterado antes de consumir arquivos', t => {
  const f = phaseFixture(t, [{ id: 'A.1', phase: 'F1', title: 'Entrega' }])
  assert.equal(resolve(f.root), f.root)
  assert.equal(resolve(f.plans), f.plans)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  const baseline = f.state(), statePath = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  for (const id of ['../outside', 'A/../outside', 'A\\..\\outside']) {
    const state = structuredClone(baseline)
    state.tasks['A.1'].id = id
    f.save(state)
    const before = readFileSync(statePath, 'utf8'), events = f.events()
    f.rejects(/planning is stale|invalid task id/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
    assert.equal(readFileSync(statePath, 'utf8'), before)
    assert.equal(f.events(), events)
  }
  f.save(baseline)
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(f.state().tasks['A.1'].taskPlan.phaseId, 'F1')
})

test('fase sem entregas não recebe autorização e planejamento não dispensa discussão anterior', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const path = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  const before = readFileSync(path, 'utf8'), events = f.events()
  f.rejects(/no tasks/, 'authorize', '--scope', 'phase:F2', '--confirmed-by-user')
  f.rejects(/needs a completed current phase discussion/, 'skip-phase-planning', 'F1', '--reason', 'Decisão explícita', '--confirmed-by-user')
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.equal(f.events(), events)
})

test('adoção de fase mantém dependência externa sem fase como impedimento pelo seu ID', t => {
  const f = phaseFixture(t, [
    { id: 'T1', phase: 'F1', title: 'Entrega da fase', deps: ['T2'] },
    { id: 'T2', title: 'Dependência externa' },
  ], { planningMode: 'task' })
  const path = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  const before = readFileSync(path, 'utf8'), events = f.events()
  f.rejects(/waits for external dependencies: T2/, 'begin-phase-discussion', 'F1', '--adopt-legacy')
  f.rejects(/still waiting on: T2/, 'skip-discussion', 'T1', '--reason', 'Decisão explícita', '--confirmed-by-user')
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.equal(f.events(), events)
})

test('fase legada ainda não adotada exige escolha explícita antes de abrir discussão', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const state = f.state()
  state.legacyPhaseAdoption = true
  f.save(state)
  const path = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  const before = readFileSync(path, 'utf8'), events = f.events()
  f.rejects(/is not adopted yet/, 'begin-phase-discussion', 'F1')
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.equal(f.events(), events)
  f.ok('begin-phase-discussion', 'F1', '--adopt-legacy')
  assert.equal(f.state().phaseWorkflows.F1.adoptedLegacy, true)
})

test('execução no modo de tarefa exige adoção explícita para mudar à discussão de fase', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { planningMode: 'task' })
  const state = f.state(), events = f.events()
  f.rejects(/legacy run uses task planning/, 'begin-phase-discussion', 'F1')
  assert.deepEqual(f.state(), state)
  assert.equal(f.events(), events)
})

test('dispensa explícita de tarefa em planejamento encerra a rodada e preserva o contrato anterior', t => {
  const f = fixture(t)
  const oldPlan = structuredClone(f.state().tasks.T1.taskPlan)
  f.ok('plan-task', 'T1', '--agent', 'planner')
  f.ok('skip', 'T1', '--reason', 'Entrega dispensada explicitamente')
  const task = f.state().tasks.T1
  assert.equal(task.state, 'skipped')
  assert.equal(task.planningAttempts.at(-1).result, 'skipped')
  assert.ok(task.planningAttempts.at(-1).endedAt)
  assert.deepEqual(task.taskPlan, oldPlan)
  assert.equal(task.attempts.length, 0)
})

test('estado importado sem lista de dependências não abre rodada nem grava reparo', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const state = f.state()
  delete state.tasks.A.deps
  f.save(state)
  const path = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  const before = readFileSync(path, 'utf8'), events = f.events()
  f.rejects(/TypeError/, 'begin-phase-discussion', 'F1')
  const current = f.state()
  assert.equal(current.tasks.A.deps, undefined)
  assert.equal(current.tasks.A.state, 'pending')
  assert.equal(current.phaseWorkflows.F1.discussionAttempts.length, 0)
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.equal(f.events(), events)
})

test('rodada de fase histórica com alvos incompletos exige nova discussão e conserva a rodada antiga', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  const baseline = f.state(), path = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  for (const missingTargets of [false, true]) {
    const state = structuredClone(baseline), round = state.phaseWorkflows.F1.planningAttempts.at(-1)
    delete round.contextTargets
    if (missingTargets) delete round.targets
    round.context = 'Contexto histórico incompleto'
    f.save(state)
    const before = readFileSync(path, 'utf8'), events = f.events()
    f.rejects(/stale open planning round/, 'plan-phase', 'F1', '--agent', 'planner')
    f.rejects(/planning is stale/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
    assert.equal(readFileSync(path, 'utf8'), before)
    assert.equal(f.events(), events)
    f.ok('begin-phase-discussion', 'F1')
    const current = f.state().phaseWorkflows.F1
    assert.equal(current.planningAttempts.at(-1).result, 'superseded')
    assert.equal(current.planningAttempts.at(-1).n, round.n)
    assert.deepEqual(current.discussionAttempts.at(-1).targets, ['A'])
    assert.equal(f.state().tasks.A.taskPlan, undefined)
  }
})

test('planejamento de fase histórico sem registro de entradas aceita somente artefato sem entradas pendentes', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  const state = f.state()
  delete state.phaseWorkflows.F1.planningAttempts.at(-1).requiredInputs
  f.save(state)
  const artifact = join(f.plans, 'task-plan-A.json'), valid = JSON.parse(readFileSync(artifact, 'utf8'))
  const invalid = structuredClone(valid)
  invalid.unresolvedInputs = [{ task: 'B', phase: 'F2', requiredEvidence: 'Evidência não capturada' }]
  writeFileSync(artifact, JSON.stringify(invalid))
  const statePath = join(f.root, '.specs', 'graph', 'phase-negative', 'state.json')
  const before = readFileSync(statePath, 'utf8'), events = f.events()
  f.rejects(/unresolvedInputs differ/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(f.events(), events)
  writeFileSync(artifact, JSON.stringify(valid))
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const current = f.state()
  assert.equal(current.phaseWorkflows.F1.planningAttempts.at(-1).requiredInputs, undefined)
  assert.deepEqual(current.tasks.A.taskPlan.unresolvedInputs, [])
  assert.equal(current.tasks.A.state, 'pending')
})

test('confirmação exigida sem lista de contratos não aceita declaração arbitrária na discussão', t => {
  const task = fixture(t)
  task.ok('begin-discussion', 'T1')
  const taskState = task.state(), taskRound = taskState.tasks.T1.discussionAttempts.at(-1)
  const taskDiscovery = structuredClone(taskState.tasks.T1.discovery)
  taskDiscovery.roundId = taskRound.roundId
  taskDiscovery.nonce = taskRound.nonce
  taskDiscovery.questions = taskDiscovery.questions.map(question => ({ ...question, roundId: taskRound.roundId,
    confirmsContract: [{ task: 'T1', digest: 'a'.repeat(64) }] }))
  taskRound.requiresContractConfirmation = true
  delete taskRound.confirmsContract
  task.save(taskState)
  const phase = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  phase.ok('begin-phase-discussion', 'F1')
  const phasePath = phase.discovery('F1'), phaseDiscovery = JSON.parse(readFileSync(phasePath, 'utf8'))
  phaseDiscovery.questions[0].confirmsContract = [{ task: 'A', digest: 'a'.repeat(64) }]
  const phaseState = phase.state(), phaseRound = phaseState.phaseWorkflows.F1.discussionAttempts.at(-1)
  phaseRound.requiresContractConfirmation = true
  delete phaseRound.confirmsContract
  phase.save(phaseState)
  for (const [f, id, command, discovery] of [
    [task, 'T1', 'finish-discussion', taskDiscovery],
    [phase, 'F1', 'finish-phase-discussion', phaseDiscovery],
  ]) {
    const statePath = join(dirname(f.planPath), '.specs', 'graph', id === 'T1' ? 'retry' : 'phase-negative', 'state.json')
    const eventsPath = join(dirname(statePath), 'events.ndjson')
    const before = [readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')]
    const path = join(dirname(f.planPath), `unbound-contract-${id}.json`)
    writeFileSync(path, JSON.stringify(discovery))
    f.rejects(/confirmsContract matching every current task and digest/, command, id, '--context', path)
    assert.deepEqual([readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')], before)
  }
})

test('nova discussão de execução pausada mantém a tentativa e recusa duplicação da rodada', t => {
  const f = fixture(t)
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('pause-replanning', 'T1', '--reason', 'Contrato precisa de nova discussão')
  const original = structuredClone(f.state().tasks.T1.attempts)
  f.ok('begin-discussion', 'T1')
  const state = f.state(), statePath = join(dirname(f.planPath), '.specs', 'graph', 'retry', 'state.json')
  const eventsPath = join(dirname(statePath), 'events.ndjson')
  const before = [readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')]
  f.rejects(/already has an open discussion round/, 'begin-discussion', 'T1')
  assert.deepEqual(f.state(), state)
  assert.deepEqual([readFileSync(statePath, 'utf8'), readFileSync(eventsPath, 'utf8')], before)
  assert.deepEqual(f.state().tasks.T1.attempts, original)
  assert.equal(f.state().tasks.T1.discussionAttempts.at(-1).attempt, 1)
})

test('ações de fase recusam alvo, agente e artefato ausentes sem mudar contratos ou históricos', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const before = f.state(), events = f.events()
  for (const args of [
    ['begin-phase-discussion', 'inexistente'],
    ['plan-phase', 'F1'],
    ['plan-phase', 'inexistente', '--agent', 'planejador'],
    ['finish-phase-discussion', 'F1'],
    ['finish-phase-planning', 'F1'],
    ['finish-phase-planning', 'F1', '--plan-dir', f.plans],
    ['finish-phase-discussion', 'F1', '--context', f.planPath],
    ['skip-phase-discussion', 'inexistente', '--reason', 'Fora do escopo', '--confirmed-by-user'],
    ['skip-phase-planning', 'inexistente', '--reason', 'Fora do escopo', '--confirmed-by-user'],
    ['skip-phase-discussion', 'F1', '--confirmed-by-user'],
  ]) {
    const result = f.rejects(/ERROR/, ...args)
    assert.equal(result.status, 1)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
})

test('gate de fase não pode ser dispensado enquanto sua discussão ou planejamento está ativo', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  let before = f.state(), events = f.events()
  const round = before.phaseWorkflows.F1.discussionAttempts.at(-1)
  const recovered = f.ok('begin-phase-discussion', 'F1').stdout
  assert.ok(recovered.includes(round.roundId))
  assert.ok(recovered.includes(round.nonce))
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  for (const args of [
    ['skip-phase-discussion', 'F1', '--reason', 'Dispensa', '--confirmed-by-user'],
    ['skip-phase-planning', 'F1', '--reason', 'Dispensa', '--confirmed-by-user'],
  ]) {
    f.rejects(/open discussion|active discussing/, ...args)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.rejects(/must name a directory/, 'plan-phase', 'F1', '--agent', 'planejador', '--plan-dir', ' ')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  before = f.state(); events = f.events()
  for (const command of ['skip-phase-discussion', 'skip-phase-planning']) {
    f.rejects(/active planning/, command, 'F1', '--reason', 'Dispensa', '--confirmed-by-user')
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
})

test('plano de fase valida prazos e decisões antes de substituir uma pergunta pendente', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const imported = f.state()
  imported.tasks.A.taskPlan = { openQuestions: [null, { question: 1 }, {
    question: 'Qual regra deve valer?', blocking: false, decideBy: 'user-now', questionRef: 'A:plan:regra',
  }] }
  f.save(imported)
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), original = JSON.parse(readFileSync(path, 'utf8'))
  const decision = { question: 'Qual regra deve valer?', answer: 'Preservar a regra aprovada', resolvesQuestion: 'A:plan:regra' }
  for (const [changes, pattern] of [
    [{ openQuestions: [{ question: 'Regra futura?', blocking: false, decideBy: { beforeTask: 'inexistente' } }] }, /unknown task/],
    [{ openQuestions: [{ question: 'Regra futura?', blocking: false, decideBy: { beforePhase: 'inexistente' } }] }, /unknown phase/],
    [{ decisions: [{ ...decision, resolvesQuestion: 'inexistente' }] }, /unknown open question/],
    [{ decisions: [decision, decision] }, /same open question more than once/],
  ]) {
    writeFileSync(path, JSON.stringify({ ...original, ...changes }))
    const before = f.state(), events = f.events()
    f.rejects(pattern, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
  const resolved = f.state()
  resolved.questionResolutions = [{ questionRef: decision.resolvesQuestion, answer: decision.answer }]
  f.save(resolved)
  writeFileSync(path, JSON.stringify({ ...original, decisions: [decision] }))
  f.rejects(/already resolved/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  resolved.questionResolutions = []
  f.save(resolved)
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.deepEqual(f.state().questionResolutions.map(item => [item.questionRef, item.byTask, item.byPhase, item.answer]),
    [['A:plan:regra', 'A', 'F1', decision.answer]])
  assert.deepEqual(f.state().tasks.A.taskPlan.openQuestions, [])
  assert.equal(f.state().phaseWorkflows.F1.planningAttempts.length, 1)
})

test('discussão de fase registra resposta pendente sem atribuí-la a uma tarefa executora', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const state = f.state()
  state.tasks.A.taskPlan = { openQuestions: [{ question: 'Qual regra deve valer?', blocking: false,
    decideBy: 'user-now', questionRef: 'A:plan:regra' }] }
  f.save(state)
  f.ok('begin-phase-discussion', 'F1')
  const path = f.discovery('F1'), context = JSON.parse(readFileSync(path, 'utf8'))
  context.decisions = [{ question: 'Qual regra deve valer?', answer: 'Preservar a regra aprovada', resolvesQuestion: 'A:plan:regra' }]
  writeFileSync(path, JSON.stringify(context))
  f.ok('finish-phase-discussion', 'F1', '--context', path)
  const resolution = f.state().questionResolutions[0]
  assert.equal(resolution.questionRef, 'A:plan:regra')
  assert.equal(resolution.byPhase, 'F1')
  assert.equal(resolution.byTask, undefined)
  assert.equal(f.state().tasks.A.state, 'pending')
  assert.equal(f.state().tasks.A.attempts.length, 0)
})

test('rodadas históricas sem contagem exibem somente artefatos vinculados à rodada concluída', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const state = f.state()
  delete state.phaseWorkflows.F1.planningAttempts.at(-1).artifactCount
  f.save(state)
  const before = f.state(), events = f.events()
  assert.match(f.ok('status').stdout, /planning round F1.*artifacts 1\/1/)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  state.tasks.A.taskPlan.phaseBinding.plannerRound = 0
  f.save(state)
  assert.match(f.ok('status').stdout, /planning round F1.*artifacts 0\/1/)
})

test('projeção distingue entrada dispensada de entrega concluída sem iniciar a consumidora', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Consumidora' }, { id: 'B', phase: 'F2', title: 'Produtora' }])
  const state = f.state()
  state.tasks.A.taskPlan = { phaseId: 'F1', unresolvedInputs: [{ task: 'B', phase: 'F2' }] }
  for (const [status, label] of [['pending', 'unresolved_later_phase_input'], ['skipped', 'waived_input'], ['done', 'validated_input']]) {
    state.tasks.B.state = status
    state.tasks.B.skipReason = status === 'skipped' ? 'Entrada dispensada explicitamente' : undefined
    f.save(state)
    const before = f.state(), events = f.events()
    const derived = JSON.parse(f.ok('graph').stdout).derived.A
    assert.equal(derived.inputStatus, label)
    assert.equal(f.state().tasks.A.state, 'pending')
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
})

test('estado terminal sem recibo não libera consumidora e não valida progresso de tentativa aberta', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Consumidora', deps: ['B'] }, { id: 'B', phase: 'F1', title: 'Produtora' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('skip', 'B', '--reason', 'Entrada dispensada explicitamente')
  const waived = f.state()
  const invalid = structuredClone(waived)
  invalid.tasks.B.state = 'done'
  delete invalid.tasks.B.skipReason
  f.save(invalid)
  let before = f.state(), events = f.events()
  f.rejects(/passing validation|current attempt|finished attempt|validated receipt/, 'start', 'A', '--agent', 'executor')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  f.save(waived)
  f.ok('start', 'A', '--agent', 'executor')
  const active = f.state()
  active.tasks.B.state = 'done'
  delete active.tasks.B.skipReason
  f.save(active)
  before = f.state(); events = f.events()
  f.rejects(/passing validation|current attempt|finished attempt|validated receipt/, 'progress', 'A', '--step', '1', '--agent', 'executor')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  assert.equal(f.state().tasks.A.attempts.length, 1)
})

test('force não ultrapassa capacidade de planejamento atual nem toma agente do planejador', async t => {
  await t.test('tarefa atual conserva o limite mesmo com force', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega atual' }, { id: 'B', phase: 'F2', title: 'Entrega legada' }])
    const legacy = f.state()
    legacy.tasks.B.planningRequired = false
    legacy.tasks.B.discussionRequired = false
    legacy.tasks.B.discoveryRequired = false
    f.save(legacy)
    f.ok('start', 'B', '--agent', 'ocupado')
    f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
    f.ok('skip-phase-planning', 'F1', '--reason', 'Execução direta', '--confirmed-by-user')
    const state = f.state()
    state.plan.maxAgents = 1
    f.save(state)
    const before = f.state(), events = f.events()
    f.rejects(/executors already running \(max 1\)/, 'start', 'A', '--agent', 'executor', '--force')
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  })
  await t.test('legado não ocupa a capacidade nem o agente de uma fase em planejamento', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega legada' }, { id: 'B', phase: 'F2', title: 'Entrega atual' }])
    const legacy = f.state()
    legacy.tasks.A.planningRequired = false
    legacy.tasks.A.discussionRequired = false
    legacy.tasks.A.discoveryRequired = false
    f.save(legacy)
    f.ok('skip-phase-discussion', 'F2', '--reason', 'Contrato aceito', '--confirmed-by-user')
    f.ok('plan-phase', 'F2', '--agent', 'planejador')
    const state = f.state()
    state.plan.maxAgents = 1
    f.save(state)
    let before = f.state(), events = f.events()
    f.rejects(/agents busy/, 'start', 'A', '--agent', 'executor', '--force')
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
    state.plan.maxAgents = 4
    f.save(state)
    before = f.state(); events = f.events()
    f.rejects(/already on B/, 'start', 'A', '--agent', 'planejador:B', '--force')
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  })
})

test('sync conserva planos entregues quando uma rodada importada continua aberta por engano', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const state = f.state(), plan = structuredClone(state.tasks.A.taskPlan)
  const phase = state.phaseWorkflows.F1
  const open = { ...structuredClone(phase.planningAttempts[0]), n: 2 }
  delete open.endedAt
  delete open.result
  phase.planningAttempts.push(open)
  phase.state = 'planning'
  f.save(state)
  f.plan.maxParallel = 3
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  assert.deepEqual(f.state().tasks.A.taskPlan, plan)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, undefined)
  assert.deepEqual(f.state().tasks.A.executionAuthorization, state.tasks.A.executionAuthorization)
  assert.equal(f.state().phaseWorkflows.F1.planningAttempts.length, 2)
  assert.equal(f.state().phaseWorkflows.F1.planningAttempts[0].result, 'planned')
  f.ok('start', 'A', '--agent', 'executor')
  assert.equal(f.state().tasks.A.attempts.length, 1)
  assert.deepEqual(f.state().tasks.A.taskPlan, plan)
})

test('despacho de fase respeita agente ocupado e capacidade sem tomar a execução legada', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega atual' }, { id: 'B', phase: 'F2', title: 'Entrega legada' }])
  const legacy = f.state()
  legacy.tasks.B.planningRequired = false
  legacy.tasks.B.discussionRequired = false
  legacy.tasks.B.discoveryRequired = false
  f.save(legacy)
  f.ok('start', 'B', '--agent', 'ocupado')
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  let before = f.state(), events = f.events()
  f.rejects(/already on B/, 'plan-phase', 'F1', '--agent', 'ocupado')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  before.plan.maxAgents = 1
  f.save(before)
  before = f.state(); events = f.events()
  f.rejects(/agents busy/, 'plan-phase', 'F1', '--agent', 'disponivel')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  assert.equal(f.state().tasks.B.agent, 'ocupado')
  assert.equal(f.state().tasks.B.attempts.length, 1)
})

test('fase sem trabalho e fase já planejada não criam rodadas sem necessidade', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.rejects(/has no tasks/, 'begin-phase-discussion', 'F2')
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const before = f.state(), events = f.events()
  for (const args of [
    ['plan-phase', 'F1', '--agent', 'planejador'],
    ['skip-phase-discussion', 'F1', '--reason', 'Dispensa', '--confirmed-by-user'],
    ['skip-phase-planning', 'F1', '--reason', 'Dispensa', '--confirmed-by-user'],
  ]) {
    f.rejects(/has no task requiring/, ...args)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
  }
  f.ok('skip', 'A', '--reason', 'Entrega dispensada explicitamente')
  const terminal = f.state(), terminalEvents = f.events()
  f.rejects(/no nonterminal tasks/, 'begin-phase-discussion', 'F1')
  assert.deepEqual(f.state(), terminal)
  assert.equal(f.events(), terminalEvents)
})

for (const lang of ['en', 'pt-BR']) test(`perguntas respondidas ficam separadas das pendentes em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  // A resposta da pergunta bloqueante repete a decisão registrada na discussão da fase com o usuário.
  f.ok('begin-phase-discussion', 'F1')
  const discoveryPath = f.discovery('F1'), discovery = JSON.parse(readFileSync(discoveryPath, 'utf8'))
  discovery.decisions = [{ question: 'Regra confirmada?', answer: 'Manter a regra aprovada.' }]
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  f.ok('finish-phase-discussion', 'F1', '--context', discoveryPath)
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), artifact = JSON.parse(readFileSync(path, 'utf8'))
  artifact.openQuestions = [
    { question: 'Regra confirmada?', blocking: true, answer: 'Manter a regra aprovada.' },
    { question: 'Decisao futura confirmada?', blocking: false, decideBy: { beforePhase: 'F2' }, answer: 'Usar a mesma regra.' },
    { question: 'Decisao ainda pendente?', blocking: false, decideBy: 'user-now' },
    { question: 'Decisao futura pendente?', blocking: false, decideBy: { beforePhase: 'F2' } },
    { question: 'Escolha do executor?', blocking: false, decideBy: 'executor', answer: 'Aplicar o padrao existente.' },
  ]
  writeFileSync(path, JSON.stringify(artifact))
  const before = f.state(), oldEvents = f.events()
  const output = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans).stdout
  const header = lang === 'en' ? 'answered questions recorded in the plan:' : 'perguntas respondidas registradas no plano:'
  const pending = lang === 'en' ? 'open questions for the user now:' : 'perguntas em aberto para o usuário agora:'
  assert.ok(output.includes(header), output)
  const answeredSection = output.slice(output.indexOf(header), output.indexOf(pending))
  assert.match(answeredSection, /Regra confirmada\?.*Manter a regra aprovada/)
  assert.match(answeredSection, /Decisao futura confirmada\?.*Usar a mesma regra/)
  assert.doesNotMatch(output.slice(output.indexOf(pending)), /Regra confirmada|Decisao futura confirmada/)
  assert.match(output.slice(output.indexOf(pending)), /Decisao ainda pendente|Decisao futura pendente/)
  assert.doesNotMatch(output, /proposed answer|resposta proposta|Escolha do executor/)
  const current = f.state()
  assert.deepEqual(current.tasks.A.taskPlan.openQuestions.map(({ questionRef, ...q }) => q), artifact.openQuestions)
  assert.deepEqual(current.tasks.A.attempts, before.tasks.A.attempts)
  assert.deepEqual(current.executionAuthorization, before.executionAuthorization)
  assert.ok(f.events().startsWith(oldEvents))
  const recordedEvents = f.events()
  f.rejects(/unresolved questions|perguntas sem resposta/, 'start', 'A', '--agent', 'executor')
  assert.deepEqual(f.state(), current)
  assert.equal(f.events(), recordedEvents)
})

test('pergunta sem resposta para decidir agora aparece no plano e impede execução prematura', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), artifact = JSON.parse(readFileSync(path, 'utf8'))
  artifact.openQuestions = [{ question: 'Qual regra deverá valer?', blocking: false, decideBy: 'user-now' }]
  writeFileSync(path, JSON.stringify(artifact))
  const planned = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(planned.stdout, /open questions for the user now/)
  assert.match(planned.stdout, /Qual regra deverá valer/)
  assert.doesNotMatch(planned.stdout, /proposed answer/)
  const before = f.state(), events = f.events()
  f.rejects(/unresolved questions due before it starts/, 'start', 'A', '--agent', 'executor')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
})

test('consulta mostra rodada histórica sem alvos como zero artefatos sem fabricar tarefas', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  for (const open of [false, true]) {
    const state = f.state()
    state.phaseWorkflows.F1.state = open ? 'planning' : 'planned'
    state.phaseWorkflows.F1.planningAttempts = [{ n: 1, startedAt: '2026-01-01T00:00:00Z',
      ...(open ? { planDir: f.plans } : { endedAt: '2026-01-01T01:00:00Z', result: 'planned' }) }]
    f.save(state)
    const before = f.state(), events = f.events(), result = f.ok('status')
    assert.match(result.stdout, /planning round F1.*artifacts 0\/0/)
    assert.deepEqual(f.state(), before)
    assert.equal(f.events(), events)
    assert.deepEqual(Object.keys(f.state().tasks), ['A'])
  }
})

test('plan-phase prints the persisted copyable contract on first dispatch and no-op, including skipped discussion IDs', async t => {
  await t.test('first dispatch and active-round no-op repeat the same fragments', t => {
    const f = phaseFixture(t, [
      { id: 'A', phase: 'F1', title: 'Producer' },
      { id: 'B', phase: 'F1', title: 'Consumer', deps: ['A'] },
    ])
    f.ok('begin-phase-discussion', 'F1')
    const discussionId = f.state().phaseWorkflows.F1.discussionAttempts.at(-1).roundId
    f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
    const first = f.ok('plan-phase', 'F1', '--agent', 'phase-planner')
    const firstState = f.state(), round = firstState.phaseWorkflows.F1.planningAttempts.at(-1)
    assert.equal(round.n, 1)
    const fragments = printedPhasePlanFragments(first.stdout)
    assert.deepEqual(fragments.map(([id]) => id), ['A', 'B'])
    assert.deepEqual(fragments[0][1], {
      phaseBinding: { phaseId: 'F1', discussionRoundId: discussionId, plannerRound: 1 }, unresolvedInputs: [],
    })
    assert.deepEqual(fragments[1][1].unresolvedInputs, round.requiredInputs.B)
    assert.deepEqual(fragments[1][1].unresolvedInputs, [{
      task: 'A', phase: 'F1', requiredEvidence: 'current terminal receipt for A',
    }])

    const repeat = f.ok('plan-phase', 'F1', '--agent', 'phase-planner')
    assert.match(repeat.stdout, /no new round recorded/)
    assert.deepEqual(printedPhasePlanFragments(repeat.stdout), fragments)
    assert.equal(f.state().phaseWorkflows.F1.planningAttempts.length, 1)
  })

  await t.test('a skipped discussion binds to its persisted decision ID', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivery' }])
    f.ok('skip-phase-discussion', 'F1', '--reason', 'The contract is settled', '--confirmed-by-user')
    const decisionId = f.state().phaseWorkflows.F1.discussionSkips.at(-1).decisionId
    const planned = f.ok('plan-phase', 'F1', '--agent', 'phase-planner')
    assert.deepEqual(printedPhasePlanFragments(planned.stdout), [['A', {
      phaseBinding: { phaseId: 'F1', discussionRoundId: decisionId, plannerRound: 1 }, unresolvedInputs: [],
    }]])
  })
})

test('finish-phase-planning reports every artifact error with its filename and accepts a UTF-8 BOM atomically', t => {
  const f = phaseFixture(t, ['A', 'B', 'C', 'D'].map(id => ({ id, phase: 'F1', title: `Task ${id}` })), { maxAgents: 4 })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8')
  const files = Object.fromEntries(['A', 'B', 'C', 'D'].map(id => [id, join(f.plans, `task-plan-${id}.json`)]))
  rmSync(files.A)
  writeFileSync(files.B, '{invalid json')
  const wrongBinding = JSON.parse(readFileSync(files.C, 'utf8'))
  wrongBinding.phaseBinding.phaseId = 'F2'
  writeFileSync(files.C, JSON.stringify(wrongBinding))
  const invalidPlan = JSON.parse(readFileSync(files.D, 'utf8'))
  invalidPlan.steps = []
  writeFileSync(files.D, JSON.stringify(invalidPlan))

  const refusal = f.rejects(/task-plan-A\.json:[\s\S]*task-plan-D\.json:/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const output = refusal.stdout + refusal.stderr
  assert.match(output, /finish-phase-planning F1 rejected 4 task-plan artifact\(s\); nothing was recorded/)
  for (const id of ['A', 'B', 'C', 'D']) assert.match(output, new RegExp(`task-plan-${id}\\.json:`))
  assert.match(output, /does not exist/)
  assert.match(output, /JSON is invalid/)
  assert.match(output, /binding must match/)
  assert.match(output, /execution steps/)
  assert.equal(readFileSync(statePath, 'utf8'), before, 'no plan is recorded when any artifact fails')
  assert.deepEqual(Object.values(f.state().tasks).map(task => task.taskPlan), [undefined, undefined, undefined, undefined])

  f.writeArtifacts('F1')
  const numbered = JSON.parse(readFileSync(files.B, 'utf8'))
  numbered.steps = ['1. Inspecionar contrato', '2. Conferir evidências', '1.1 Subpasso']
  writeFileSync(files.B, `\uFEFF${JSON.stringify(numbered)}`)
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(f.state().phaseWorkflows.F1.state, 'planned')
  assert.ok(f.state().tasks.B.taskPlan)
  assert.deepEqual(f.state().tasks.B.taskPlan.steps, ['Inspecionar contrato', 'Conferir evidências', '1.1 Subpasso'])
  assert.deepEqual(f.state().tasks.B.planningHistory.at(-1).steps, f.state().tasks.B.taskPlan.steps)
})

test('phase planning checks writes before batch persistence and records resource warnings', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Scoped manual review', touches: ['./phase///'],
    unavailable: ['database', 'manual-inspection'] }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'phase-planner')
  f.writeArtifacts('F1')
  const artifactPath = join(f.plans, 'task-plan-A.json')
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'))
  artifact.verification = [{ criterion: 'delivery behavior passes', check: 1, requires: ['database', 'manual-inspection'] }]
  artifact.writes = ['phase-other/result.mjs']
  writeFileSync(artifactPath, JSON.stringify(artifact))
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8')
  f.rejects(/outside task touches/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(readFileSync(statePath, 'utf8'), before, 'out-of-scope writes reject the whole phase batch')

  artifact.writes = ['.//phase\\result.mjs']
  writeFileSync(artifactPath, JSON.stringify(artifact))
  const finished = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(finished.stdout, /task A verification 1 requires unavailable resource database/)
  assert.match(finished.stdout, /task A verification 1 requires unavailable resource manual-inspection/)
  assert.deepEqual(f.state().tasks.A.taskPlan.writes, artifact.writes)
  assert.deepEqual(f.state().tasks.A.taskPlan.verification[0].requires, artifact.verification[0].requires)
})

test('unresolvedInputs diagnostics distinguish missing and unexpected inputs and preserve the round-opening snapshot', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Missing input', deps: ['B'] },
    { id: 'B', phase: 'F1', title: 'Producer' },
    { id: 'C', phase: 'F1', title: 'Unexpected input' },
    { id: 'D', phase: 'F1', title: 'Both directions', deps: ['B'] },
  ], { maxAgents: 4 })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  const round = f.state().phaseWorkflows.F1.planningAttempts.at(-1)
  f.writeArtifacts('F1')
  const writeInputs = (id, inputs) => {
    const path = join(f.plans, `task-plan-${id}.json`)
    const plan = JSON.parse(readFileSync(path, 'utf8'))
    plan.unresolvedInputs = inputs
    writeFileSync(path, JSON.stringify(plan))
  }
  writeInputs('A', [])
  writeInputs('C', [{ task: 'X', phase: 'F2', requiredEvidence: 'unexpected evidence' }])
  writeInputs('D', [{ task: 'X', phase: 'F2', requiredEvidence: 'unexpected evidence' }])

  const refusal = f.rejects(/unresolvedInputs differ/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const output = refusal.stdout + refusal.stderr
  assert.match(output, /task-plan-A\.json:.*phase task plan A/)
  assert.match(output, /task-plan-C\.json:.*phase task plan C/)
  assert.match(output, /task-plan-D\.json:.*phase task plan D/)
  assert.match(output, /missing \[\{"task":"B","phase":"F1"\}\]; unexpected \[\]/)
  assert.match(output, /missing \[\]; unexpected \[\{"task":"X","phase":"F2"\}\]/)
  assert.match(output, /expected JSON at round opening: \[\{"task":"B","phase":"F1","requiredEvidence":"current terminal receipt for B"\}\]/)
  assert.deepEqual(round.requiredInputs.A, [{ task: 'B', phase: 'F1', requiredEvidence: 'current terminal receipt for B' }])
})

test('phase plan dependencies completed after dispatch remain bound to the round-opening snapshot', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Existing producer' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'first-planner')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)

  f.plan.tasks.push({ id: 'B', phase: 'F1', title: 'New consumer', summary: 'Check the delivered producer behavior before consuming it.', deps: ['A'], validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'second-planner')
  const opened = f.state().phaseWorkflows.F1.planningAttempts.at(-1)
  assert.deepEqual(opened.requiredInputs.B, [{
    task: 'A', phase: 'F1', requiredEvidence: 'current terminal receipt for A',
  }])

  f.ok('start', 'A', '--agent', 'producer')
  f.ok('review', 'A', '--agent', 'producer-reviewer')
  f.ok('validate', 'A', '--ok', '--evidence', 'producer output independently validated', '--cwd', f.project)
  f.ok('done', 'A')
  assert.equal(f.state().tasks.A.state, 'done')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.deepEqual(f.state().tasks.B.taskPlan.unresolvedInputs, opened.requiredInputs.B,
    'the accepted artifact preserves the dependency state captured when its planning round opened')
})

test('independent phases plan concurrently by explicit choice without moving tasks', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First phase' },
    { id: 'B', phase: 'F2', title: 'Independent phase' },
    { id: 'C', phase: 'F2', title: 'Internal dependency', deps: ['B'] },
  ])
  const source = readFileSync(f.planPath, 'utf8')
  const derived = JSON.parse(f.ok('graph').stdout).derived
  for (const id of ['A', 'B', 'C']) assert.equal(derived[id].effective, 'ready_for_discussion')
  f.ok('begin-phase-discussion', 'F2')
  const discussing = JSON.parse(f.ok('graph').stdout).derived
  assert.equal(discussing.A.effective, 'ready_for_discussion')
  for (const id of ['B', 'C']) assert.equal(discussing[id].effective, 'discussing')
  assert.equal(f.state().phaseWorkflows.F1.discussionAttempts.length, 0, 'eligibility does not open other phases')
  f.ok('finish-phase-discussion', 'F2', '--context', f.discovery('F2'))
  f.ok('plan-phase', 'F2', '--agent', 'planner-f2')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-f1')
  for (const id of ['F1', 'F2']) assert.equal(f.state().phaseWorkflows[id].state, 'planning')
  const activelyPlanning = JSON.parse(f.ok('graph').stdout).derived
  for (const id of ['A', 'B', 'C']) assert.equal(activelyPlanning[id].effective, 'planning')
  assert.match(f.ok('status').stdout, /A\s+planning\s+@planner-f1.*planning/)
  assert.match(f.ok('status').stdout, /B\s+planning\s+@planner-f2.*planning/)
  assert.equal(f.state().tasks.B.phase, 'F2')
  assert.deepEqual(f.state().tasks.C.deps, ['B'])
  f.writeArtifacts('F2')
  f.ok('finish-phase-planning', 'F2', '--plan-dir', f.plans)
  const plannedF2 = JSON.parse(f.ok('graph').stdout).derived
  assert.equal(plannedF2.C.effective, 'waiting')
  assert.equal(plannedF2.C.inputStatus, 'unresolved_input')
  assert.equal(readFileSync(f.planPath, 'utf8'), source)
})

test('discussion and planning are independent explicit optional gates', async t => {
  await t.test('skip discussion then plan', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivery' }])
    const before = f.state()
    f.rejects(/confirmed-by-user/, 'skip-phase-discussion', 'F1', '--reason', 'Contract is already settled')
    assert.deepEqual(f.state(), before)
    f.ok('skip-phase-discussion', 'F1', '--reason', 'Contract is already settled', '--confirmed-by-user')
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready_to_plan')
    f.ok('plan-phase', 'F1', '--agent', 'planner')
    f.writeArtifacts('F1')
    f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
    assert.equal(f.state().tasks.A.taskPlan.phaseDecision, 'skipped')
  })

  await t.test('discuss then skip planning without waiving review', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivery' }])
    f.ok('begin-phase-discussion', 'F1')
    f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
    f.ok('skip-phase-planning', 'F1', '--reason', 'Global contract is sufficient', '--confirmed-by-user')
    const task = f.state().tasks.A
    assert.equal(task.taskPlan, undefined)
    assert.equal(task.planningSkips.at(-1).confirmedByUser, true)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
    f.ok('start', 'A', '--agent', 'executor')
    f.rejects(/independent reviewer/, 'validate', 'A', '--ok', '--evidence', 'executor self-check', '--cwd', f.project)
    f.ok('review', 'A', '--agent', 'reviewer')
    f.ok('validate', 'A', '--ok', '--evidence', 'independent behavioral check', '--cwd', f.project)
    f.ok('done', 'A')
  })

  await t.test('skip both gates and preserve both reasons', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Homologation correction' }])
    f.ok('skip-phase-discussion', 'F1', '--reason', 'User feedback already settles the correction', '--confirmed-by-user')
    f.ok('skip-phase-planning', 'F1', '--reason', 'Executor can use the global contract and feedback', '--confirmed-by-user')
    const state = f.state()
    assert.equal(state.phaseWorkflows.F1.discussionSkips.at(-1).reason, 'User feedback already settles the correction')
    assert.equal(state.tasks.A.planningSkips.at(-1).reason, 'Executor can use the global contract and feedback')
    assert.match(f.events(), /phase_discussion_skipped/)
    assert.match(f.events(), /phase_planning_skipped/)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.planningStatus, 'planning_skipped')
    assert.match(f.ok('status').stdout, /Discussion skipped:\s+1/)
    assert.match(f.ok('status').stdout, /Planning skipped:\s+1/)
  })

  await t.test('a phase plan defect invalidates a plan bound to a skipped discussion', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Homologation correction' }])
    f.ok('skip-phase-discussion', 'F1', '--reason', 'User feedback already settles the correction', '--confirmed-by-user')
    f.ok('plan-phase', 'F1', '--agent', 'planner-1')
    f.writeArtifacts('F1')
    f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
    f.ok('start', 'A', '--agent', 'executor-1')
    f.ok('review', 'A', '--agent', 'reviewer-1')
    f.ok('fail', 'A', '--reason', 'The approved steps omit one required branch', '--plan-defect')
    f.ok('retry', 'A')
    assert.equal(f.state().tasks.A.phasePlanDefect, true)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready_to_plan')
    f.rejects(/completed current planning/, 'start', 'A', '--agent', 'executor-2')
    f.ok('plan-phase', 'F1', '--agent', 'planner-2')
    f.writeArtifacts('F1')
    f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
    assert.equal(f.state().tasks.A.phasePlanDefect, undefined)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
  })

  await t.test('retry after skipped planning preserves the correction and reviewer gates', t => {
    const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Homologation correction' }])
    f.ok('skip-phase-discussion', 'F1', '--reason', 'User feedback already settles the correction', '--confirmed-by-user')
    f.ok('skip-phase-planning', 'F1', '--reason', 'Use the approved global contract', '--confirmed-by-user')
    f.ok('start', 'A', '--agent', 'executor-1')
    f.ok('review', 'A', '--agent', 'reviewer-1')
    f.ok('fail', 'A', '--reason', 'Homologation found one correction still needed')
    f.ok('retry', 'A')
    assert.equal(f.state().tasks.A.retryPlan.skippedPlanning, true)
    assert.equal(f.state().tasks.A.retryPlan.planSourceAttempt, undefined)
    assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
    f.ok('start', 'A', '--agent', 'executor-2')
    assert.equal(f.state().tasks.A.attempts[1].correctionOf, 1)
    assert.equal(f.state().tasks.A.attempts[1].correctionReason, 'Homologation found one correction still needed')
    f.rejects(/independent reviewer/, 'validate', 'A', '--ok', '--evidence', 'executor self-check', '--cwd', f.project)
    f.ok('review', 'A', '--agent', 'reviewer-2')
    f.ok('validate', 'A', '--ok', '--evidence', 'independent behavioral check', '--cwd', f.project)
    f.ok('done', 'A')
  })
})

test('one external dependency blocks every member until its producer is terminal', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Producer', touches: ['src/shared'] },
    { id: 'B', phase: 'F2', title: 'Dependent member', touches: ['src/shared'], deps: ['A'] },
    { id: 'C', phase: 'F2', title: 'Independent member' },
  ])
  for (const state of ['pending', 'running', 'failed', 'blocked', 'done', 'skipped']) {
    const current = f.state(); current.tasks.A.state = state; f.save(current)
    const derived = JSON.parse(f.ok('graph').stdout).derived
    const terminal = ['done', 'skipped'].includes(state)
    for (const id of ['B', 'C']) {
      assert.equal(derived[id].effective, terminal ? 'ready_for_discussion' : 'waiting', `${state}: ${id}`)
      assert.deepEqual(derived[id].planningBlockedBy, terminal ? undefined : ['F1'])
    }
    if (!terminal) f.rejects(/F2 waits for external dependencies: F1/, 'begin-phase-discussion', 'F2')
  }
})

test('legacy runs migrate into phase planning without opening work or changing terminal tasks', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Completed legacy task' },
    { id: 'B', phase: 'F2', title: 'Pending legacy task' },
  ])
  const legacy = f.state()
  legacy.tasks.A.state = 'done'
  const completed = structuredClone(legacy.tasks.A)
  delete legacy.schemaVersion
  delete legacy.plan.planningMode
  delete legacy.phaseWorkflows
  for (const field of ['discussionRequired', 'discoveryRequired', 'planningRequired', 'discussionAttempts', 'planningAttempts', 'planningHistory']) delete legacy.tasks.B[field]
  f.save(legacy)
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8')

  assert.match(f.ok('migrate', '--check').stdout, /needs schema migration/)
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.match(f.ok('migrate').stdout, /migrated to schema v1/)

  const migrated = f.state()
  assert.equal(migrated.schemaVersion, 1)
  assert.equal(migrated.plan.planningMode, 'phase')
  assert.deepEqual(migrated.tasks.A, completed)
  assert.equal(migrated.tasks.B.discussionRequired, true)
  assert.equal(migrated.tasks.B.discoveryRequired, true)
  assert.equal(migrated.tasks.B.planningRequired, true)
  assert.equal(migrated.phaseWorkflows.F1.adoptedLegacy, true)
  assert.equal(migrated.phaseWorkflows.F2.adoptedLegacy, true)
  assert.equal(migrated.phaseWorkflows.F2.state, 'pending')
  assert.equal(migrated.phaseWorkflows.F2.discussionAttempts.length, 0)
  assert.equal(existsSync(join(f.root, '.specs/graph/phase-negative/state.pre-migrate-v1.json')), true)
})

test('migration refuses newer state schemas without downgrading or writing backups', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Future task' }])
  const future = f.state()
  future.schemaVersion = 999
  f.save(future)
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8'), events = f.events()
  f.rejects(/newer.*schema|schema.*newer/, 'migrate')
  f.rejects(/newer.*schema|schema.*newer/, 'status')
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(f.events(), events)
  assert.equal(existsSync(join(f.root, '.specs/graph/phase-negative/state.pre-migrate-v1.json')), false)
})

test('migration adds current gates to an unstarted unmarked task when the mode already exists', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Unstarted legacy task' }])
  const legacy = f.state()
  delete legacy.schemaVersion
  delete legacy.phaseWorkflows
  delete legacy.tasks.A.planningRequired
  delete legacy.tasks.A.discussionRequired
  delete legacy.tasks.A.discoveryRequired
  delete legacy.tasks.A.discussionAttempts
  delete legacy.tasks.A.planningAttempts
  delete legacy.tasks.A.planningHistory
  f.save(legacy)

  f.ok('status')
  const migrated = f.state()
  assert.equal(migrated.plan.planningMode, 'phase')
  assert.equal(migrated.tasks.A.planningRequired, true)
  assert.deepEqual(migrated.tasks.A.discussionAttempts, [])
  assert.deepEqual(migrated.tasks.A.planningAttempts, [])
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready_for_discussion')
  f.rejects(/completed current planning/, 'start', 'A', '--agent', 'too-early')
})

test('unsafe migration blockers reject new task-mode flow but allow legacy continuation', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Current planning in flight' },
    { id: 'B', phase: 'F1', title: 'New task' },
    { id: 'C', phase: 'F1', title: 'Legacy attempt' },
  ])
  const state = f.state()
  state.tasks.A.state = 'planning'
  state.tasks.A.planner = 'planner'
  state.tasks.A.planningAttempts = [{ n: 1, agent: 'planner', startedAt: '2026-09-21T12:00:00.000Z' }]
  state.tasks.C.state = 'running'
  state.tasks.C.agent = 'legacy-executor'
  state.tasks.C.attempts = [{ n: 1, agent: 'legacy-executor', startedAt: '2026-09-21T12:00:00.000Z' }]
  state.tasks.C.planningRequired = false
  delete state.schemaVersion
  delete state.plan.planningMode
  delete state.phaseWorkflows
  f.save(state)

  f.rejects(/unsafe in-flight planning/, 'begin-discussion', 'B')
  f.rejects(/unsafe in-flight planning/, 'start', 'B', '--agent', 'new-executor')
  f.ok('review', 'C', '--agent', 'independent-reviewer')
  assert.equal(f.state().tasks.C.state, 'reviewing')
  f.ok('status')
})

test('legacy work can finish independently reviewed while new tasks use the current workflow', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Active legacy task' }, { id: 'B', phase: 'F2', title: 'New work' }])
  const legacy = f.state()
  delete legacy.schemaVersion
  delete legacy.plan.planningMode
  delete legacy.phaseWorkflows
  legacy.tasks.A.state = 'running'
  legacy.tasks.A.attempts = [{ n: 1, agent: 'legacy-executor' }]
  Object.assign(legacy.tasks.A, { agent: 'legacy-executor', validationMode: 'inspection', inspectionReason: 'Inspect fixture documentation', validation: 'Documentation inspected' })
  Object.assign(f.plan.tasks[0], { validationMode: 'inspection', inspectionReason: 'Inspect fixture documentation', validation: 'Documentation inspected' })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  for (const field of ['discussionRequired', 'discoveryRequired', 'planningRequired']) delete legacy.tasks.A[field]
  const legacyAttempts = structuredClone(legacy.tasks.A.attempts)
  f.save(legacy)
  f.ok('status')
  const migrated = f.state()
  assert.equal(migrated.plan.planningMode, 'phase')
  assert.equal(migrated.tasks.A.planningRequired, false)
  assert.equal(migrated.tasks.B.planningRequired, true)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.B.effective, 'ready_for_discussion')
  assert.deepEqual(migrated.tasks.A.attempts, legacyAttempts)
  f.ok('block', 'A', '--reason', 'Waiting for an existing input')
  f.ok('unblock', 'A')
  f.ok('fail', 'A', '--reason', 'Transient execution failure')
  f.ok('retry', 'A')
  f.ok('start', 'A', '--agent', 'legacy-executor')
  f.rejects(/independent|executor/, 'review', 'A', '--agent', 'legacy-executor')
  f.ok('review', 'A', '--agent', 'independent-reviewer')
  f.ok('validate', 'A', '--ok', '--evidence', 'Fixture document inspected')
  f.ok('done', 'A')
  const completed = f.state().tasks.A
  f.ok('status')
  assert.equal(f.state().plan.planningMode, 'phase')
  assert.deepEqual(f.state().tasks.A, completed)
  assert.equal(f.state().tasks.A.attempts.length, 2)
  assert.equal(f.state().tasks.A.attempts[0].result, 'failed')
})

test('an unstarted legacy human block enters the current workflow during migration', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Awaiting human input' }])
  const legacy = f.state()
  delete legacy.schemaVersion
  delete legacy.plan.planningMode
  delete legacy.phaseWorkflows
  legacy.tasks.A.state = 'blocked'
  legacy.tasks.A.stateBeforeBlock = 'pending'
  f.save(legacy)
  f.ok('status')
  assert.equal(f.state().schemaVersion, 1)
  assert.equal(f.state().tasks.A.planningRequired, true)
  assert.equal(f.state().tasks.A.state, 'blocked')
  f.ok('unblock', 'A')
  assert.equal(f.state().tasks.A.state, 'pending')
  assert.equal(f.state().phaseWorkflows.F1.state, 'pending')
})

test('partial migration keeps a blocked legacy attempt resumable while independent new tasks plan', t => {
  const f = phaseFixture(t, [
    { id: 'T1', phase: 'F1', title: 'Completed prerequisite' },
    { id: 'T2', phase: 'F1', title: 'Legacy blocked work' },
    { id: 'T3', phase: 'F1', title: 'New independent work', deps: ['T1'] },
    { id: 'T4', phase: 'F1', title: 'Another independent work', deps: ['T1'] },
  ])
  const legacy = f.state()
  legacy.tasks.T1.state = 'done'
  legacy.tasks.T1.validations = [{
    ok: true, by: 'review', agent: 'seed-reviewer', evidence: 'Seed prerequisite',
    attempt: 0, token: 'seed-receipt',
  }]
  legacy.tasks.T2.state = 'blocked'
  legacy.tasks.T2.stateBeforeBlock = 'running'
  legacy.tasks.T2.blockReason = 'Waiting for an external decision'
  legacy.tasks.T2.agent = 'legacy-executor'
  legacy.tasks.T2.attempts = [{ n: 1, agent: 'legacy-executor', startedAt: '2026-09-21T2:00:00.000Z' }]
  legacy.tasks.T2.validations = [{
    ok: false, by: 'executor', agent: 'legacy-executor', evidence: 'Prior failed evidence',
    attempt: 1, token: 'prior-evidence',
  }]
  for (const field of ['discussionRequired', 'discoveryRequired', 'planningRequired', 'discussionAttempts', 'planningAttempts', 'planningHistory'])
    delete legacy.tasks.T2[field]
  const completedBefore = structuredClone(legacy.tasks.T1)
  const attemptBefore = structuredClone(legacy.tasks.T2.attempts[0])
  const evidenceBefore = structuredClone(legacy.tasks.T2.validations)
  delete legacy.schemaVersion
  delete legacy.plan.planningMode
  delete legacy.phaseWorkflows
  f.save(legacy)

  const migrated = JSON.parse(f.ok('graph').stdout)
  assert.equal(migrated.plan.planningMode, 'phase')
  assert.deepEqual(migrated.tasks.T1, completedBefore)
  assert.equal(migrated.tasks.T2.state, 'blocked')
  assert.equal(migrated.tasks.T2.planningRequired, false)
  assert.deepEqual(migrated.tasks.T2.attempts, [attemptBefore])
  assert.deepEqual(migrated.tasks.T2.validations, evidenceBefore)
  assert.equal(migrated.derived.T3.effective, 'ready_for_discussion')
  assert.equal(migrated.derived.T4.effective, 'ready_for_discussion')

  f.ok('unblock', 'T2')
  f.ok('review', 'T2', '--agent', 'independent-reviewer')
  f.ok('validate', 'T2', '--ok', '--evidence', 'Legacy attempt reviewed', '--cwd', f.project)
  f.ok('done', 'T2')
  const completedLegacy = f.state().tasks.T2
  assert.equal(completedLegacy.attempts.length, 1)
  assert.equal(completedLegacy.attempts[0].agent, attemptBefore.agent)
  assert.equal(completedLegacy.attempts[0].startedAt, attemptBefore.startedAt)
  assert.equal(completedLegacy.attempts[0].result, 'done')
  assert.deepEqual(completedLegacy.validations[0], evidenceBefore[0])

  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-f1')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const planned = f.state()
  for (const id of ['T3', 'T4']) {
    assert.equal(planned.tasks[id].planningRequired, true)
    assert.equal(planned.tasks[id].taskPlan.phaseId, 'F1')
  }
  f.ok('start', 'T3', '--agent', 'new-worker-25')
  f.ok('start', 'T4', '--agent', 'new-worker-26')
  assert.equal(f.state().tasks.T3.state, 'running')
  assert.equal(f.state().tasks.T4.state, 'running')
})

test('reaproveitamento explícito conserva artefato inalterado após novo aceite da fase', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Alterada' }, { id: 'B', phase: 'F1', title: 'Preservada' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  const pathA = join(f.plans, 'task-plan-A.json'), pathB = join(f.plans, 'task-plan-B.json')
  const originalB = readFileSync(pathB, 'utf8')
  f.plan.tasks[0].title = 'Contrato alterado'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  const round = f.state().phaseWorkflows.F1.planningAttempts.at(-1)
  const changed = JSON.parse(readFileSync(pathA, 'utf8'))
  changed.steps = ['Entregar o contrato novo.']
  changed.phaseBinding = { phaseId: 'F1', discussionRoundId: round.discussionRoundId, plannerRound: round.n }
  writeFileSync(pathA, JSON.stringify(changed))
  const before = JSON.stringify(f.state()), events = f.events()
  f.rejects(/binding must match/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  const current = f.state()
  for (const change of [
    s => { s.phaseWorkflows.F1.planningAttempts[0].contextSnapshot = undefined },
    s => { s.phaseWorkflows.F1.planningAttempts[0].contextSnapshot.tasks = [] },
    s => { s.phaseWorkflows.F1.planningAttempts[0].contextSnapshot.plan.name = 'Outro plano' },
    s => { s.phaseWorkflows.F1.planningAttempts[0].contextSnapshot.tasks.find(item => item.task === 'B').inputDigest = 'dependência alterada' },
    s => { s.phaseWorkflows.F1.discussionAttempts.shift() },
    s => {
      const old = s.phaseWorkflows.F1.discussionAttempts[0]
      old.discovery = JSON.parse(readFileSync(join(f.root, '.specs/graph/phase-negative', old.discoveryArtifact), 'utf8')).discovery
      delete old.discoveryArtifact
      old.discovery.coverage.rules = 'Outra decisão compartilhada'
    },
  ]) {
    const modified = structuredClone(current)
    change(modified); f.save(modified)
    const bytes = JSON.stringify(f.state()), eventBytes = f.events()
    f.rejects(/Cannot reuse plan/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans, '--reuse-unchanged-plans')
    assert.equal(JSON.stringify(f.state()), bytes)
    assert.equal(f.events(), eventBytes)
  }
  f.save(current)
  for (const oldBinding of [undefined, { phaseId: 'F2', discussionRoundId: 'missing', plannerRound: 99 }, changed.phaseBinding]) {
    const invalid = { ...JSON.parse(originalB), phaseBinding: oldBinding }
    if (oldBinding === changed.phaseBinding) invalid.phaseBinding = { ...oldBinding, plannerRound: 1 }
    writeFileSync(pathB, JSON.stringify(invalid))
    f.rejects(/Cannot reuse plan/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans, '--reuse-unchanged-plans')
  }
  writeFileSync(pathB, originalB)
  const oldA = { ...changed, phaseBinding: JSON.parse(originalB).phaseBinding }
  writeFileSync(pathA, JSON.stringify(oldA))
  f.rejects(/Cannot reuse plan for A/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans, '--reuse-unchanged-plans')
  writeFileSync(pathA, JSON.stringify(changed))
  assert.match(f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans, '--reuse-unchanged-plans').stdout, /Reused unchanged phase plans: B/)
  assert.equal(readFileSync(pathB, 'utf8'), originalB)
  assert.deepEqual(f.state().tasks.B.taskPlan.steps, JSON.parse(originalB).steps)
  assert.deepEqual(f.state().tasks.B.taskPlan.phaseBinding, changed.phaseBinding)
  assert.deepEqual(f.state().tasks.B.taskPlan.reusedFrom, JSON.parse(originalB).phaseBinding)
  assert.deepEqual(f.state().tasks.A.taskPlan.steps, changed.steps)
})

test('planning refused during an open phase discussion names the tasks still waiting for answers', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivered' }])
  f.ok('begin-phase-discussion', 'F1')
  f.rejects(/completed current phase discussion.*still open: A\. Record the answers with finish-phase-discussion F1/, 'plan-phase', 'F1', '--agent', 'planner')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
})

test('material sync invalidates a completed phase discussion before planner dispatch', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.plan.tasks[0].title = 'Materially changed'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  const before = readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8'), events = f.events()
  f.rejects(/completed current phase discussion/, 'plan-phase', 'F1', '--agent', 'stale-planner')
  assert.equal(readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8'), before)
  assert.equal(f.events(), events)
})

test('invalidating a completed phase discussion lists the effect on each task of the phase', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Delivered' }, { id: 'B', phase: 'F1', title: 'Waiting for deploy' },
    { id: 'C', phase: 'F1', title: 'Not started' }, { id: 'E', phase: 'F1', title: 'Legacy lifecycle' }])
  // A task kept on its legacy lifecycle does not depend on the phase discussion to run.
  const legacy = f.state()
  legacy.tasks.E.planningRequired = false
  f.save(legacy)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const current = f.state()
  current.tasks.A.state = 'done'
  Object.assign(current.tasks.B, { state: 'blocked', blockReason: 'waiting for the deploy' })
  f.save(current)
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const before = JSON.stringify(f.state()), events = f.events()
  // Before confirming, the person sees that completed work stays closed and which tasks need the phase discussion again.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, /A stays done; completed work is not reopened/)
    // An externally blocked task stays out of the phase round until it is unblocked.
    assert.match(output, /B keeps state blocked; once unblocked, needs a new discussion of phase F1 before planning/)
    assert.match(output, /C keeps state pending; needs a new discussion of phase F1 before planning/)
    // A task added by this sync had no previous state to keep.
    assert.match(output, /D is added in state pending; needs a discussion of phase F1 before planning/)
    assert.doesNotMatch(output, /D keeps state/)
    assert.match(output, /E keeps state pending; its legacy lifecycle does not depend on the phase discussion/)
    assert.doesNotMatch(output, /E keeps state pending; its current task plan remains valid/)
  }
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.equal(f.state().tasks.A.state, 'done')
  assert.equal(f.state().tasks.B.state, 'blocked')
})

for (const lang of ['en', 'pt-BR']) test(`invalidation effects tell active phase-planned tasks to pause before replanning (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Running' }, { id: 'B', phase: 'F1', title: 'Under review' },
    { id: 'C', phase: 'F1', title: 'Planned, not started' }], { lang })
  const text = lang === 'en' ? {
    phase: /phase F1 needs a new discussion; next: once A, B are paused as their lines above say; then begin-phase-discussion F1/,
    active: (id, state) => new RegExp(`${id} keeps state ${state}; it plans on its own, not in phase F1; next: pause-replanning ${id} --reason <reason>; then begin-discussion ${id}`),
    pending: /C keeps state pending; needs a new discussion of phase F1 before planning/,
    added: /D is added in state pending; needs a discussion of phase F1 before planning/,
    wrong: /[AB] keeps state (?:running|reviewing); needs a new discussion of phase F1|D keeps state/,
  } : {
    phase: /a fase F1 precisa de nova discussão; próximos passos: quando A, B estiverem pausadas conforme as linhas acima; depois begin-phase-discussion F1/,
    active: (id, state) => new RegExp(`${id} mantém o estado ${state}; ela planeja individualmente, fora da fase F1; próximos passos: pause-replanning ${id} --reason <motivo>; depois begin-discussion ${id}`),
    pending: /C mantém o estado pending; precisa de nova discussão da fase F1 antes do planejamento/,
    added: /D é incluída no estado pending; precisa de discussão da fase F1 antes do planejamento/,
    wrong: /[AB] mantém o estado (?:running|reviewing); precisa de nova discussão|D mantém o estado|sync-plan effect/,
  }
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor-a')
  f.ok('start', 'B', '--agent', 'executor-b')
  f.ok('review', 'B', '--agent', 'reviewer-b')
  assert.deepEqual(['A', 'B'].map(id => f.state().tasks[id].state), ['running', 'reviewing'])
  f.plan.description = 'An external base is now part of the contract'
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The engine refuses the phase discussion while a target executes, so active tasks are told to pause first.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, text.phase)
    assert.match(output, text.active('A', 'running'))
    assert.match(output, text.active('B', 'reviewing'))
    assert.match(output, text.pending)
    assert.match(output, text.added)
    assert.doesNotMatch(output, text.wrong)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  // Each suggested command is accepted by the engine in the order the guidance gives.
  f.rejects(lang === 'en' ? /A is running and needs updated planning/ : /A está em running e precisa de planejamento atualizado/, 'begin-phase-discussion', 'F1')
  f.ok('pause-replanning', 'A', '--reason', 'The contract changed')
  f.ok('pause-replanning', 'B', '--reason', 'The contract changed')
  f.ok('begin-discussion', 'A')
  f.ok('begin-discussion', 'B')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets.sort(), ['C', 'D'])
})

test('invalidation effects point individually planned tasks to their own discussion and phase-planned tasks to the phase', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Paused for a revised plan' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(f.state().tasks.B.taskPlan.phaseId, 'F1')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('pause-replanning', 'A', '--reason', 'The contract needs a revised plan')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // A task paused for replanning leaves the phase round and resumes through its own discussion;
  // a task whose plan came from the invalidated phase discussion needs that discussion again.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, /A keeps state blocked; it plans on its own, not in phase F1; next: begin-discussion A/)
    assert.doesNotMatch(output, /A keeps state blocked; (?:once unblocked, )?needs a new discussion of phase F1/)
    assert.match(output, /B keeps state pending; needs a new discussion of phase F1 before planning/)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  // The guidance matches what the engine accepts for each task.
  f.ok('begin-discussion', 'A')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['B'])
})

test('an individually planned task under an external block is told to unblock before its own discussion', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Waiting for an external base' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const current = f.state()
  current.tasks.A.individualPlanning = true
  f.save(current)
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The engine refuses begin-discussion while the external block lasts, so the guidance names the unblock first.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, /A keeps state blocked; it plans on its own, not in phase F1; next: unblock A; then begin-discussion A/)
    assert.doesNotMatch(output, /A keeps state blocked; it plans on its own, not in phase F1; next: begin-discussion A/)
    assert.doesNotMatch(output, /A keeps state blocked; (?:once unblocked, )?needs a new discussion of phase F1/)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(/Use unblock before discussing/, 'begin-discussion', 'A')
  f.ok('unblock', 'A')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) for (const authorized of [true, false]) test(`a failed individually planned task is told to retry before its own discussion (${lang}, ${authorized ? 'authorization revoked' : 'no authorization to revoke'})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Failed after a block' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = lang === 'en' ? {
    reauthorize: /A keeps state failed; it plans on its own, not in phase F1; next: the user authorizes A again with authorize --scope tasks:A --confirmed-by-user; then retry A --confirmed-by-user; then begin-discussion A/,
    retry: /A keeps state failed; it plans on its own, not in phase F1; next: retry A; then begin-discussion A/,
    direct: /A keeps state failed; it plans on its own, not in phase F1; next: begin-discussion A/,
    refused: /A must be ready for discussion or require fresh planning/,
    unauthorized: /A has no execution authorization/,
  } : {
    reauthorize: /A mantém o estado failed; ela planeja individualmente, fora da fase F1; próximos passos: o usuário autoriza A de novo com authorize --scope tasks:A --confirmed-by-user; depois retry A --confirmed-by-user; depois begin-discussion A/,
    retry: /A mantém o estado failed; ela planeja individualmente, fora da fase F1; próximos passos: retry A; depois begin-discussion A/,
    direct: /A mantém o estado failed; ela planeja individualmente, fora da fase F1; próximos passos: begin-discussion A/,
    refused: /A deve estar pronta para discussão ou exigir novo planejamento/,
    unauthorized: /A não tem autorização de execução/,
  }
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor')
  // Blocking a running task moves it to individual planning; it then fails after the unblock.
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.ok('unblock', 'A', '--confirmed-by-user')
  f.ok('fail', 'A', '--reason', 'The external base changed')
  assert.equal(f.state().tasks.A.state, 'failed')
  assert.equal(f.state().tasks.A.individualPlanning, true)
  if (!authorized) {
    // A task without an authorization record has nothing for the sync to revoke, so retry needs no new authorization.
    const current = f.state()
    delete current.tasks.A.executionAuthorization
    delete current.tasks.A.authorizationHistory
    f.save(current)
  }
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The engine refuses begin-discussion on a failed task, so the guidance names the retry first;
  // when this sync revokes the authorization of the task, the retry also needs a new authorization.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    if (authorized) {
      assert.match(output, text.reauthorize)
      assert.doesNotMatch(output, text.retry)
    } else {
      assert.match(output, text.retry)
      assert.doesNotMatch(output, text.reauthorize)
    }
    assert.doesNotMatch(output, text.direct)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(text.refused, 'begin-discussion', 'A')
  // Following the printed line literally is accepted by the engine.
  if (authorized) {
    f.rejects(text.unauthorized, 'retry', 'A', '--confirmed-by-user')
    f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
    f.ok('retry', 'A', '--confirmed-by-user')
  } else f.ok('retry', 'A')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`individually planned tasks are told to wait for open dependencies before their own discussion (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Paused for a revised plan' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = lang === 'en' ? {
    waiting: /A keeps state blocked; it plans on its own, not in phase F1; next: wait until D are done or skipped; then begin-discussion A/,
    direct: /A keeps state blocked; it plans on its own, not in phase F1; next: begin-discussion A/,
    refused: /A still waiting on: D/,
  } : {
    waiting: /A mantém o estado blocked; ela planeja individualmente, fora da fase F1; próximos passos: aguarde até que D estejam concluídas ou puladas; depois begin-discussion A/,
    direct: /A mantém o estado blocked; ela planeja individualmente, fora da fase F1; próximos passos: begin-discussion A/,
    refused: /A ainda depende de: D/,
  }
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('pause-replanning', 'A', '--reason', 'The contract needs a revised plan')
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  f.plan.tasks.find(task => task.id === 'A').deps = ['D']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const before = JSON.stringify(f.state()), events = f.events()
  // The engine refuses begin-discussion while a dependency is open, so the guidance names it.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, text.waiting)
    assert.doesNotMatch(output, text.direct)
  }
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(text.refused, 'begin-discussion', 'A')
  // Following the printed line literally is accepted once the dependency is skipped.
  f.ok('skip', 'D', '--reason', 'The delivery is no longer needed')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) for (const revoked of [false, true]) test(`a failed individually planned task under manual authorization is told to confirm the retry (${lang}, ${revoked ? 'authorization revoked' : 'authorization kept'})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Failed after a block' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = lang === 'en' ? {
    line: revoked
      ? /A keeps state failed; it plans on its own, not in phase F1; next: the user authorizes A again with authorize --scope tasks:A --confirmed-by-user; then retry A --confirmed-by-user; then begin-discussion A/
      : /A keeps state failed; it plans on its own, not in phase F1; next: retry A --confirmed-by-user; then begin-discussion A/,
    unconfirmed: /retry A; then/,
  } : {
    line: revoked
      ? /A mantém o estado failed; ela planeja individualmente, fora da fase F1; próximos passos: o usuário autoriza A de novo com authorize --scope tasks:A --confirmed-by-user; depois retry A --confirmed-by-user; depois begin-discussion A/
      : /A mantém o estado failed; ela planeja individualmente, fora da fase F1; próximos passos: retry A --confirmed-by-user; depois begin-discussion A/,
    unconfirmed: /retry A; depois/,
  }
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor', '--confirmed-by-user')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.ok('unblock', 'A', '--confirmed-by-user')
  f.ok('fail', 'A', '--reason', 'The external base changed')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  if (!revoked) {
    // After an earlier description change the user authorized A again in manual mode and the phase was discussed again;
    // a later change to another task invalidates that discussion without touching the authorization of A.
    f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
    f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
    f.ok('begin-phase-discussion', 'F1')
    f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
    f.plan.tasks.find(task => task.id === 'B').title = 'Planned with the phase, renamed'
    writeFileSync(f.planPath, JSON.stringify(f.plan))
  }
  const before = JSON.stringify(f.state()), events = f.events()
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, text.line)
    assert.doesNotMatch(output, text.unconfirmed)
  }
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.equal(f.state().tasks.A.executionAuthorization?.mode, revoked ? undefined : 'manual')
  // Following the printed line literally is accepted; the manual authorization refuses the retry without confirmation.
  if (revoked) f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
  f.rejects(/--confirmed-by-user/, 'retry', 'A')
  f.ok('retry', 'A', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`the phase line is omitted when pausing the active tasks leaves the phase nothing to discuss (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Running' }, { id: 'B', phase: 'F1', title: 'Dropped' }], { lang })
  const text = lang === 'en' ? {
    phase: /phase F1 needs a new discussion/,
    active: /A keeps state running; it plans on its own, not in phase F1; next: pause-replanning A --reason <reason>; then begin-discussion A/,
    empty: /F1 has no nonterminal tasks to discuss/,
  } : {
    phase: /a fase F1 precisa de nova discussão/,
    active: /A mantém o estado running; ela planeja individualmente, fora da fase F1; próximos passos: pause-replanning A --reason <motivo>; depois begin-discussion A/,
    empty: /F1 (?:has no nonterminal tasks to discuss|não tem tarefas não terminais para discutir)/,
  }
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('skip', 'B', '--reason', 'The delivery is no longer needed')
  f.ok('start', 'A', '--agent', 'executor')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const before = JSON.stringify(f.state()), events = f.events()
  // Once A is paused it plans on its own, so the phase would have no task left to discuss.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.doesNotMatch(output, text.phase)
    assert.match(output, text.active)
  }
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('pause-replanning', 'A', '--reason', 'The contract changed')
  f.rejects(text.empty, 'begin-phase-discussion', 'F1')
  f.ok('begin-discussion', 'A')
})

const effectText = lang => lang === 'en'
  ? { own: (id, state, phase) => `${id} keeps state ${state}; it plans on its own, not in phase ${phase}; next: `, then: '; then ',
    authorize: id => `the user authorizes ${id} again with authorize --scope tasks:${id} --confirmed-by-user`,
    pause: id => `pause-replanning ${id} --reason <reason>`, phase: phase => `phase ${phase} needs a new discussion; next: `,
    paused: list => `once ${list} are paused as their lines above say`, resume: 'sync-plan effect: run resume-run once before the steps below',
    blockers: (phase, list) => `wait until the dependencies of phase ${phase} in ${list} are done or skipped`,
    cap: (command, cap) => `${command} only if the user decides on another attempt beyond the cap of ${cap}` }
  : { own: (id, state, phase) => `${id} mantém o estado ${state}; ela planeja individualmente, fora da fase ${phase}; próximos passos: `, then: '; depois ',
    authorize: id => `o usuário autoriza ${id} de novo com authorize --scope tasks:${id} --confirmed-by-user`,
    pause: id => `pause-replanning ${id} --reason <motivo>`, phase: phase => `a fase ${phase} precisa de nova discussão; próximos passos: `,
    paused: list => `quando ${list} estiverem pausadas conforme as linhas acima`, resume: 'efeito do sync-plan: rode resume-run uma vez antes dos passos abaixo',
    blockers: (phase, list) => `aguarde até que as dependências da fase ${phase} em ${list} estejam concluídas ou puladas`,
    cap: (command, cap) => `${command}, somente se o usuário decidir por mais uma tentativa além do limite de ${cap}` }
const effectLine = (prefix, text, steps) => prefix + steps.join(text.then)

// The dry-run and the refusal show the same guidance and change neither state nor events.
function invalidationOutputs(f, ...extra) {
  const before = JSON.stringify(f.state()), events = f.events()
  const outputs = [f.ok('sync-plan', '--plan', f.planPath, '--dry-run', ...extra).stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath, ...extra).stdout]
  assert.equal(JSON.stringify(f.state()), before)
  assert.equal(f.events(), events)
  return outputs
}

for (const lang of ['en', 'pt-BR']) test(`a failed task under an external block is told to unblock and retry before its own discussion (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Failed, then blocked' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = effectText(lang)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('fail', 'A', '--reason', 'The external base changed')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // Unblock returns A to failed, so the guidance names the retry, and the new authorization it needs, before the discussion.
  const line = effectLine(text.own('A', 'blocked', 'F1'), text, ['unblock A', text.authorize('A'), 'retry A --confirmed-by-user', 'begin-discussion A'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('unblock', 'A')
  assert.equal(f.state().tasks.A.state, 'failed')
  f.rejects(lang === 'en' ? /A must be ready for discussion/ : /A deve estar pronta para discussão/, 'begin-discussion', 'A')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('retry', 'A', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`the phase line names the phases a remaining target still waits for (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Earlier phase' }, { id: 'C', phase: 'F2', title: 'Running' },
    { id: 'D', phase: 'F2', title: 'Gains a dependency on the earlier phase' }], { lang })
  const text = effectText(lang)
  f.ok('begin-phase-discussion', 'F2')
  f.ok('finish-phase-discussion', 'F2', '--context', f.discovery('F2'))
  f.ok('plan-phase', 'F2', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F2'); f.ok('finish-phase-planning', 'F2', '--plan-dir', f.plans)
  f.ok('start', 'C', '--agent', 'executor')
  f.plan.description = 'An external base is now part of the contract'
  f.plan.tasks.find(task => task.id === 'D').deps = ['A']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The engine keeps the approved phase order, so the phase discussion also waits for the dependency in F1.
  const line = effectLine(text.phase('F2'), text, [text.paused('C'), text.blockers('F2', 'F1'), 'begin-phase-discussion F2'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('pause-replanning', 'C', '--reason', 'The contract changed')
  f.rejects(/F2 (?:waits for external dependencies|aguarda dependências externas): F1/, 'begin-phase-discussion', 'F2')
  f.ok('skip', 'A', '--reason', 'The earlier delivery is no longer needed')
  f.ok('begin-phase-discussion', 'F2')
  assert.deepEqual(f.state().phaseWorkflows.F2.discussionAttempts.at(-1).targets, ['D'])
})

for (const lang of ['en', 'pt-BR']) test(`a failed task at its attempt cap is told that retry needs the user's decision (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'One attempt allowed', maxAttempts: 1 }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = effectText(lang)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.ok('unblock', 'A', '--confirmed-by-user')
  f.ok('fail', 'A', '--reason', 'The external base changed')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The attempt cap stops repeated failures; only the user decides on another attempt.
  const line = effectLine(text.own('A', 'failed', 'F1'), text, [text.authorize('A'), text.cap('retry A --force --confirmed-by-user', 1), 'begin-discussion A'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.rejects(/--force/, 'retry', 'A', '--confirmed-by-user')
  f.ok('retry', 'A', '--force', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`removing a task while the description changes still lists the invalidation effects (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Kept' }, { id: 'X', phase: 'F1', title: 'Removed' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.plan.tasks = f.plan.tasks.filter(task => task.id !== 'X')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // A planning round that targeted the removed task must not stop the person from seeing the effects.
  const line = lang === 'en' ? 'A keeps state pending; needs a new discussion of phase F1 before planning'
    : 'A mantém o estado pending; precisa de nova discussão da fase F1 antes do planejamento'
  for (const output of invalidationOutputs(f, '--remove', 'X', '--reason', 'The delivery is no longer needed')) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation', '--remove', 'X', '--reason', 'The delivery is no longer needed')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['A'])
})

// Planned phase with A failed after a block, so A plans on its own and the description change revokes its authorization.
function failedIndividualFixture(t, lang, tasks = []) {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Failed after a block' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }, ...tasks], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.ok('unblock', 'A', '--confirmed-by-user')
  f.ok('fail', 'A', '--reason', 'The external base changed')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  return f
}

for (const lang of ['en', 'pt-BR']) test(`deferred tasks are told to unblock and then follow their own or the phase discussion (${lang})`, t => {
  const f = failedIndividualFixture(t, lang)
  const text = effectText(lang)
  // Deferring keeps the task out of execution; unblock restores its state and whether it plans on its own.
  f.ok('defer', 'A', '--reason', 'Not needed in this release')
  f.ok('defer', 'B', '--reason', 'Not needed in this release')
  const line = effectLine(text.own('A', 'blocked', 'F1'), text, ['unblock A', text.authorize('A'), 'retry A --confirmed-by-user', 'begin-discussion A'])
  const phaseLine = lang === 'en' ? 'B keeps state blocked; once unblocked, needs a new discussion of phase F1 before planning'
    : 'B mantém o estado blocked; depois do desbloqueio, precisa de nova discussão da fase F1 antes do planejamento'
  for (const output of invalidationOutputs(f)) {
    assert.ok(output.includes(line), output)
    assert.ok(output.includes(phaseLine), output)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('unblock', 'A')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('retry', 'A', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
  f.ok('unblock', 'B')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['B'])
})

for (const lang of ['en', 'pt-BR']) test(`a block with a question is told to unblock with the user's answer (${lang})`, t => {
  const f = failedIndividualFixture(t, lang)
  const text = effectText(lang)
  f.ok('block', 'A', '--reason', 'Needs a decision', '--question', 'Which external base should the task use?')
  const unblock = lang === 'en' ? 'unblock A --answer <answer from the user>' : 'unblock A --answer <resposta do usuário>'
  const line = effectLine(text.own('A', 'blocked', 'F1'), text, [unblock, text.authorize('A'), 'retry A --confirmed-by-user', 'begin-discussion A'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(/--answer/, 'unblock', 'A')
  f.ok('unblock', 'A', '--answer', 'The new external base')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('retry', 'A', '--confirmed-by-user')
  f.ok('begin-discussion', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`a paused run is told to resume once before the guided commands (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Running' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = effectText(lang)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('pause-run', '--reason', 'Waiting for the release window')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // resume-run applies to every line, so it is printed once before them; the phase line follows the task lines
  // and does not repeat the pause each task line already names.
  const taskLine = effectLine(text.own('A', 'running', 'F1'), text, [text.pause('A'), 'begin-discussion A'])
  const phaseLine = effectLine(text.phase('F1'), text, [text.paused('A'), 'begin-phase-discussion F1'])
  for (const output of invalidationOutputs(f)) {
    const effects = output.split(/\r?\n/).filter(line => /sync-plan effect|efeito do sync-plan/.test(line)).join('\n')
    assert.equal(effects.split('resume-run').length - 1, 1, effects)
    assert.ok(effects.indexOf(text.resume) < effects.indexOf(taskLine) && effects.indexOf(taskLine) < effects.indexOf(phaseLine), effects)
    assert.equal(effects.split('pause-replanning A').length - 1, 1, effects)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(/Run is paused/, 'begin-phase-discussion', 'F1')
  // Following every line in order is accepted.
  f.ok('resume-run')
  f.ok('pause-replanning', 'A', '--reason', 'The contract changed')
  f.ok('begin-discussion', 'A')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['B'])
})

for (const lang of ['en', 'pt-BR']) test(`guidance across phases waits for an agent slot taken by a discussion it started (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Running in F1' }, { id: 'B', phase: 'F1', title: 'Planned with F1' },
    { id: 'C', phase: 'F2', title: 'Running in F2' }, { id: 'D', phase: 'F2', title: 'Planned with F2' }], { lang })
  const text = effectText(lang)
  for (const phase of ['F1', 'F2']) {
    f.ok('begin-phase-discussion', phase)
    f.ok('finish-phase-discussion', phase, '--context', f.discovery(phase))
    f.ok('plan-phase', phase, '--agent', 'planner', '--plan-dir', f.plans)
    f.writeArtifacts(phase); f.ok('finish-phase-planning', phase, '--plan-dir', f.plans)
  }
  f.ok('start', 'A', '--agent', 'executor-a')
  f.ok('start', 'C', '--agent', 'executor-c')
  f.ok('pause-run', '--reason', 'Waiting for the release window')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The discussions started by the lines above take the three agent slots, so the last phase waits for the
  // earliest of them to end before its discussion is accepted.
  const wait = lang === 'en' ? 'wait until the discussion of A ends and frees an agent slot (3 agents busy (cap 3))'
    : 'aguarde até que a discussão de A termine e libere uma vaga de agente (3 agentes ocupados (limite 3))'
  const lines = [
    text.resume,
    effectLine(text.own('A', 'running', 'F1'), text, [text.pause('A'), 'begin-discussion A']),
    effectLine(text.phase('F1'), text, [text.paused('A'), 'begin-phase-discussion F1']),
    effectLine(text.own('C', 'running', 'F2'), text, [text.pause('C'), 'begin-discussion C']),
    effectLine(text.phase('F2'), text, [text.paused('C'), wait, 'begin-phase-discussion F2'])]
  for (const output of invalidationOutputs(f)) {
    const effects = output.split(/\r?\n/).filter(line => /sync-plan effect|efeito do sync-plan/.test(line)).join('\n')
    let at = -1
    for (const line of lines) {
      const next = effects.indexOf(line)
      assert.ok(next > at, `${line}\n---\n${effects}`)
      at = next
    }
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  // Following every line in order is accepted, including the wait for the discussion of A.
  f.ok('resume-run')
  f.ok('pause-replanning', 'A', '--reason', 'The contract changed')
  f.ok('begin-discussion', 'A')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('pause-replanning', 'C', '--reason', 'The contract changed')
  f.ok('begin-discussion', 'C')
  f.rejects(/3 (?:agents busy \(cap|agentes ocupados \(limite) 3\)/, 'begin-phase-discussion', 'F2')
  const round = f.state().tasks.A.discussionAttempts.at(-1)
  const context = JSON.parse(readFileSync(f.discovery('F1'), 'utf8'))
  Object.assign(context, { roundId: round.roundId, nonce: round.nonce, executionBoundary: { deferredToExecutor: ['A'], prematureTaskWork: [] } })
  context.questions[0].roundId = round.roundId
  if (round.confirmsContract) context.questions[0].confirmsContract = round.confirmsContract
  else delete context.questions[0].confirmsContract
  const contextPath = join(f.root, 'discovery-A.json')
  writeFileSync(contextPath, JSON.stringify(context))
  f.ok('finish-discussion', 'A', '--context', contextPath)
  f.ok('begin-phase-discussion', 'F2')
  assert.deepEqual(f.state().phaseWorkflows.F2.discussionAttempts.at(-1).targets, ['D'])
})

const effectLines = output => output.split(/\r?\n/).filter(line => /sync-plan effect|efeito do sync-plan/.test(line))
const lineSteps = line => line.replace(/^.*?(?:next|próximos passos): /, '').split(/; (?:then|depois) /)

for (const lang of ['en', 'pt-BR']) test(`resuming blocked planning waits for a free agent slot before unblock (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Blocked while planning on its own' }, { id: 'B', phase: 'F1', title: 'Running in the only slot' }], { lang })
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor-a')
  f.ok('pause-replanning', 'A', '--reason', 'The contract needs a revised plan')
  f.ok('begin-discussion', 'A')
  const round = f.state().tasks.A.discussionAttempts.at(-1)
  const context = JSON.parse(readFileSync(f.discovery('F1'), 'utf8'))
  Object.assign(context, { roundId: round.roundId, nonce: round.nonce, executionBoundary: { deferredToExecutor: ['A'], prematureTaskWork: [] } })
  context.questions[0].roundId = round.roundId
  if (round.confirmsContract) context.questions[0].confirmsContract = round.confirmsContract
  else delete context.questions[0].confirmsContract
  const contextPath = join(f.root, 'discovery-A.json')
  writeFileSync(contextPath, JSON.stringify(context))
  f.ok('finish-discussion', 'A', '--context', contextPath)
  f.ok('plan-task', 'A', '--agent', 'planner-a')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.ok('set-agent-limit', '--max', '1', '--actor', 'user', '--confirmed-by-user')
  f.ok('start', 'B', '--agent', 'executor-b')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // Unblock resumes planning with the original planner, which the engine accepts only when an agent slot is free.
  const wait = lang === 'en' ? 'wait until an agent slot is available (1 agents busy (cap 1))'
    : 'aguarde até haver vaga de agente (1 agentes ocupados (limite 1))'
  for (const output of invalidationOutputs(f)) {
    const steps = lineSteps(effectLines(output).find(item => /: A /.test(item)) ?? '')
    assert.ok(steps.indexOf(wait) > -1 && steps.indexOf(wait) < steps.indexOf('unblock A'), effectLines(output).join('\n'))
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(/1 (?:agents busy \(cap|agentes ocupados \(limite) 1\)/, 'unblock', 'A')
  f.ok('pause-replanning', 'B', '--reason', 'The contract changed')
  f.ok('unblock', 'A')
  assert.equal(f.state().tasks.A.state, 'planning')
})

for (const lang of ['en', 'pt-BR']) test(`a later phase waits for an earlier phase discussion to free its agent slot (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Planned with F1' },
    { id: 'C', phase: 'F2', title: 'Running in F2' }, { id: 'D', phase: 'F2', title: 'Planned with F2' }], { lang })
  const text = effectText(lang)
  for (const phase of ['F1', 'F2']) {
    f.ok('begin-phase-discussion', phase)
    f.ok('finish-phase-discussion', phase, '--context', f.discovery(phase))
    f.ok('plan-phase', phase, '--agent', 'planner', '--plan-dir', f.plans)
    f.writeArtifacts(phase); f.ok('finish-phase-planning', phase, '--plan-dir', f.plans)
  }
  f.ok('set-agent-limit', '--max', '2', '--actor', 'user', '--confirmed-by-user')
  f.ok('start', 'C', '--agent', 'executor-c')
  f.plan.description = 'An external base is now part of the contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // The new F1 discussion and the discussion of C take both slots, so F2 waits for the F1 discussion to end.
  const wait = lang === 'en' ? 'wait until the discussion of phase F1 ends and frees an agent slot (2 agents busy (cap 2))'
    : 'aguarde até que a discussão de fase F1 termine e libere uma vaga de agente (2 agentes ocupados (limite 2))'
  const line = effectLine(text.phase('F2'), text, [text.paused('C'), wait, 'begin-phase-discussion F2'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), effectLines(output).join('\n'))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('pause-replanning', 'C', '--reason', 'The contract changed')
  f.ok('begin-discussion', 'C')
  f.rejects(/2 (?:agents busy \(cap|agentes ocupados \(limite) 2\)/, 'begin-phase-discussion', 'F2')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('begin-phase-discussion', 'F2')
  assert.deepEqual(f.state().phaseWorkflows.F2.discussionAttempts.at(-1).targets, ['D'])
})

for (const lang of ['en', 'pt-BR']) test(`a task blocked while planning on its own waits for its dependencies before unblock (${lang})`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Planned on its own' }, { id: 'B', phase: 'F1', title: 'Planned with the phase' }], { lang })
  const text = effectText(lang)
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor')
  f.ok('pause-replanning', 'A', '--reason', 'The contract needs a revised plan')
  f.ok('begin-discussion', 'A')
  const round = f.state().tasks.A.discussionAttempts.at(-1)
  const context = JSON.parse(readFileSync(f.discovery('F1'), 'utf8'))
  Object.assign(context, { roundId: round.roundId, nonce: round.nonce, executionBoundary: { deferredToExecutor: ['A'], prematureTaskWork: [] } })
  context.questions[0].roundId = round.roundId
  if (round.confirmsContract) context.questions[0].confirmsContract = round.confirmsContract
  else delete context.questions[0].confirmsContract
  const contextPath = join(f.root, 'discovery-A.json')
  writeFileSync(contextPath, JSON.stringify(context))
  f.ok('finish-discussion', 'A', '--context', contextPath)
  f.ok('plan-task', 'A', '--agent', 'planner')
  f.ok('block', 'A', '--reason', 'Waiting for the external base')
  f.plan.description = 'An external base is now part of the contract'
  f.plan.tasks.find(task => task.id === 'A').deps = ['B']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // Unblock resumes planning with the original planner, which the engine accepts only once the dependencies are done.
  const wait = lang === 'en' ? 'wait until B are done or skipped' : 'aguarde até que B estejam concluídas ou puladas'
  const line = effectLine(text.own('A', 'blocked', 'F1'), text, [wait, 'unblock A', 'begin-discussion A'])
  for (const output of invalidationOutputs(f)) assert.ok(output.includes(line), output)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.rejects(/A (?:still waiting on|ainda depende de): B/, 'unblock', 'A')
  f.ok('skip', 'B', '--reason', 'The delivery is no longer needed')
  f.ok('unblock', 'A')
  f.ok('begin-discussion', 'A')
})

test('adding a task to a planned phase keeps current task plans and sends only the new task to the phase discussion', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Planned' }, { id: 'B', phase: 'F1', title: 'Planned too' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1'); f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  // Tasks whose plan stays current are not sent back to the phase discussion.
  for (const output of [f.ok('sync-plan', '--plan', f.planPath, '--dry-run').stdout,
    f.rejects(/--confirm-invalidation/, 'sync-plan', '--plan', f.planPath).stdout]) {
    assert.match(output, /A keeps state pending; its current task plan remains valid/)
    assert.match(output, /B keeps state pending; its current task plan remains valid/)
    assert.match(output, /D is added in state pending; needs a discussion of phase F1 before planning/)
  }
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['D'])
})

test('a phase without a completed discussion lists no task effects', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original' }])
  f.plan.tasks.push({ id: 'D', phase: 'F1', title: 'Added later', summary: 'A new delivery joins the phase.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  assert.doesNotMatch(f.ok('sync-plan', '--plan', f.planPath).stdout, /completed work is not reopened|needs a new discussion of phase/)
})

test('rodada importada com contexto obsoleto não pode ser redisparada nem substituir histórico', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  const state = f.state()
  state.phaseWorkflows.F1.planningAttempts.at(-1).context = 'contexto de uma versão anterior'
  f.save(state)
  const before = f.state(), events = f.events()
  f.rejects(/stale open planning round/, 'plan-phase', 'F1', '--agent', 'planejador')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  assert.equal(f.state().tasks.A.taskPlan, undefined)
})

test('stale phase planning is superseded before a fresh discussion without partial plans', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Original contract' },
    { id: 'B', phase: 'F2', title: 'Independent phase' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const firstDispatch = f.ok('plan-phase', 'F1', '--agent', 'released-planner')
  assert.equal(printedPhasePlanFragments(firstDispatch.stdout)[0][1].phaseBinding.plannerRound, 1)
  f.writeArtifacts('F1')

  const currentState = readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8')
  f.rejects(/currently planning/, 'begin-phase-discussion', 'F1')
  assert.equal(readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8'), currentState)
  assert.equal(f.state().phaseWorkflows.F1.planningAttempts.at(-1).endedAt, undefined)

  f.plan.tasks[0].title = 'Materially changed contract'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  const staleState = readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8')
  const staleEvents = f.events()
  f.rejects(/planning is stale/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(readFileSync(join(f.root, '.specs/graph/phase-negative/state.json'), 'utf8'), staleState)
  assert.equal(f.events(), staleEvents)
  assert.equal(f.state().tasks.A.taskPlan, undefined)
  assert.deepEqual(f.state().tasks.A.planningHistory, [])

  f.ok('begin-phase-discussion', 'F1')
  const recovered = f.state()
  assert.equal(recovered.phaseWorkflows.F1.state, 'discussing')
  assert.equal(recovered.phaseWorkflows.F1.planner, null)
  assert.equal(recovered.phaseWorkflows.F1.planningAttempts[0].result, 'superseded')
  assert.ok(recovered.phaseWorkflows.F1.planningAttempts[0].endedAt)
  assert.equal(recovered.phaseWorkflows.F1.discussionAttempts.length, 2)
  assert.deepEqual(recovered.phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['A'])
  assert.equal(recovered.tasks.A.taskPlan, undefined)
  assert.deepEqual(recovered.tasks.A.planningHistory, [])

  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const resumedDispatch = f.ok('plan-phase', 'F1', '--agent', 'released-planner')
  const resumed = printedPhasePlanFragments(resumedDispatch.stdout)
  assert.equal(f.state().phaseWorkflows.F1.planningAttempts.at(-1).n, 2)
  assert.equal(resumed[0][1].phaseBinding.plannerRound, 2)
  assert.equal(resumed[0][1].phaseBinding.discussionRoundId, f.state().phaseWorkflows.F1.discussionAttempts.at(-1).roundId)
})

test('sync-plan adding a phase member makes the previous discussion stale without invalidating current plans', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Already planned' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const firstDispatch = f.ok('plan-phase', 'F1', '--agent', 'first-planner')
  assert.equal(printedPhasePlanFragments(firstDispatch.stdout)[0][1].phaseBinding.plannerRound, 1)
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const existingPlan = structuredClone(f.state().tasks.A.taskPlan)

  f.plan.tasks.push({ id: 'B', phase: 'F1', title: 'Added later', summary: 'Verify the newly approved delivery without reopening completed work.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')

  let derived = JSON.parse(f.ok('graph').stdout).derived
  assert.equal(derived.A.effective, 'ready')
  assert.equal(derived.B.effective, 'ready_for_discussion')
  assert.deepEqual(f.state().tasks.A.taskPlan, existingPlan)
  f.rejects(/completed current phase discussion/, 'plan-phase', 'F1', '--agent', 'stale-planner')

  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['B'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  derived = JSON.parse(f.ok('graph').stdout).derived
  assert.equal(derived.B.effective, 'ready_to_plan')
  const secondDispatch = f.ok('plan-phase', 'F1', '--agent', 'second-planner')
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['B'])
  const secondFragment = printedPhasePlanFragments(secondDispatch.stdout)[0]
  assert.equal(secondFragment[0], 'B')
  assert.equal(secondFragment[1].phaseBinding.plannerRound, 2)
  assert.equal(secondFragment[1].phaseBinding.discussionRoundId, f.state().phaseWorkflows.F1.discussionAttempts.at(-1).roundId)
  assert.deepEqual(f.state().tasks.A.taskPlan, existingPlan)
})

test('sync-plan during an open phase discussion can supersede and reopen the stale round', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original homologation contract' }])
  f.ok('begin-phase-discussion', 'F1')
  const first = f.state().phaseWorkflows.F1.discussionAttempts.at(-1)
  f.plan.tasks[0].title = 'Homologation correction requested by the area'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  f.ok('begin-phase-discussion', 'F1')
  const phase = f.state().phaseWorkflows.F1
  assert.equal(phase.discussionAttempts.length, 2)
  assert.equal(phase.discussionAttempts[0].roundId, first.roundId)
  assert.equal(phase.discussionAttempts[0].result, 'superseded')
  assert.ok(phase.discussionAttempts[0].endedAt)
  assert.notEqual(phase.discussionAttempts[1].roundId, first.roundId)
  assert.deepEqual(phase.discussionAttempts[1].targets, ['A'])
})

test('sync-plan adding a phase member rejects an open plan batch atomically and reopens complete coverage', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original member' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'first-planner')
  f.writeArtifacts('F1')

  f.plan.tasks.push({ id: 'B', phase: 'F1', title: 'Added while planning', summary: 'Verify the approved additional delivery in the revised phase plan.', validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8'), events = f.events()
  f.rejects(/planning is stale/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(f.events(), events)
  assert.equal(f.state().tasks.A.taskPlan, undefined)
  assert.equal(f.state().tasks.B.taskPlan, undefined)
  assert.deepEqual(f.state().tasks.A.planningHistory, [])
  assert.deepEqual(f.state().tasks.B.planningHistory, [])

  f.ok('begin-phase-discussion', 'F1')
  const reopened = f.state()
  assert.equal(reopened.phaseWorkflows.F1.planningAttempts[0].result, 'superseded')
  assert.ok(reopened.phaseWorkflows.F1.planningAttempts[0].endedAt)
  assert.equal(reopened.phaseWorkflows.F1.planner, null)
  assert.deepEqual(reopened.phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['A', 'B'])
})

test('legacy phase adoption refuses an open task workflow anywhere without mutation', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Adoption target' },
    { id: 'B', phase: 'F2', title: 'Open task discussion' },
  ], { planningMode: 'task' })
  f.ok('begin-discussion', 'B')
  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const before = readFileSync(statePath, 'utf8'), events = f.events()
  f.rejects(/open task discussion or planning.*B/, 'begin-phase-discussion', 'F1', '--adopt-legacy')
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(f.events(), events)
})

test('legacy phase adoption waits for external dependencies without mutating another phase', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First phase task' },
    { id: 'B', phase: 'F2', title: 'Second phase task', deps: ['A'] },
  ], { planningMode: 'task' })

  f.rejects(/F2 waits for external dependencies: F1/, 'begin-phase-discussion', 'F2', '--adopt-legacy')
  f.ok('begin-phase-discussion', 'F1', '--adopt-legacy')
  const initialSecond = JSON.parse(f.ok('graph').stdout).derived.B
  assert.equal(initialSecond.effective, 'pending')
  assert.deepEqual(initialSecond.planningBlockedBy, ['F1'])
  let current = f.state()
  assert.equal(current.plan.planningMode, 'phase')
  assert.equal(current.phaseWorkflows.F1.adoptedLegacy, true)
  assert.equal(current.phaseWorkflows.F2.adoptedLegacy, undefined)
  const unadopted = JSON.parse(f.ok('graph').stdout).derived.B
  assert.equal(unadopted.effective, 'pending')
  assert.equal(unadopted.planningStatus, 'awaiting_phase_adoption')
  f.rejects(/completed current planning/, 'start', 'B', '--agent', 'too-early')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-f1')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'A', '--agent', 'executor-f1')
  f.ok('review', 'A', '--agent', 'reviewer-f1')
  f.ok('validate', 'A', '--ok', '--evidence', 'first phase independently validated', '--cwd', f.project)
  f.ok('done', 'A')

  const statePath = join(f.root, '.specs/graph/phase-negative/state.json')
  const beforeMissingOptIn = readFileSync(statePath, 'utf8'), eventsBeforeOptIn = f.events()
  f.rejects(/--adopt-legacy/, 'begin-phase-discussion', 'F2')
  assert.equal(readFileSync(statePath, 'utf8'), beforeMissingOptIn)
  assert.equal(f.events(), eventsBeforeOptIn)

  current = f.state()
  current.tasks.B.state = 'running'
  current.tasks.B.attempts = [{ n: 1, agent: 'legacy-executor', startedAt: new Date().toISOString() }]
  f.save(current)
  const unsafe = readFileSync(statePath, 'utf8'), unsafeEvents = f.events()
  f.rejects(/unsafe for: B/, 'begin-phase-discussion', 'F2', '--adopt-legacy')
  assert.equal(readFileSync(statePath, 'utf8'), unsafe)
  assert.equal(f.events(), unsafeEvents)

  current.tasks.B.state = 'pending'
  current.tasks.B.attempts = []
  f.save(current)
  f.ok('begin-phase-discussion', 'F2', '--adopt-legacy')
  current = f.state()
  assert.equal(current.phaseWorkflows.F1.adoptedLegacy, true)
  assert.equal(current.phaseWorkflows.F2.adoptedLegacy, true)
  assert.deepEqual(current.phaseWorkflows.F2.discussionAttempts.at(-1).targets, ['B'])
  f.ok('finish-phase-discussion', 'F2', '--context', f.discovery('F2'))
  f.ok('plan-phase', 'F2', '--agent', 'planner-f2')
  f.writeArtifacts('F2')
  f.ok('finish-phase-planning', 'F2', '--plan-dir', f.plans)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'done')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.planningStatus, undefined)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.B.effective, 'ready')
})

test('selective plan-defect replanning keeps sibling phase plans current', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'Stable sibling' },
    { id: 'C', phase: 'F1', title: 'Defective plan' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-1')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const siblingPlan = structuredClone(f.state().tasks.A.taskPlan)
  f.ok('start', 'C', '--agent', 'executor')
  f.ok('review', 'C', '--agent', 'reviewer')
  f.ok('fail', 'C', '--reason', 'The C plan omitted a required branch', '--plan-defect')
  f.ok('retry', 'C')
  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['C'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-2')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.deepEqual(f.state().tasks.A.taskPlan, siblingPlan)
  const projection = JSON.parse(f.ok('graph').stdout)
  assert.equal(projection.derived.A.effective, 'ready')
  assert.equal(projection.phaseWorkflows.F1.discussionAttempts[0].discovery, undefined)
  const server = readFileSync(new URL('../scripts/serve.mjs', import.meta.url), 'utf8')
  const helpers = server.slice(server.indexOf('function phaseTargets('), server.indexOf('function json('))
  const serverDerive = new Function('validation', 'readiness', 'isReadyForReview', 'currentStageSkips', 'state', `
    const { discoveryDigest, hasCurrentTaskPlan, phasePlanningContext, planningContext, usesCurrentPlanning, currentPlanningSkip } = validation;
    const { executionReadiness, isExternalBlock } = readiness;
    ${helpers}
    return derive(state);
  `)
  const hydrated = hydrateDiscoveries(f.state(), join(f.root, '.specs/graph/phase-negative'))
  const derived = serverDerive(validationRuntime, readinessRuntime, isReadyForReview, currentStageSkips, hydrated)
  const response = JSON.parse(JSON.stringify({ ...hydrated, derived }))
  assert.equal(response.phaseWorkflows.F1.discussionAttempts[0].discovery, undefined)
  assert.equal(response.derived.A.effective, 'ready', 'o servidor calcula prontidão antes da serialização compacta')
  assert.deepEqual(response.derived.A.executionReadiness, projection.derived.A.executionReadiness)
  const changedPlan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  changedPlan.tasks.find(task => task.id === 'C').title = 'Contrato atualizado'
  writeFileSync(f.planPath, JSON.stringify(changedPlan))
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.ok(f.state().phaseWorkflows.F1.contractConfirmationRequired,
    'a cópia anterior preserva planos irmãos históricos para detectar a discussão invalidada')
})

test('a fresh material phase discussion invalidates and replans every targeted current plan', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First current plan' },
    { id: 'B', phase: 'F1', title: 'Second current plan' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner-1')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  const first = f.state()

  f.ok('begin-phase-discussion', 'F1')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['A', 'B'])
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  let current = f.state()
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready_to_plan')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.B.effective, 'ready_to_plan')
  f.ok('plan-phase', 'F1', '--agent', 'planner-2')
  assert.deepEqual(f.state().phaseWorkflows.F1.planningAttempts.at(-1).targets, ['A', 'B'])
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  current = f.state()
  assert.equal(current.tasks.A.planningHistory.length, first.tasks.A.planningHistory.length + 1)
  assert.equal(current.tasks.B.planningHistory.length, first.tasks.B.planningHistory.length + 1)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.B.effective, 'ready')
})

test('plan and phase identifiers cannot escape the phase artifact directory', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Safe' }])
  f.plan.tasks[0].id = 'x/../../outside'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.rejects(/invalid task id/, 'sync-plan', '--plan', f.planPath)
  f.plan.tasks[0].id = 'A'; f.plan.phases[0].id = '../outside'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.rejects(/invalid phase id/, 'sync-plan', '--plan', f.planPath)
})

test('one phase discussion plans every member atomically while the DAG binds later-phase evidence', t => {
  const home = mkdtempSync(join(tmpdir(), 'prumo-phase-planning-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), project = join(home, 'project'), plans = join(root, 'plans')
  mkdirSync(root); mkdirSync(project); mkdirSync(plans)
  writeFileSync(join(project, 'check.cjs'), "require('node:assert/strict').equal(1, 1)\n")
  const planPath = join(root, 'plan.json')
  const phasePlan = { name: 'Phase workflow', phases: [{ id: 'F1', title: 'Consumers' }, { id: 'F2', title: 'Producer' }], tasks: [
    { id: 'A', phase: 'F1', title: 'Earlier consumer', deps: ['B'], validation },
    { id: 'C', phase: 'F1', title: 'Independent member', validation },
    { id: 'B', phase: 'F2', title: 'Later producer', validation },
  ] }
  writeFileSync(planPath, JSON.stringify(phasePlan))
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: 'en' }
  const cli = (...args) => spawnSync(process.execPath, [engine, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true })
  const ok = (...args) => {
    if (args[0] === 'start' && !JSON.parse(readFileSync(join(root, '.specs/graph/phase/state.json'), 'utf8')).tasks[args[1]]?.executionAuthorization) {
      const authorization = cli('authorize', '--scope', `tasks:${args[1]}`, '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr)
    if (args[0] === 'init') {
      const authorization = cli('authorize', '--scope', 'run', '--confirmed-by-user')
      assert.equal(authorization.status, 0, authorization.stdout + authorization.stderr)
    }
    return result
  }
  const rejects = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern); return result }
  const statePath = join(root, '.specs/graph/phase/state.json')
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const discovery = phaseId => {
    const round = state().phaseWorkflows[phaseId].discussionAttempts.at(-1)
    const value = { research: [{ source: 'phase fixture', findings: 'Contracts and phase inputs inspected.' }],
      questions: [{ question: 'Keep task DAG authoritative?', answer: 'Yes.', channel: 'chat-fallback', round: 1, roundId: round.roundId }],
      coverage: { problem: 'Repeated task discussions.', affected: 'Graph users.', outcome: 'One phase discussion.', currentBehavior: 'Task scoped.',
        desiredBehavior: 'Phase scoped.', rules: 'DAG gates execution.', exceptions: 'Later inputs stay unresolved.', scope: phaseId, acceptance: 'Receipts bind inputs.' },
      decisions: [], deferred: [], executionBoundary: { deferredToExecutor: round.targets, prematureTaskWork: [] },
      closure: 'The phase contract is settled.', roundId: round.roundId, nonce: round.nonce }
    const path = join(root, `discovery-${phaseId}.json`); writeFileSync(path, JSON.stringify(value)); return path
  }
  const artifact = (task, binding, unresolvedInputs = []) => ({
    research: [{ source: 'phase fixture', findings: `${task} contract inspected.` }], decisions: [],
    steps: [`Deliver ${task} against its approved contract.`], verification: [{ criterion: 'delivery behavior passes', check: 1 }],
    openQuestions: [], phaseBinding: binding, unresolvedInputs,
  })
  const discussAndPlan = (phaseId, agent) => {
    ok('begin-phase-discussion', phaseId)
    ok('finish-phase-discussion', phaseId, '--context', discovery(phaseId))
    ok('plan-phase', phaseId, '--agent', agent)
    const current = state(), workflow = current.phaseWorkflows[phaseId], round = workflow.planningAttempts.at(-1)
    const binding = { phaseId, discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    for (const id of round.targets) {
      const unresolved = id === 'A' ? [{ task: 'B', phase: 'F2', requiredEvidence: 'validated producer output' }] : []
      writeFileSync(join(plans, `task-plan-${id}.json`), JSON.stringify(artifact(id, binding, unresolved)))
    }
    ok('finish-phase-planning', phaseId, '--plan-dir', plans)
  }

  const initialized = initializeLegacyPlanFixture(cli, planPath, root, 'phase')
  assert.equal(initialized.status, 0, initialized.stdout + initialized.stderr)
  ok('authorize', '--scope', 'run', '--confirmed-by-user')
  assert.equal(state().plan.planningMode, 'phase')
  const blocked = JSON.parse(ok('graph').stdout).derived
  assert.equal(blocked.A.effective, 'waiting')
  assert.equal(blocked.C.effective, 'waiting', 'one external dependency blocks the whole phase')
  assert.equal(blocked.B.effective, 'ready_for_discussion', 'phase numbering does not block a provider')
  rejects(/F1 waits for external dependencies: F2/, 'begin-phase-discussion', 'F1')
  discussAndPlan('F2', 'producer-planner')
  ok('start', 'B', '--agent', 'producer-executor')
  ok('review', 'B', '--agent', 'producer-reviewer')
  ok('validate', 'B', '--ok', '--evidence', 'producer output independently validated', '--cwd', project)
  ok('done', 'B')
  ok('begin-phase-discussion', 'F1')
  assert.deepEqual(state().phaseWorkflows.F1.discussionAttempts.at(-1).targets, ['A', 'C'])
  const wrongPath = discovery('F1'), wrong = JSON.parse(readFileSync(wrongPath, 'utf8'))
  wrong.nonce = 'wrong'; writeFileSync(wrongPath, JSON.stringify(wrong))
  const beforeWrongReceipt = readFileSync(statePath, 'utf8')
  rejects(/roundId and nonce/, 'finish-phase-discussion', 'F1', '--context', wrongPath)
  assert.equal(readFileSync(statePath, 'utf8'), beforeWrongReceipt)
  const incompletePath = discovery('F1'), incomplete = JSON.parse(readFileSync(incompletePath, 'utf8'))
  incomplete.executionBoundary.deferredToExecutor = ['A']; writeFileSync(incompletePath, JSON.stringify(incomplete))
  rejects(/defer every discussion target/, 'finish-phase-discussion', 'F1', '--context', incompletePath)
  assert.equal(readFileSync(statePath, 'utf8'), beforeWrongReceipt)
  ok('finish-phase-discussion', 'F1', '--context', discovery('F1'))
  ok('plan-phase', 'F1', '--agent', 'phase-planner')
  rejects(/already has planner/, 'plan-phase', 'F1', '--agent', 'second-planner')
  const before = state(), round = before.phaseWorkflows.F1.planningAttempts.at(-1)
  const binding = { phaseId: 'F1', discussionRoundId: round.discussionRoundId, plannerRound: round.n }
  writeFileSync(join(plans, 'task-plan-A.json'), JSON.stringify(artifact('A', binding)))
  const unchanged = readFileSync(statePath, 'utf8')
  rejects(/task-plan-C|ENOENT/, 'finish-phase-planning', 'F1', '--plan-dir', plans)
  assert.equal(readFileSync(statePath, 'utf8'), unchanged, 'partial artifact batches do not mutate state')
  assert.equal(JSON.parse(ok('graph').stdout).derived.A.effective, 'planning')
  writeFileSync(join(plans, 'task-plan-C.json'), JSON.stringify(artifact('C', binding)))
  ok('finish-phase-planning', 'F1', '--plan-dir', plans)
  const planned = state()
  assert.equal(planned.tasks.A.planningHistory.length, 1)
  assert.equal(planned.tasks.C.planningHistory.length, 1)
  assert.equal(JSON.parse(ok('graph').stdout).derived.A.effective, 'ready')
  assert.equal(JSON.parse(ok('graph').stdout).derived.C.effective, 'ready')
  const immutable = structuredClone(state().tasks.A.taskPlan)
  ok('start', 'A', '--agent', 'consumer-executor')
  assert.equal(state().tasks.A.attempts.at(-1).inputReceipt[0].result, 'validated')
  assert.deepEqual(state().tasks.A.taskPlan, immutable, 'dependency delivery does not rewrite the earlier plan')
  const damaged = state(); damaged.tasks.B.validations.at(-1).evidence = 'tampered'; writeFileSync(statePath, JSON.stringify(damaged))
  rejects(/input receipt changed/, 'review', 'A', '--agent', 'consumer-reviewer')
})

test('contract changes warn, supersede planning with a cause, and require current acceptance for every phase target', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First approved task' },
    { id: 'B', phase: 'F1', title: 'Second approved task' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'first-planner')

  f.plan.tasks[0].title = 'First revised task'
  f.plan.tasks[1].validation[0].expect = 'The second task must satisfy its revised complete behavior.'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const synced = f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation').stdout
  assert.match(synced, /sync-plan warning: F1 planning was invalidated/)
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired !== null, true)

  const auditAt = '2026-09-24T12:34:56.000Z'
  const eventsPath = join(f.root, '.specs/graph/phase-negative/events.ndjson')
  writeFileSync(eventsPath, f.events() + JSON.stringify({ type: 'plan_sync_audit', at: auditAt }) + '\n')
  const stale = f.rejects(/planning is stale:[\s\S]*task A[\s\S]*digest changed[\s\S]*last plan_sync_audit/, 'finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(stale.stdout + stale.stderr, new RegExp(auditAt.replaceAll(':', '\\:')))
  f.rejects(/fresh answered contract confirmation/, 'skip-phase-discussion', 'F1', '--reason', 'Skip is not acceptance', '--confirmed-by-user')
  f.rejects(/fresh answered contract confirmation/, 'skip-phase-planning', 'F1', '--reason', 'Skip is not acceptance', '--confirmed-by-user')

  const reopened = f.ok('begin-phase-discussion', 'F1')
  assert.match(reopened.stdout, /contract confirmation required/)
  assert.match(reopened.stdout, /previous planning round 1 of F1 closed as superseded: .*task A contract fields changed by sync-plan: title/)
  assert.match(reopened.stdout, /task B contract fields changed by sync-plan: validation/)
  const afterBegin = f.state()
  const oldPlanning = afterBegin.phaseWorkflows.F1.planningAttempts[0]
  assert.equal(oldPlanning.result, 'superseded')
  assert.match(oldPlanning.cause, /task A .*digest changed/)
  const round = afterBegin.phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.deepEqual(round.confirmsContract.map(item => item.task), ['A', 'B'])

  const discoveryPath = f.discovery('F1')
  const discovery = JSON.parse(readFileSync(discoveryPath, 'utf8'))
  discovery.questions[0].confirmsContract = round.confirmsContract.slice(0, 1)
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  const beforeMissing = f.state()
  f.rejects(/confirmsContract matching every current task and digest/, 'finish-phase-discussion', 'F1', '--context', discoveryPath)
  assert.deepEqual(f.state(), beforeMissing)

  discovery.questions[0].confirmsContract = round.confirmsContract.map((item, index) =>
    index === 1 ? { ...item, digest: '0'.repeat(64) } : item)
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  const beforeOldDigest = f.state()
  f.rejects(/confirmsContract matching every current task and digest/, 'finish-phase-discussion', 'F1', '--context', discoveryPath)
  assert.deepEqual(f.state(), beforeOldDigest)

  discovery.questions[0].confirmsContract = undefined
  discovery.questions.push({ ...discovery.questions[0], question: 'Old round acceptance?',
    roundId: 'old-round', confirmsContract: round.confirmsContract })
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  const beforeWrongQuestion = f.state()
  f.rejects(/confirmsContract matching every current task and digest/, 'finish-phase-discussion', 'F1', '--context', discoveryPath)
  assert.deepEqual(f.state(), beforeWrongQuestion)

  discovery.questions.pop()
  discovery.questions[0].confirmsContract = round.confirmsContract
  writeFileSync(discoveryPath, JSON.stringify(discovery))
  f.ok('finish-phase-discussion', 'F1', '--context', discoveryPath)
  const confirmed = f.state().phaseWorkflows.F1
  assert.deepEqual(confirmed.contractConfirmations.at(-1).contracts, round.confirmsContract)
  assert.equal(confirmed.contractConfirmationRequired, null)
  f.ok('skip-phase-planning', 'F1', '--reason', 'User accepted the contracts and chose direct execution', '--confirmed-by-user')
  assert.equal(f.state().tasks.A.planningSkips.at(-1).confirmedByUser, true)
})

test('phase discussion finish preserves its begin-time fallback targets when all tasks already have current plans', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First planned task' },
    { id: 'B', phase: 'F1', title: 'Second planned task' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)

  f.ok('begin-phase-discussion', 'F1')
  const round = f.state().phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.deepEqual(round.targets, ['A', 'B'])
  assert.equal(round.targetsFallback, true)
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.equal(f.state().phaseWorkflows.F1.discussionAttempts.at(-1).result, 'discussed')
})

test('status and ready show planning age and accepted artifacts from 0/N through N/N', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First task' },
    { id: 'B', phase: 'F1', title: 'Second task' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  for (const command of ['status', 'ready']) {
    const output = f.ok(command).stdout
    assert.match(output, /planning round F1 \(1\) open for \d+s; artifacts 0\/2/)
  }
  const legacy = f.state()
  delete legacy.phaseWorkflows.F1.planningAttempts.at(-1).activeTargets
  f.save(legacy)
  const events = f.events(), graph = JSON.parse(f.ok('graph').stdout)
  assert.equal(graph.derived.A.effective, 'planning')
  assert.equal(graph.derived.B.effective, 'planning')
  assert.deepEqual(f.state(), legacy, 'Consultar alvos legados conserva a rodada persistida')
  assert.deepEqual(f.events(), events, 'Consultar alvos legados nao cria eventos')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  for (const command of ['status', 'ready']) {
    const output = f.ok(command).stdout
    assert.match(output, /planning round F1 \(1\) completed for \d+s; artifacts 2\/2/)
  }
})

test('an open phase round given its artifact directory counts task-plan files already written there', t => {
  const f = phaseFixture(t, [
    { id: 'A', phase: 'F1', title: 'First task' },
    { id: 'B', phase: 'F1', title: 'Second task' },
  ])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  assert.match(f.ok('status').stdout, /planning round F1 \(1\) open for \d+s; artifacts 0\/2/)
  f.writeArtifacts('F1')
  rmSync(join(f.plans, 'task-plan-B.json'))
  assert.match(f.ok('status').stdout, /planning round F1 \(1\) open for \d+s; artifacts 1\/2/)
  f.writeArtifacts('F1')
  assert.match(f.ok('ready').stdout, /planning round F1 \(1\) open for \d+s; artifacts 2\/2/)
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(f.ok('status').stdout, /planning round F1 \(1\) completed for \d+s; artifacts 2\/2/)
})

test('sync-plan warns without blocking when it invalidates an open discussion or current skip', t => {
  const discussion = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original' }])
  discussion.ok('begin-phase-discussion', 'F1')
  discussion.plan.tasks.push({ id: 'B', phase: 'F1', title: 'Added while discussion is open', summary: 'Verify the approved additional delivery after renewed phase discussion.', validation })
  writeFileSync(discussion.planPath, JSON.stringify(discussion.plan))
  const discussionSync = discussion.ok('sync-plan', '--plan', discussion.planPath).stdout
  assert.match(discussionSync, /sync-plan warning: F1 discussion was invalidated/)
  assert.equal(discussion.state().phaseWorkflows.F1.discussionAttempts.at(-1).endedAt, undefined,
    'sync warns and leaves the open discussion for explicit resumption')
  const oldDiscovery = discussion.discovery('F1')
  const staleFinish = discussion.rejects(/discussion is stale:[\s\S]*task B entered or left/, 'finish-phase-discussion', 'F1', '--context', oldDiscovery)
  assert.match(staleFinish.stdout + staleFinish.stderr, /task B entered or left/)
  discussion.ok('begin-phase-discussion', 'F1')
  assert.equal(discussion.state().phaseWorkflows.F1.discussionAttempts[0].result, 'superseded')
  assert.ok(discussion.state().phaseWorkflows.F1.discussionAttempts[0].cause)

  const skipped = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Original' }])
  skipped.ok('skip-phase-discussion', 'F1', '--reason', 'The original contract was clear', '--confirmed-by-user')
  skipped.ok('skip-phase-planning', 'F1', '--reason', 'The original plan was sufficient', '--confirmed-by-user')
  skipped.plan.tasks[0].title = 'Revised'
  writeFileSync(skipped.planPath, JSON.stringify(skipped.plan))
  const skipSync = skipped.ok('sync-plan', '--plan', skipped.planPath).stdout
  assert.match(skipSync, /sync-plan warning: F1 discussion skip was invalidated/)
  assert.match(skipSync, /sync-plan warning: F1 planning skip was invalidated/)
  assert.match(skipSync, /sync-plan warning: A planning skip was invalidated/)
  assert.ok(skipped.state().phaseWorkflows.F1.contractConfirmationRequired)
})
test('phase plans persist summaries and bind a separate plan digest at start', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Deliver phase output' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'The approved phase contract is settled', '--confirmed-by-user')
  assert.match(f.ok('plan-phase', 'F1', '--agent', 'phase-planner').stdout, /complete task-plan-<task>\.json JSON on stdout[\s\S]*all artifact gates still apply/)
  f.writeArtifacts('F1')

  const artifactPath = join(f.plans, 'task-plan-A.json')
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'))
  artifact.summary = 'Reuse the approved service path so phase output is available to its dependents.'
  writeFileSync(artifactPath, JSON.stringify(artifact))
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)

  const planned = f.state().tasks.A
  assert.equal(planned.taskPlan.summary, artifact.summary)
  assert.equal(planned.taskPlan.sourcePath, artifactPath)
  assert.match(planned.taskPlan.digest, /^[a-f0-9]{64}$/)
  const startOutput = f.ok('start', 'A', '--agent', 'executor').stdout
  assert.match(startOutput, /current recorded plan/)
  assert.ok(startOutput.includes(planned.taskPlan.digest))
  assert.ok(startOutput.includes(JSON.stringify(artifactPath)))

  const started = f.state().tasks.A
  assert.equal(started.attempts[0].planDigest, planned.taskPlan.digest)
  assert.match(started.attempts[0].inputDigest, /^[a-f0-9]{64}$/)
  assert.notEqual(started.attempts[0].inputDigest, started.attempts[0].planDigest)
  const event = JSON.parse(f.events().trim().split(/\r?\n/).at(-1))
  assert.equal(event.type, 'task_start')
  assert.equal(event.planDigest, planned.taskPlan.digest.slice(0, 4))
  assert.match(f.ok('status').stdout, new RegExp(`Plan ${planned.taskPlan.digest.slice(0, 4)}`))
})

test('literal answered planning questions warn without inventing an answer or discarding the question', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Deliver approved output' }])
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Approved current contract', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  const path = join(f.plans, 'task-plan-A.json'), artifact = JSON.parse(readFileSync(path, 'utf8'))
  artifact.decisions = [{ question: 'Include only non-blockers?', answer: 'Yes, as approved.' }]
  artifact.openQuestions = [{ question: ' include  ONLY non-blockers? ', blocking: false, decideBy: 'user-now' }]
  writeFileSync(path, JSON.stringify(artifact))
  assert.match(f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans).stdout, /openQuestions\[1\] repeats a literally answered[\s\S]*No answer or resolution was inferred/)
  assert.equal(f.state().tasks.A.taskPlan.openQuestions[0].question, artifact.openQuestions[0].question)
  assert.equal(f.state().tasks.A.taskPlan.openQuestions[0].answer, undefined)
  assert.equal(f.state().questionResolutions?.length ?? 0, 0)
})

for (const lang of ['en', 'pt-BR']) test(`status preserva estado e identifica discussao e planejamento vigente ou obsoleto em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  const roundId = f.state().phaseWorkflows.F1.discussionAttempts.at(-1).roundId
  let before = JSON.stringify(f.state())
  assert.match(f.ok('status', '--lang', lang).stdout, new RegExp(`${roundId}: ${lang === 'en' ? 'current' : 'vigente'}`))
  assert.equal(JSON.stringify(f.state()), before)
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  before = JSON.stringify(f.state())
  assert.match(f.ok('status', '--lang', lang).stdout, lang === 'en' ? /planning round 1: current/ : /rodada de planejamento 1: vigente/)
  assert.equal(JSON.stringify(f.state()), before)
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.match(f.ok('status', '--lang', lang).stdout, lang === 'en' ? /planning round 1: current/ : /rodada de planejamento 1: vigente/)
  const state = f.state()
  state.phaseWorkflows.F1.discussionAttempts.at(-1).context = 'obsolete'
  f.save(state)
  before = JSON.stringify(f.state())
  assert.match(f.ok('status', '--lang', lang).stdout, new RegExp(`${roundId}: ${lang === 'en' ? 'stale' : 'obsoleta'}`))
  assert.match(f.ok('status', '--lang', lang).stdout, lang === 'en' ? /planning round 1: stale/ : /rodada de planejamento 1: obsoleta/)
  assert.equal(JSON.stringify(f.state()), before)
})

test('tres reaberturas mantem apenas a rodada vigente integral e recuperam historico', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  const originals = []
  for (let n = 0; n < 4; n++) {
    f.ok('begin-phase-discussion', 'F1')
    const path = f.discovery('F1')
    const discovery = JSON.parse(readFileSync(path, 'utf8'))
    discovery.decisions = [{ question: 'Qual regra preservar?', answer: `Regra ${n}` }]
    writeFileSync(path, JSON.stringify(discovery))
    f.ok('finish-phase-discussion', 'F1', '--context', path)
    originals.push(f.state().phaseWorkflows.F1.discovery)
    const phase = f.state().phaseWorkflows.F1
    assert.equal(phase.discussionAttempts.filter(round => round.discovery).length, 0)
    for (let index = 0; index < n; index++) {
      const archive = JSON.parse(readFileSync(join(f.root, '.specs/graph/phase-negative', phase.discussionAttempts[index].discoveryArtifact), 'utf8'))
      assert.deepEqual(archive.discovery, originals[index])
    }
  }
  f.ok('plan-phase', 'F1', '--agent', 'planner')
  f.writeArtifacts('F1')
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.A.effective, 'ready')
})

test('migracao de descobertas ocorre somente em escrita valida e referencia ausente preserva estado', t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }])
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  f.ok('begin-phase-discussion', 'F1')
  const state = f.state(), old = state.phaseWorkflows.F1.discussionAttempts[0]
  const archivedPath = join(f.root, '.specs/graph/phase-negative', old.discoveryArtifact)
  Object.assign(old, JSON.parse(readFileSync(archivedPath, 'utf8')))
  delete old.discoveryArtifact
  f.save(state)
  let before = JSON.stringify(f.state())
  f.ok('status')
  f.ok('migrate', '--check')
  f.rejects(/needs --context/, 'finish-phase-discussion', 'F1')
  assert.equal(JSON.stringify(f.state()), before)
  f.ok('note', 'A', '--text', 'Preservar histórico')
  assert.ok(f.state().phaseWorkflows.F1.discussionAttempts[0].discoveryArtifact)
  assert.equal(f.state().phaseWorkflows.F1.discussionAttempts[0].discovery, undefined)
  rmSync(archivedPath)
  before = JSON.stringify(f.state())
  f.ok('status')
  f.rejects(/ENOENT/, 'note', 'A', '--text', 'Escrita recusada sem histórico')
  assert.equal(JSON.stringify(f.state()), before)
})

for (const lang of ['en', 'pt-BR']) for (const scope of ['phase', 'task']) {
  test('status e ready explicam a confirmação obrigatória sem alterar estado em ' + lang + ' para ' + scope, t => {
    const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Contrato' }], { planningMode: scope })
    const env = { ...process.env, PRUMO_ROOT: f.root, PRUMO_HOME: dirname(f.root), PRUMO_LANG: lang }
    const cli = command => spawnSync(process.execPath, [engine, command], { cwd: f.project, env, encoding: 'utf8', windowsHide: true })
    const warning = lang === 'en' ? /skipping discussion is unavailable/ : /pular discussão está indisponível/
    for (const command of ['status', 'ready']) {
      const result = cli(command)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assert.doesNotMatch(result.stdout, warning)
    }
    const state = f.state()
    const owner = scope === 'phase' ? state.phaseWorkflows.F1 : state.tasks.T1
    owner.contractConfirmationRequired = { at: new Date().toISOString(), tasks: ['T1'] }
    f.save(state)
    const before = JSON.stringify(f.state()), events = f.events()
    for (const command of ['status', 'ready']) {
      const result = cli(command)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assert.match(result.stdout, warning)
      assert.match(result.stdout, scope === 'phase' ? /begin-phase-discussion F1/ : /begin-discussion T1/)
      assert.match(result.stdout, /show-contract .* --diff/)
      assert.match(result.stdout, /confirmsContract/)
    }
    assert.equal(JSON.stringify(f.state()), before)
    assert.equal(f.events(), events)
    f.rejects(/fresh answered contract confirmation/, scope === 'phase' ? 'skip-phase-discussion' : 'skip-discussion', scope === 'phase' ? 'F1' : 'T1', '--reason', 'Dispensa não é aceite', '--confirmed-by-user')
  })
}

test('sync-plan anexa fase com tarefas novas e preserva tarefas concluídas e histórico', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Entrega inicial' }])
  const state = f.state()
  state.tasks.T1.state = 'done'
  state.tasks.T1.attempts = [{ n: 1, agent: 'executor', endedAt: '2026-01-01T00:00:00Z' }]
  f.save(state)
  const before = JSON.stringify(f.state().tasks.T1), events = f.events()
  f.plan.phases.push({ id: 'F3', title: 'Produção' })
  f.plan.tasks.push({ id: 'T2', phase: 'F3', title: 'Prontidão', summary: 'Conferir a prontidão para produção', deps: ['T1'], validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath, '--dry-run')
  assert.equal(JSON.stringify(f.state().tasks.T1), before)
  assert.equal(f.events(), events)
  f.ok('sync-plan', '--plan', f.planPath)
  assert.equal(JSON.stringify(f.state().tasks.T1), before)
  assert.equal(f.state().tasks.T2.phase, 'F3')
  assert.equal(f.state().tasks.T2.state, 'pending')
  assert.ok(f.state().phaseWorkflows.F3)
  assert.ok(f.events().startsWith(events))
  f.plan.tasks.push({ id: 'T3', phase: 'F1', title: 'Inválida', summary: 'Não deslocar trabalho novo', deps: ['T1'], validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const saved = JSON.stringify(f.state()), recorded = f.events()
  f.rejects(/lowercase suffix/, 'sync-plan', '--plan', f.planPath)
  assert.equal(JSON.stringify(f.state()), saved)
  assert.equal(f.events(), recorded)
})
for (const lang of ['en', 'pt-BR']) test('show-contract separa apresentação do contrato sem alterar digest em ' + lang, t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Contrato' }])
  const env = { ...process.env, PRUMO_ROOT: f.root, PRUMO_HOME: dirname(f.root), PRUMO_LANG: lang }
  const show = diff => {
    const result = spawnSync(process.execPath, [engine, 'show-contract', 'T1', ...(diff ? ['--diff'] : [])], { cwd: f.project, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return JSON.parse(result.stdout)
  }
  const state = f.state(), digest = validationRuntime.phasePlanningContext(state, state.tasks.T1)
  for (const field of ['label', 'summary', 'validationSummary']) delete state.tasks.T1[field]
  f.save(state)
  assert.deepEqual(show(false).display, {})
  assert.match(show(false).displayNote, lang === 'en' ? /No display metadata/ : /Sem textos de apresentação/)
  const display = { label: 'Contrato front', summary: 'Entrega do comportamento aprovado', validationSummary: 'Resultado validado' }
  Object.assign(state.tasks.T1, display)
  f.save(state)
  for (const diff of [false, true]) {
    const value = show(diff)
    assert.deepEqual(value.display, display)
    for (const field of Object.keys(display)) assert.equal(value.after.task[field], undefined)
  }
  assert.equal(validationRuntime.phasePlanningContext(f.state(), f.state().tasks.T1), digest)
})

for (const lang of ['en', 'pt-BR']) {
  test('proposta mista identifica tarefa legada e preserva estado e backup em ' + lang, t => {
    const f = fixture(t, false, { lang })
    const state = f.state()
    state.tasks.T1.planningRequired = false
    state.tasks.T1.discussionRequired = false
    f.save(state)
    const backup = join(dirname(f.planPath), '.specs/graph/retry/state.pre-sync.json')
    writeFileSync(backup, JSON.stringify(state))
    const beforeBackup = readFileSync(backup, 'utf8')
    const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
    plan.tasks[0].touches = ['out']
    plan.tasks.push({ id: 'T1a', title: 'New work', summary: 'Verify new behavior.', deps: ['T1'], validation })
    writeFileSync(f.planPath, JSON.stringify(plan))
    const result = f.rejects(lang === 'en' ? /affected legacy tasks: T1\./ : /tarefas afetadas no fluxo legado: T1\./, 'sync-plan', '--plan', f.planPath, '--propose')
    const output = result.stdout + result.stderr
    assert.match(output, /sync-plan --plan <candidate.json>/)
    assert.match(output, /status.*ready/)
    assert.doesNotMatch(output, /(?:legacy tasks|fluxo legado):[^\n]*T1a/)
    assert.deepEqual(f.state(), state)
    assert.equal(readFileSync(backup, 'utf8'), beforeBackup)
  })
}

test('proposta aceita tarefa nova sem discussão concluída nem autorização de execução', t => {
  const f = fixture(t), before = f.state().tasks.T1
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks.push({ id: 'T1a', title: 'New work', summary: 'Verify new behavior.', deps: ['T1'], validation })
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath, '--propose')
  const state = f.state()
  assert.deepEqual(state.tasks.T1, before)
  assert.equal(state.tasks.T1a.planningRequired, true)
  assert.equal(state.tasks.T1a.attempts.length, 0)
  assert.equal(state.tasks.T1a.discussionAttempts.length, 0)
  assert.equal(state.tasks.T1a.executionAuthorization, undefined)
})

for (const lang of ['en', 'pt-BR']) test('skip encerra discussão de alvo único e libera confirmação pendente em ' + lang, t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Cancelled' }])
  f.ok('begin-phase-discussion', 'F1')
  f.plan.tasks[0].touches = ['cancelled.txt']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  f.ok('begin-phase-discussion', 'F1')
  const before = f.state(), phase = before.phaseWorkflows.F1, round = phase.discussionAttempts.at(-1)
  const discovery = JSON.parse(readFileSync(f.discovery('F1'), 'utf8'))
  round.discoveries = [discovery]
  f.save(before)
  const output = f.ok('skip', 'T1', '--reason', 'User cancelled this work', '--lang', lang).stdout
  const state = f.state(), after = state.phaseWorkflows.F1, closed = after.discussionAttempts.at(-1)
  assert.match(output, lang === 'en' ? /discussion closed after skipping T1/ : /encerrada após pular T1/)
  assert.equal(state.tasks.T1.state, 'skipped')
  assert.equal(state.tasks.T1.attempts.length, 0)
  assert.equal(after.contractConfirmationRequired, null)
  assert.equal(after.state, 'pending')
  assert.equal(closed.result, 'superseded')
  assert.ok(closed.endedAt)
  assert.deepEqual(closed.originalTargets, ['T1'])
  const archived = hydrateDiscoveries(state, join(f.root, '.specs/graph/phase-negative')).phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.deepEqual(archived.discoveries, [discovery])
  assert.deepEqual(after.discussionAttempts.slice(0, -1), phase.discussionAttempts.slice(0, -1))
  assert.deepEqual(after.contractConfirmationHistory.at(-1).confirmation, phase.contractConfirmationRequired)
  assert.ok(f.events().includes('phase_discussion_target_skipped'))
  for (const command of ['status', 'ready']) assert.doesNotMatch(f.ok(command, '--lang', lang).stdout, /contract confirmation required|exige confirmação do contrato|skipping discussion is unavailable|pular discussão está indisponível/)
})

test('skip mantém discussão e aceite obrigatório dos outros alvos', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Cancelled' }, { id: 'T2', phase: 'F1', title: 'Remaining' }])
  f.ok('begin-phase-discussion', 'F1')
  for (const task of f.plan.tasks) task.touches = [task.id + '.txt']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  f.ok('begin-phase-discussion', 'F1')
  const before = f.state().phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.match(f.ok('skip', 'T1', '--reason', 'User cancelled only this task').stdout, /continues without skipped task T1; remaining targets: T2/)
  const state = f.state(), phase = state.phaseWorkflows.F1, round = phase.discussionAttempts.at(-1)
  assert.equal(phase.state, 'discussing')
  assert.equal(round.roundId, before.roundId)
  assert.equal(round.endedAt, undefined)
  assert.deepEqual(round.targets, ['T2'])
  assert.deepEqual(phase.contractConfirmationRequired.tasks, ['T2'])
  assert.deepEqual(round.confirmsContract.map(item => item.task), ['T2'])
  assert.equal(state.tasks.T2.executionAuthorization, undefined)
  f.rejects(/fresh answered contract confirmation/, 'skip-phase-discussion', 'F1', '--reason', 'No acceptance', '--confirmed-by-user')
  const path = f.discovery('F1'), discovery = JSON.parse(readFileSync(path, 'utf8'))
  delete discovery.questions[0].confirmsContract
  writeFileSync(path, JSON.stringify(discovery))
  f.rejects(/confirmsContract/, 'finish-phase-discussion', 'F1', '--context', path)
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  assert.equal(f.state().phaseWorkflows.F1.contractConfirmationRequired, null)
})

test('skip preserva discussão legada com outro alvo sem confirmação exigida', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Cancelled' }, { id: 'T2', phase: 'F1', title: 'Remaining' }])
  f.ok('begin-phase-discussion', 'F1')
  const state = f.state(), round = state.phaseWorkflows.F1.discussionAttempts.at(-1)
  delete round.activeTargets
  delete round.queuedTargets
  delete round.workers
  f.save(state)
  f.ok('skip', 'T1', '--reason', 'User cancelled one legacy target')
  const after = f.state().phaseWorkflows.F1
  assert.equal(after.state, 'discussing')
  assert.deepEqual(after.discussionAttempts.at(-1).targets, ['T2'])
  assert.equal(after.discussionAttempts.at(-1).endedAt, undefined)
  assert.doesNotMatch(f.ok('status').stdout, /phase F1 discussion[^\n]*stale/)
})

test('skip preserva rodada concluída e funciona sem rodada de fase aberta', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'First' }, { id: 'T2', phase: 'F1', title: 'Second' }])
  f.ok('skip', 'T1', '--reason', 'User cancelled before discussion')
  f.ok('begin-phase-discussion', 'F1')
  f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  const before = f.state().phaseWorkflows.F1.discussionAttempts
  f.ok('skip', 'T2', '--reason', 'User cancelled after discussion')
  assert.deepEqual(f.state().phaseWorkflows.F1.discussionAttempts, before)
})

test('skip libera vaga de discussão para o próximo alvo sem dispensar seus gates', t => {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Cancelled' }, { id: 'T2', phase: 'F1', title: 'Queued' }], { maxAgents: 1 })
  f.ok('begin-phase-discussion', 'F1')
  const beforeState = f.state(), before = beforeState.phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.deepEqual(before.activeTargets, ['T1'])
  assert.deepEqual(before.queuedTargets, ['T2'])
  f.ok('activity-start', 'F1', '--scope', 'phase', '--role', 'discussion', '--agent', before.workers.T1.agent)
  f.ok('skip', 'T1', '--reason', 'User cancelled the active target')
  const state = f.state(), round = state.phaseWorkflows.F1.discussionAttempts.at(-1)
  assert.deepEqual(round.activeTargets, ['T2'])
  assert.deepEqual(round.queuedTargets, [])
  assert.ok(round.workers.T1.endedAt)
  assert.ok(round.workers.T1.activityIntervals.every(interval => interval.endedAt))
  assert.deepEqual(state.tasks.T2.executionAuthorization, beforeState.tasks.T2.executionAuthorization)
  f.rejects(/discussion|planning|plan|ready/, 'start', 'T2', '--agent', 'executor')
  assert.equal(f.state().tasks.T2.attempts.length, 0)
})

function reviewedPhaseRefreshFixture(t, { skipped = false, staticCheck = false, lang = 'en' } = {}) {
  const f = phaseFixture(t, [{ id: 'T1', phase: 'F1', title: 'Vizinha' },
    { id: 'T2', phase: 'F1', title: 'Entrega revisada', ...(staticCheck ? { validation: [
      { run: 'node check.cjs --static', expect: 'Source structure is valid' }, validation[0],
    ] } : {}) }, { id: 'T3', phase: 'F2', title: 'Entrada futura' }], { lang })
  if (skipped) f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito explicitamente', '--confirmed-by-user')
  else {
    f.ok('begin-phase-discussion', 'F1')
    f.ok('finish-phase-discussion', 'F1', '--context', f.discovery('F1'))
  }
  f.ok('plan-phase', 'F1', '--agent', 'planner', '--plan-dir', f.plans)
  f.writeArtifacts('F1')
  if (staticCheck) {
    const path = join(f.plans, 'task-plan-T2.json'), artifact = JSON.parse(readFileSync(path, 'utf8'))
    artifact.verification.push({ criterion: 'Functional delivery behavior passes', check: 2 })
    writeFileSync(path, JSON.stringify(artifact))
  }
  f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans)
  f.ok('start', 'T2', '--agent', 'executor-T2')
  f.ok('review', 'T2', '--agent', 'reviewer-T2')
  return f
}

test('refresh de verificação estática preserva critérios funcionais e recusa vínculo antigo após novo critério', t => {
  const f = reviewedPhaseRefreshFixture(t, { staticCheck: true })
  const original = f.state().tasks.T2.taskPlan
  f.plan.tasks[1].validation[0].run = 'node check.cjs --static-updated'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  const binding = f.state().tasks.T2.validationRefreshPlanning
  assert.ok(binding)
  assert.deepEqual(f.state().tasks.T2.taskPlan, original)
  f.ok('validate', 'T2', '--ok', '--evidence', 'Verificações estática e funcional atuais', '--cwd', f.project)
  f.plan.tasks[1].validation[1].expect = 'A new acceptance criterion is required'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  const before = f.state(), events = f.events()
  assert.deepEqual(before.tasks.T2.validationRefreshPlanning, binding)
  f.rejects(/execution scope needs current planning/, 'validate', 'T2', '--ok', '--evidence', 'Nao reutilizar criterio anterior', '--cwd', f.project)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
})

for (const lang of ['en', 'pt-BR']) test(`refresh repetido preserva plano com dispensa explicita de discussao em ${lang}`, t => {
  const f = reviewedPhaseRefreshFixture(t, { skipped: true, lang })
  const original = f.state().tasks.T2
  for (const suffix of ['--updated', '--updated-again']) {
    f.plan.tasks[1].validation = [{ ...validation[0], run: 'node check.cjs ' + suffix }]
    writeFileSync(f.planPath, JSON.stringify(f.plan))
    f.ok('refresh-contract', 'T2', '--plan', f.planPath)
    assert.deepEqual(f.state().tasks.T2.taskPlan, original.taskPlan)
    assert.deepEqual(f.state().tasks.T2.attempts, original.attempts)
  }
  const status = f.ok('status').stdout
  assert.match(status, lang === 'en' ? /completed for earlier contracts; affected tasks: T2/ : /concluída para contratos anteriores; tarefas afetadas: T2/)
  const before = f.state(), events = f.events()
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
  f.ok('validate', 'T2', '--ok', '--evidence', 'Revisao independente do comando vigente', '--cwd', f.project)
  f.ok('done', 'T2')
  assert.equal(f.state().tasks.T2.attempts.length, 1)
})

test('refresh de comando na revisao preserva plano de fase e exige validacao atual sem reabrir vizinha', t => {
  const f = reviewedPhaseRefreshFixture(t)
  f.ok('validate', 'T2', '--ok', '--evidence', 'Contrato anterior verificado', '--cwd', f.project)
  const before = f.state(), oldPlan = before.tasks.T2.taskPlan
  f.plan.tasks[1].validation = [{ ...validation[0], run: 'node check.cjs --updated' }]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  const refreshed = f.state()
  assert.deepEqual(refreshed.tasks.T2.taskPlan, oldPlan)
  assert.deepEqual(refreshed.tasks.T2.attempts, before.tasks.T2.attempts)
  assert.deepEqual(refreshed.tasks.T2.planningHistory, before.tasks.T2.planningHistory)
  assert.deepEqual(refreshed.phaseWorkflows, before.phaseWorkflows)
  assert.deepEqual(refreshed.tasks.T1, before.tasks.T1)
  assert.equal(refreshed.tasks.T2.executionAuthorization, undefined)
  assert.equal(refreshed.tasks.T2.authorizationHistory.at(-1).authorizationId, before.tasks.T2.executionAuthorization.authorizationId)
  const status = f.ok('status').stdout
  assert.match(status, /completed for earlier contracts; affected tasks: T2; check each task readiness/)
  assert.doesNotMatch(status, /phase F1 .*: stale/)
  f.rejects(/current.*validation|validation.*stale|validation.*contract|validate/, 'done', 'T2')
  f.ok('start', 'T1', '--agent', 'executor-T1')
  assert.deepEqual(f.state().tasks.T1.taskPlan, before.tasks.T1.taskPlan)
  assert.deepEqual(f.state().tasks.T1.executionAuthorization, before.tasks.T1.executionAuthorization)
  f.ok('validate', 'T2', '--ok', '--evidence', 'Comando atual inspecionado pelo revisor', '--cwd', f.project)
  f.ok('done', 'T2')
  assert.equal(f.state().tasks.T2.attempts.length, 1)
  assert.equal(f.state().tasks.T2.validations.length, before.tasks.T2.validations.length + 1)
  assert.deepEqual(f.state().tasks.T2.taskPlan, oldPlan)
})

for (const change of ['criterion', 'mode', 'check-count']) test('refresh incompativel exige novo planejamento: ' + change, t => {
  const f = reviewedPhaseRefreshFixture(t)
  if (change === 'criterion') f.plan.tasks[1].validation = [{ ...validation[0], expect: 'new acceptance behavior' }]
  if (change === 'mode') {
    f.plan.tasks[1].validationMode = 'inspection'
    f.plan.tasks[1].inspectionReason = 'Current evidence requires independent manual inspection'
    f.plan.tasks[1].validation = 'Inspect the delivered behavior'
  }
  if (change === 'check-count') f.plan.tasks[1].validation = [validation[0], { ...validation[0], expect: 'another required behavior' }]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  const before = f.state(), events = f.events()
  assert.equal(before.tasks.T2.validationRefreshPlanning, undefined)
  f.rejects(/execution scope needs current planning/, 'validate', 'T2', '--ok', '--evidence', 'Nao contornar criterios novos', '--cwd', f.project)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
})

for (const change of ['scope', 'dependencies', 'global', 'missing-revision']) test('vinculo de refresh nao dispensa contexto alterado: ' + change, t => {
  const f = reviewedPhaseRefreshFixture(t)
  f.plan.tasks[1].validation = [{ ...validation[0], run: 'node check.cjs --updated' }]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('refresh-contract', 'T2', '--plan', f.planPath)
  assert.ok(f.state().tasks.T2.validationRefreshPlanning)
  if (change === 'scope') f.plan.tasks[1].touches = ['new-delivery.cjs']
  if (change === 'dependencies') f.plan.tasks[1].deps = ['T1']
  if (change === 'global') f.plan.description = 'Changed approved execution outcome'
  if (change === 'missing-revision') {
    // Um registro legado ou incompleto não pode reutilizar o vínculo de um contrato cuja revisão foi perdida.
    const incomplete = f.state()
    delete incomplete.tasks.T2.contractRevision
    f.save(incomplete)
  } else {
    writeFileSync(f.planPath, JSON.stringify(f.plan))
    f.ok('sync-plan', '--plan', f.planPath, ...(change === 'global' ? ['--confirm-invalidation'] : []))
  }
  const before = f.state(), events = f.events()
  f.rejects(/execution scope needs current planning/, 'validate', 'T2', '--ok', '--evidence', 'Nao contornar escopo novo', '--cwd', f.project)
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
})


for (const lang of ['en', 'pt-BR']) test(`answer-question registra resposta sem reabrir discussão e libera execução em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  f.ok('skip-phase-discussion', 'F1', '--reason', 'Contrato aceito', '--confirmed-by-user')
  f.ok('plan-phase', 'F1', '--agent', 'planejador')
  f.writeArtifacts('F1')
  const artifactPath = join(f.plans, 'task-plan-A.json')
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'))
  artifact.openQuestions = [{ question: 'Qual regra deve valer?', blocking: false, decideBy: 'user-now' }]
  writeFileSync(artifactPath, JSON.stringify(artifact))
  const finished = f.ok('finish-phase-planning', 'F1', '--plan-dir', f.plans).stdout
  const current = f.state(), ref = current.tasks.A.taskPlan.openQuestions[0].questionRef
  assert.ok(finished.includes(ref), finished)
  for (const command of ['status', 'ready']) assert.ok(f.ok(command).stdout.includes(ref))
  f.rejects(/unresolved questions|perguntas sem resposta/, 'start', 'A', '--agent', 'executor')
  if (lang === 'pt-BR') {
    current.questionResolutions = [{ questionRef: 'pergunta-anterior', answer: 'Resposta anterior', at: '2026-01-01T00:00:00Z' }]
    f.save(current)
  }
  const before = f.state(), events = f.events()
  const answer = '  Aplicar a regra aprovada literalmente.  '
  const output = f.ok('answer-question', ref, '--answer', answer, '--confirmed-by-user').stdout
  assert.match(output, lang === 'en' ? /User answer recorded for question/ : /Resposta do usuário registrada para a pergunta/)
  const after = f.state()
  assert.deepEqual(after.tasks, before.tasks)
  assert.deepEqual(after.phaseWorkflows, before.phaseWorkflows)
  assert.deepEqual(after.authorizations, before.authorizations)
  assert.deepEqual(after.questionResolutions.slice(0, -1), before.questionResolutions ?? [])
  assert.deepEqual(after.questionResolutions.at(-1), {
    questionRef: ref, question: artifact.openQuestions[0].question, answer,
    at: after.questionResolutions.at(-1).at, confirmedByUser: true,
  })
  assert.ok(Number.isFinite(Date.parse(after.questionResolutions.at(-1).at)))
  assert.ok(f.events().startsWith(events))
  const event = f.events().trim().split('\n').map(line => JSON.parse(line)).findLast(event => event.type === 'question_answered')
  assert.ok(event)
  for (const command of ['status', 'ready']) assert.ok(!f.ok(command).stdout.includes(ref))
  const resolved = f.state(), resolvedEvents = f.events()
  f.rejects(lang === 'en' ? /already resolved/ : /já foi resolvida/, 'answer-question', ref, '--answer', 'Outra resposta', '--confirmed-by-user')
  assert.deepEqual(f.state(), resolved)
  assert.equal(f.events(), resolvedEvents)
  f.ok('start', 'A', '--agent', 'executor')
  assert.equal(f.state().tasks.A.state, 'running')
})

for (const lang of ['en', 'pt-BR']) test(`answer-question recusa entradas inválidas sem alterar histórico em ${lang}`, t => {
  const f = phaseFixture(t, [{ id: 'A', phase: 'F1', title: 'Entrega' }], { lang })
  const help = f.ok('answer-question', '--help').stdout
  assert.match(help, /answer-question <ref>/)
  assert.match(help, /--answer <value>/)
  assert.match(help, /--confirmed-by-user/)
  const current = f.state()
  current.tasks.A.taskPlan = { openQuestions: [
    { question: 'Qual regra?', blocking: false, decideBy: 'user-now', questionRef: 'A:agora' },
    { question: 'Já foi respondida?', blocking: false, decideBy: 'user-now', questionRef: 'A:respondida', answer: 'Sim' },
    { question: 'Decisão do executor?', blocking: false, decideBy: 'executor', questionRef: 'A:executor' },
    { question: 'Decisão futura?', blocking: false, decideBy: { beforePhase: 'F2' }, questionRef: 'A:futura' },
  ] }
  f.save(current)
  const before = f.state(), events = f.events()
  const required = lang === 'en' ? /reference and a nonempty --answer/ : /referência da pergunta e --answer preenchido/
  for (const args of [[], ['--answer', 'Sim'], ['A:agora'], ['A:agora', '--answer', '  ']])
    f.rejects(required, 'answer-question', ...args)
  f.rejects(lang === 'en' ? /requires --confirmed-by-user/ : /exige --confirmed-by-user/,
    'answer-question', 'A:agora', '--answer', 'Sim')
  f.rejects(lang === 'en' ? /unknown open question/ : /pergunta aberta desconhecida/,
    'answer-question', 'inexistente', '--answer', 'Sim', '--confirmed-by-user')
  f.rejects(lang === 'en' ? /already resolved/ : /já foi resolvida/,
    'answer-question', 'A:respondida', '--answer', 'Outra', '--confirmed-by-user')
  for (const ref of ['A:executor', 'A:futura'])
    f.rejects(lang === 'en' ? /is not a user-now/ : /não é user-now/,
      'answer-question', ref, '--answer', 'Sim', '--confirmed-by-user')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events(), events)
})
