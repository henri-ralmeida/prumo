import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertTaskPlan } from '../scripts/validation.mjs'
import { initializeLegacyPlanFixture } from './fixtures/legacy-plan-init.mjs'
import { hydrateDiscoveries } from '../scripts/discovery-history.mjs'
import { pendingUserAnswers } from '../scripts/execution-readiness.mjs'

const engine = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/engine.mjs')
const validation = [{ kind: 'functional', run: 'node check.cjs', expect: 'behavior passes' }]

function fixture(t, { tasks = [{ id: 'A', title: 'Source' }, { id: 'B', title: 'Target' }],
  phases, planningMode, requireReview = false, authorize = true, run = 'feature', lang = 'en' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'prumo-auth-decision-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))
  const root = join(home, 'workspace'), project = join(home, 'project')
  mkdirSync(root); mkdirSync(project)
  writeFileSync(join(project, 'check.cjs'), "require('node:assert/strict').ok(true)\n")
  const plan = { name: 'Authorization and decisions', planningMode: planningMode ?? (phases ? 'phase' : 'task'), requireReview,
    ...(phases ? { phases } : {}), tasks: tasks.map(task => ({ validation, ...task })) }
  const planPath = join(root, 'plan.json')
  writeFileSync(planPath, JSON.stringify(plan))
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: lang }
  const cli = (...args) => spawnSync(process.execPath, [engine, ...args], { cwd: project, env, encoding: 'utf8', timeout: 20000, windowsHide: true })
  const ok = (...args) => { const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr); return result }
  const rejects = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern); return result }
  const statePath = join(root, '.specs', 'graph', run, 'state.json')
  const eventPath = join(root, '.specs', 'graph', run, 'events.ndjson')
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const stateBytes = () => readFileSync(statePath)
  const saveState = value => writeFileSync(statePath, JSON.stringify(value))
  const savePlan = next => { writeFileSync(planPath, JSON.stringify(next)); return next }
  const eventBytes = () => readFileSync(eventPath)
  const events = () => eventBytes().toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  const basePlan = (id, fields = {}) => ({ research: [{ source: `${id}.md`, findings: 'The current behavior and contract were inspected.' }],
    decisions: [], steps: [`Deliver ${id} within its approved contract.`],
    verification: [{ criterion: 'behavior passes', check: 1 }], openQuestions: [], ...fields })
  const discoveryValue = (id, round, decisions = []) => ({
    research: [{ source: `${id}.md`, findings: 'Current context inspected.' }],
    questions: [{ question: `Preserve ${id}'s approved scope?`, answer: 'Yes.', channel: 'chat-fallback', round: 1, roundId: round.roundId }],
    coverage: { problem: 'The approved change must be delivered.', affected: 'Users of this behavior.', outcome: 'The approved behavior works.',
      currentBehavior: 'The current result was checked.', desiredBehavior: 'The approved result is delivered.', rules: 'Keep the approved scope.',
      exceptions: 'No exception was approved.', scope: id, acceptance: 'The recorded check passes.' },
    decisions, deferred: [], executionBoundary: { deferredToExecutor: [id], prematureTaskWork: [] },
    closure: 'No other consequential question remains.', roundId: round.roundId, nonce: round.nonce,
  })
  const discuss = (id, decisions = []) => {
    const output = ok('begin-discussion', id)
    const round = state().tasks[id].discussionAttempts.at(-1)
    const path = join(root, `${id}-discovery.json`)
    writeFileSync(path, JSON.stringify(discoveryValue(id, round, decisions)))
    ok('finish-discussion', id, '--context', path)
    return output
  }
  const planTaskAfterDiscussion = (id, { openQuestions = [], decisions = [] } = {}) => {
    ok('plan-task', id, '--agent', `planner-${id}`)
    const path = join(root, `${id}-task-plan.json`)
    writeFileSync(path, JSON.stringify(basePlan(id, { openQuestions, decisions })))
    ok('finish-planning', id, '--plan', path)
  }
  const planTask = (id, { openQuestions = [], decisions = [], discoveryDecisions = [] } = {}) => {
    const discussion = discuss(id, discoveryDecisions)
    planTaskAfterDiscussion(id, { openQuestions, decisions })
    return discussion
  }
  const authorizeRun = () => ok('authorize', '--scope', 'run', '--confirmed-by-user')
  const initialized = initializeLegacyPlanFixture(cli, planPath, root, run)
  assert.equal(initialized.status, 0, initialized.stdout + initialized.stderr)
  if (authorize) authorizeRun()
  return { root, project, plan, planPath, savePlan, cli, ok, rejects, state, stateBytes, saveState, eventBytes, events, basePlan,
    discoveryValue, discuss, planTaskAfterDiscussion, planTask, authorizeRun }
}

function addLegacyOverdueQuestion(f, decideBy) {
  const state = f.state()
  state.tasks.A.taskPlan.openQuestions.push({ questionRef: 'A:legacy:overdue',
    question: 'Which decision was required before this task started?', blocking: false, decideBy })
  f.saveState(state)
}

function phaseDiscoveryValue(phaseId, discussion, decisions = []) {
  return {
    research: [{ source: `${phaseId}.md`, findings: 'Phase context inspected.' }],
    questions: [{ question: 'Is this phase scope approved?', answer: 'Yes.', channel: 'chat-fallback', round: 1, roundId: discussion.roundId }],
    coverage: { problem: 'Deliver the approved phase.', affected: 'Users of the phase behavior.', outcome: 'The behavior works.',
      currentBehavior: 'The implementation was inspected.', desiredBehavior: 'The approved outcome is delivered.', rules: 'Keep phase scope.',
      exceptions: 'None approved.', scope: phaseId, acceptance: 'The task checks pass.' },
    decisions, deferred: [], executionBoundary: { deferredToExecutor: discussion.targets, prematureTaskWork: [] },
    closure: 'The phase has no further consequential question.', roundId: discussion.roundId, nonce: discussion.nonce,
  }
}

function finishPhaseDiscussion(f, phaseId, decisions = []) {
  const discussion = f.state().phaseWorkflows[phaseId].discussionAttempts.at(-1)
  const discoveryPath = join(f.root, `${phaseId}-discovery.json`)
  writeFileSync(discoveryPath, JSON.stringify(phaseDiscoveryValue(phaseId, discussion, decisions)))
  f.ok('finish-phase-discussion', phaseId, '--context', discoveryPath)
}

function planPhase(f, phaseId, openQuestionsByTask = {}) {
  f.ok('plan-phase', phaseId, '--agent', `planner-${phaseId}`)
  const current = f.state(), round = current.phaseWorkflows[phaseId].planningAttempts.at(-1)
  const planDir = join(f.root, `${phaseId}-plans`)
  mkdirSync(planDir)
  for (const id of round.targets) {
    const binding = { phaseId, discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    writeFileSync(join(planDir, `task-plan-${id}.json`), JSON.stringify(f.basePlan(id, {
      phaseBinding: binding, unresolvedInputs: [], openQuestions: openQuestionsByTask[id] ?? [],
    })))
  }
  f.ok('finish-phase-planning', phaseId, '--plan-dir', planDir)
}

function phasePlan(f, phaseId, openQuestionsByTask = {}) {
  const workflow = f.state().phaseWorkflows[phaseId]
  let phaseDiscovery
  if (workflow.state === 'discussing') finishPhaseDiscussion(f, phaseId)
  else if (!(workflow.discussionAttempts?.length ?? 0) && !(workflow.discussionSkips?.length ?? 0)) {
    phaseDiscovery = f.ok('begin-phase-discussion', phaseId)
    finishPhaseDiscussion(f, phaseId)
  }
  planPhase(f, phaseId, openQuestionsByTask)
  return { phaseDiscovery, workflow }
}

test('task plan validation accepts each decideBy form and rejects ambiguous deadlines', () => {
  const task = { id: 'A', title: 'Source', validation }
  for (const decideBy of ['executor', 'user-now', { beforeTask: 'B' }, { beforePhase: 'F2' }]) {
    assert.doesNotThrow(() => assertTaskPlan(task, {
      research: [{ source: 'scope.md', findings: 'The approved scope was inspected.' }], decisions: [], steps: ['Deliver the contract.'],
      verification: [{ criterion: 'behavior passes', check: 1 }], openQuestions: [{ question: 'A future question?', blocking: false, decideBy }],
    }))
  }
  assert.throws(() => assertTaskPlan(task, {
    research: [{ source: 'scope.md', findings: 'The approved scope was inspected.' }], decisions: [], steps: ['Deliver the contract.'],
    verification: [{ criterion: 'behavior passes', check: 1 }],
    openQuestions: [{ question: 'An ambiguous question?', blocking: false, decideBy: { beforeTask: 'B', beforePhase: 'F2' } }],
  }), /valid optional decideBy/)
})

test('open questions respect deadlines, resurface on their target, and resolve by their source reference', t => {
  const f = fixture(t)
  f.planTask('A', { openQuestions: [{ question: 'Which protocol should B use?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  f.planTask('B')
  const question = f.state().tasks.A.taskPlan.openQuestions[0]
  assert.match(question.questionRef, /^A:plan:[a-f0-9]{12}$/)

  f.ok('start', 'A', '--agent', 'executor-A')
  const begin = f.planTask('B', { discoveryDecisions: [{ question: question.question, answer: 'Use the existing client.', resolvesQuestion: question.questionRef }] })
  assert.ok((begin.stdout + begin.stderr).includes(question.questionRef), 'the target discussion surfaces the source question')
  assert.equal(f.state().questionResolutions[0].questionRef, question.questionRef)
  assert.equal(f.state().questionResolutions[0].byTask, 'B')
  f.ok('start', 'B', '--agent', 'executor-B')
})

test('finish-planning summarizes questions for the user now, later deadlines and executor questions without a proposal', t => {
  for (const lang of ['en', 'pt-BR']) {
    const f = fixture(t, { run: `question-summary-${lang}`, lang })
    // A resposta da pergunta para o usuário agora repete uma decisão registrada na discussão com ele.
    f.discuss('A', [{ question: 'Which cutoff should the report use?', answer: 'Use 90 percent.' }])
    f.ok('plan-task', 'A', '--agent', 'planner-A')
    const path = join(f.root, 'A-summary-plan.json')
    writeFileSync(path, JSON.stringify(f.basePlan('A', { openQuestions: [
      { question: 'Which cutoff should the report use?', blocking: false, decideBy: 'user-now', answer: 'Use 90 percent.' },
      { question: 'Does B replace the current ordering?', blocking: false, decideBy: { beforeTask: 'B' } },
      { question: 'Who owns the project key?', blocking: false, decideBy: 'executor' },
      { question: 'Which log level applies?', blocking: false, decideBy: 'executor', answer: 'Keep the current level.' },
    ] })))
    const output = f.ok('finish-planning', 'A', '--plan', path).stdout
    const refs = f.state().tasks.A.taskPlan.openQuestions.map(item => item.questionRef)
    if (lang === 'en') {
      assert.ok(output.includes(`answered questions recorded in the plan:\n[prumo]   ${refs[0]} (A): Which cutoff should the report use? — recorded answer: Use 90 percent.`), output)
      assert.ok(output.includes(`do not ask them now, they reappear at their target:\n[prumo]   ${refs[1]} (A, before task B): Does B replace`), output)
      assert.ok(output.includes(`WARNING: open question ${refs[2]} (A) is decided by the executor but has no proposed answer`), output)
    } else {
      assert.match(output, /perguntas respondidas registradas no plano:/)
      assert.match(output, /resposta registrada: Use 90 percent\./)
      assert.match(output, /antes da tarefa B/)
      assert.match(output, /é decidida pelo executor, mas não tem resposta proposta/)
    }
    assert.doesNotMatch(output, /Which log level applies/)
  }
})

test('a future question from a completed task survives a global plan sync until answered', t => {
  const f = fixture(t)
  f.planTask('A', { openQuestions: [{ question: 'Which protocol should B use?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  const questionRef = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  f.ok('start', 'A', '--agent', 'executor-A')
  f.ok('validate', 'A', '--ok', '--evidence', 'Source behavior passed.', '--cwd', f.project)
  f.ok('done', 'A')
  const completed = f.state().tasks.A
  assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef}`))

  f.plan.description = 'The approved run description changed after A finished.'
  f.savePlan(f.plan)
  f.ok('sync-plan', '--plan', f.planPath)
  assert.deepEqual(f.state().tasks.A, completed, 'sync keeps the completed source immutable')
  assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef}`),
    'a global planning revision cannot hide a still-open future decision')

  f.ok('authorize', '--scope', 'tasks:B', '--confirmed-by-user')
  const discussion = f.planTask('B')
  assert.match(discussion.stdout, new RegExp(questionRef), 'the target discussion resurfaces the question')
  f.rejects(/unresolved questions due before it starts/, 'start', 'B', '--agent', 'executor-B')
  assert.equal(f.state().tasks.B.state, 'pending')
})

test('a future question survives while its source task awaits replanning', t => {
  const f = fixture(t)
  f.planTask('A', { openQuestions: [{ question: 'Which policy should B follow?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  const questionRef = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  f.plan.description = 'Global description changed before A started.'
  f.savePlan(f.plan)
  f.rejects(/--confirm-invalidation.*inspect --dry-run first/, 'sync-plan', '--plan', f.planPath)
  f.ok('sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  assert.equal(f.state().tasks.A.state, 'pending')
  assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef}`))

  f.ok('authorize', '--scope', 'tasks:B', '--confirmed-by-user')
  const discussion = f.planTask('B')
  assert.match(discussion.stdout, new RegExp(questionRef))
  f.rejects(/unresolved questions due before it starts/, 'start', 'B', '--agent', 'executor-B')
  assert.equal(f.state().tasks.B.state, 'pending')
})

test('discussion discovery rejects conflicting duplicate question resolutions atomically in task and phase modes', t => {
  const duplicateDiscovery = (ref, question) => [
    { question, answer: 'Use policy X.', resolvesQuestion: ref },
    { question, answer: 'Use policy Y.', resolvesQuestion: ref },
  ]

  const task = fixture(t, { run: 'duplicate-task-discovery' })
  task.planTask('A', { openQuestions: [{ question: 'Which policy applies to B?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  const taskQuestion = task.state().tasks.A.taskPlan.openQuestions[0]
  task.ok('begin-discussion', 'B')
  const taskRound = task.state().tasks.B.discussionAttempts.at(-1)
  const taskDiscoveryPath = join(task.root, 'duplicate-task-discovery.json')
  writeFileSync(taskDiscoveryPath, JSON.stringify(task.discoveryValue('B', taskRound,
    duplicateDiscovery(taskQuestion.questionRef, taskQuestion.question))))
  const beforeTaskFinish = task.state(), taskEvents = task.events()
  task.rejects(/decisions cannot resolve the same open question more than once/,
    'finish-discussion', 'B', '--context', taskDiscoveryPath)
  assert.deepEqual(task.state(), beforeTaskFinish)
  assert.deepEqual(task.events(), taskEvents)

  const phase = fixture(t, { run: 'duplicate-phase-discovery', phases: [
    { id: 'F1', title: 'Source' }, { id: 'F2', title: 'Target' },
  ], tasks: [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target', phase: 'F2' }] })
  phasePlan(phase, 'F1', { A: [{ question: 'Which policy applies to F2?', blocking: false,
    decideBy: { beforePhase: 'F2' } }] })
  const phaseQuestion = phase.state().tasks.A.taskPlan.openQuestions[0]
  phase.ok('begin-phase-discussion', 'F2')
  const phaseRound = phase.state().phaseWorkflows.F2.discussionAttempts.at(-1)
  const phaseDiscoveryPath = join(phase.root, 'duplicate-phase-discovery.json')
  writeFileSync(phaseDiscoveryPath, JSON.stringify(phaseDiscoveryValue('F2', phaseRound,
    duplicateDiscovery(phaseQuestion.questionRef, phaseQuestion.question))))
  const beforePhaseFinish = phase.state(), phaseEvents = phase.events()
  phase.rejects(/decisions cannot resolve the same open question more than once/,
    'finish-phase-discussion', 'F2', '--context', phaseDiscoveryPath)
  assert.deepEqual(phase.state(), beforePhaseFinish)
  assert.deepEqual(phase.events(), phaseEvents)
})

test('task and phase planning reject duplicate question resolutions before persisting plans', t => {
  const task = fixture(t, { run: 'duplicate-task-planning' })
  task.planTask('A', { openQuestions: [{ question: 'Which policy applies to B?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  const taskQuestion = task.state().tasks.A.taskPlan.openQuestions[0]
  task.discuss('B')
  task.ok('plan-task', 'B', '--agent', 'planner-B')
  const taskPlanPath = join(task.root, 'duplicate-task-plan.json')
  writeFileSync(taskPlanPath, JSON.stringify(task.basePlan('B', { decisions: [
    { question: taskQuestion.question, answer: 'Use policy X.', resolvesQuestion: taskQuestion.questionRef },
    { question: taskQuestion.question, answer: 'Use policy Y.', resolvesQuestion: taskQuestion.questionRef },
  ] })))
  const beforeTaskPlan = task.state(), taskEvents = task.events()
  task.rejects(/decisions cannot resolve the same open question more than once/,
    'finish-planning', 'B', '--plan', taskPlanPath)
  assert.deepEqual(task.state(), beforeTaskPlan)
  assert.deepEqual(task.events(), taskEvents)

  const phase = fixture(t, { run: 'duplicate-phase-planning', phases: [
    { id: 'F1', title: 'Source' }, { id: 'F2', title: 'Targets' },
  ], tasks: [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target one', phase: 'F2' },
    { id: 'C', title: 'Target two', phase: 'F2' }] })
  phasePlan(phase, 'F1', { A: [{ question: 'Which policy applies to F2?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  const phaseQuestion = phase.state().tasks.A.taskPlan.openQuestions[0]
  phase.ok('begin-phase-discussion', 'F2')
  finishPhaseDiscussion(phase, 'F2')
  phase.ok('plan-phase', 'F2', '--agent', 'planner-F2')
  const phaseState = phase.state(), round = phaseState.phaseWorkflows.F2.planningAttempts.at(-1)
  const planDir = join(phase.root, 'duplicate-phase-plans')
  mkdirSync(planDir)
  for (const [id, answer] of [['B', 'Use policy X.'], ['C', 'Use policy Y.']]) {
    const binding = { phaseId: 'F2', discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    writeFileSync(join(planDir, `task-plan-${id}.json`), JSON.stringify(phase.basePlan(id, {
      phaseBinding: binding, unresolvedInputs: [],
      decisions: [{ question: phaseQuestion.question, answer, resolvesQuestion: phaseQuestion.questionRef }],
    })))
  }
  const beforePhasePlan = phase.state(), phaseEvents = phase.events()
  phase.rejects(/phase planning cannot resolve the same open question more than once/,
    'finish-phase-planning', 'F2', '--plan-dir', planDir)
  assert.deepEqual(phase.state(), beforePhasePlan)
  assert.deepEqual(phase.events(), phaseEvents)
  assert.equal(phase.state().tasks.B.taskPlan, undefined)
  assert.equal(phase.state().tasks.C.taskPlan, undefined)
})

test('an unresolved question gates only its named target after its deadline', t => {
  const f = fixture(t)
  f.planTask('A', { openQuestions: [{ question: 'Which behavior should B use?', blocking: false,
    decideBy: { beforeTask: 'B' } }] })
  f.planTask('B')
  f.ok('start', 'A', '--agent', 'executor-A')
  const begin = f.planTask('B')
  assert.ok((begin.stdout + begin.stderr).includes('Which behavior should B use?'))
  f.rejects(/unresolved questions due before it starts/, 'start', 'B', '--agent', 'executor-B')
  assert.equal(f.state().tasks.A.state, 'running', 'the source task proceeds while the question is scheduled for later')
})

test('beforePhase deadlines become overdue when any task in that phase starts planning in task mode', t => {
  const f = fixture(t, { run: 'task-phase-deadline', planningMode: 'task',
    phases: [{ id: 'F0', title: 'Source' }, { id: 'F1', title: 'First target' }, { id: 'F2', title: 'Second target' }],
    tasks: [{ id: 'A', title: 'Source', phase: 'F0' }, { id: 'B', title: 'Same phase target', phase: 'F1' },
      { id: 'C', title: 'Other phase', phase: 'F2' }] })
  f.planTask('A', { openQuestions: [{ question: 'Which policy applies before F1 planning?', blocking: false,
    decideBy: { beforePhase: 'F1' } }] })
  f.planTask('B')
  assert.match(f.ok('status').stdout, /open question A:plan:[a-f0-9]{12} \(overdue, before phase F1\)/)
  f.rejects(/unresolved questions due before it starts/, 'start', 'B', '--agent', 'executor-B')
  f.planTask('C')
  f.ok('start', 'C', '--agent', 'executor-C')
  assert.equal(f.state().tasks.C.state, 'running', 'a deadline for F1 does not gate work in F2')
})

test('future deadlines gate starts after normal or skipped discussion and planning across task/phase modes', t => {
  for (const deadlineKind of ['beforeTask', 'beforePhase']) {
    for (const planningMode of ['task', 'phase']) {
      for (const gate of ['discussion', 'planning']) {
        for (const outcome of ['normal', 'skipped']) {
          const run = `deadline-${deadlineKind}-${planningMode}-${gate}-${outcome}`
          const phases = [{ id: 'F1', title: 'Source' }, { id: 'F2', title: 'Target' }]
          const f = fixture(t, { run, planningMode, phases,
            tasks: [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target', phase: 'F2' }] })
          const decideBy = deadlineKind === 'beforeTask' ? { beforeTask: 'B' } : { beforePhase: 'F2' }
          const openQuestion = { question: `${run} needs a decision before dispatch`, blocking: false, decideBy }
          if (planningMode === 'task') f.planTask('A', { openQuestions: [openQuestion] })
          else phasePlan(f, 'F1', { A: [openQuestion] })
          const questionRef = f.state().tasks.A.taskPlan.openQuestions[0].questionRef

          // Uma pergunta da fase deve impedir seu fechamento, inclusive quando a discussao foi dispensada.
          if (planningMode === 'phase' && deadlineKind === 'beforePhase' &&
              !(gate === 'planning' && outcome === 'skipped')) {
            let command, artifact
            if (gate === 'discussion' && outcome === 'normal') {
              f.ok('begin-phase-discussion', 'F2')
              const round = f.state().phaseWorkflows.F2.discussionAttempts.at(-1)
              artifact = join(f.root, 'F2-discovery.json')
              writeFileSync(artifact, JSON.stringify(phaseDiscoveryValue('F2', round)))
              command = ['finish-phase-discussion', 'F2', '--context', artifact]
            } else {
              f.ok('skip-phase-discussion', 'F2', '--reason', 'Decisao explicita do usuario', '--confirmed-by-user')
              f.ok('plan-phase', 'F2', '--agent', 'planner-F2')
              const round = f.state().phaseWorkflows.F2.planningAttempts.at(-1)
              artifact = join(f.root, 'F2-plans'); mkdirSync(artifact)
              writeFileSync(join(artifact, 'task-plan-B.json'), JSON.stringify(f.basePlan('B', {
                phaseBinding: { phaseId: 'F2', discussionRoundId: round.discussionRoundId, plannerRound: round.n },
                unresolvedInputs: [],
              })))
              command = ['finish-phase-planning', 'F2', '--plan-dir', artifact]
            }
            const before = f.state(), events = f.events()
            f.rejects(new RegExp(questionRef), ...command)
            assert.deepEqual(f.state(), before); assert.deepEqual(f.events(), events)
            assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
            f.rejects(/unresolved questions|planning/, 'start', 'B', '--agent', `executor-${run}`)
            assert.equal(f.state().tasks.B.attempts.length, 0)
            continue
          }

          if (planningMode === 'task') {
            if (gate === 'discussion' && outcome === 'skipped')
              f.ok('skip-discussion', 'B', '--reason', 'The approved decision skips discussion', '--confirmed-by-user')
            else if (gate === 'discussion' || (gate === 'planning' && outcome === 'skipped'))
              f.discuss('B')
            if (gate === 'discussion' && outcome === 'normal') {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              f.planTaskAfterDiscussion('B')
            } else if (gate === 'discussion' && outcome === 'skipped') {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              f.planTaskAfterDiscussion('B')
            } else if (gate === 'planning' && outcome === 'normal') {
              f.planTask('B')
            } else {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              f.ok('skip-planning', 'B', '--reason', 'The approved decision skips planning', '--confirmed-by-user')
            }
          } else {
            if (outcome === 'skipped' && (gate === 'discussion' || deadlineKind === 'beforePhase'))
              f.ok('skip-phase-discussion', 'F2', '--reason', 'The approved decision skips phase discussion', '--confirmed-by-user')
            else {
              f.ok('begin-phase-discussion', 'F2')
              finishPhaseDiscussion(f, 'F2')
            }
            if (gate === 'discussion' && outcome === 'normal') {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              planPhase(f, 'F2')
            } else if (gate === 'discussion' && outcome === 'skipped') {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              planPhase(f, 'F2')
            } else if (gate === 'planning' && outcome === 'normal') {
              planPhase(f, 'F2')
            } else {
              assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`))
              f.ok('skip-phase-planning', 'F2', '--reason', 'The approved decision skips phase planning', '--confirmed-by-user')
            }
          }

          assert.match(f.ok('status').stdout, new RegExp(`open question ${questionRef} \\(overdue`),
            `${deadlineKind}/${planningMode}/${gate}/${outcome} should report the question as overdue`)
          f.rejects(/unresolved questions due before it starts/, 'start', 'B', '--agent', `executor-${run}`)
          assert.notEqual(f.state().tasks.B.state, 'running')
        }
      }
    }
  }
})

test('task planning rejects unanswered deadlines after targets start without changing state or events', t => {
  for (const deadlineKind of ['beforeTask', 'beforePhase']) {
    for (const targetState of ['running', 'done']) {
      const run = `late-${deadlineKind}-${targetState}`
      const f = fixture(t, { run, planningMode: 'task',
        phases: [{ id: 'F1', title: 'Source' }, { id: 'F2', title: 'Target' }],
        tasks: [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target', phase: 'F2' }] })
      f.planTask('B')
      f.ok('start', 'B', '--agent', 'executor-B')
      if (targetState === 'done') {
        f.ok('validate', 'B', '--ok', '--evidence', 'The approved check passed.', '--cwd', f.project)
        f.ok('done', 'B')
      }
      f.discuss('A')
      f.ok('plan-task', 'A', '--agent', 'planner-A')
      const planPath = join(f.root, `${run}-late-plan.json`)
      const decideBy = deadlineKind === 'beforeTask' ? { beforeTask: 'B' } : { beforePhase: 'F2' }
      writeFileSync(planPath, JSON.stringify(f.basePlan('A', { openQuestions: [
        { question: `${run} was not answered before its target began`, blocking: false, decideBy },
      ] })))
      const stateBefore = f.stateBytes(), eventsBefore = f.eventBytes()
      const rejected = f.rejects(/has an expired deadline/, 'finish-planning', 'A', '--plan', planPath)
      assert.match(rejected.stdout + rejected.stderr, /task A plan open question 1/)
      assert.ok((rejected.stdout + rejected.stderr).includes(`${run}-late-plan.json`))
      assert.ok((rejected.stdout + rejected.stderr).includes(deadlineKind === 'beforeTask' ? 'before task B' : 'before phase F2'))
      assert.deepEqual(f.stateBytes(), stateBefore, `${run}: rejection must leave state bytes unchanged`)
      assert.deepEqual(f.eventBytes(), eventsBefore, `${run}: rejection must leave event bytes unchanged`)
    }
  }
})

test('phase planning atomically rejects a late beforePhase question before saving any task plan', t => {
  const f = fixture(t, { run: 'late-phase-batch', planningMode: 'phase', phases: [
    { id: 'P1', title: 'Source' }, { id: 'P2', title: 'Target' },
  ], tasks: [{ id: 'A', title: 'Source one', phase: 'P1' }, { id: 'C', title: 'Source two', phase: 'P1' },
    { id: 'B', title: 'Target', phase: 'P2' }] })
  phasePlan(f, 'P2')
  f.ok('start', 'B', '--agent', 'executor-B')
  f.ok('begin-phase-discussion', 'P1')
  finishPhaseDiscussion(f, 'P1')
  f.ok('plan-phase', 'P1', '--agent', 'planner-P1')
  const round = f.state().phaseWorkflows.P1.planningAttempts.at(-1)
  const planDir = join(f.root, 'late-phase-plans')
  mkdirSync(planDir)
  for (const id of round.targets) {
    const binding = { phaseId: 'P1', discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    const openQuestions = id === 'A' ? [{ question: 'What did P2 need before starting?', blocking: false,
      decideBy: { beforePhase: 'P2' } }] : []
    writeFileSync(join(planDir, `task-plan-${id}.json`), JSON.stringify(f.basePlan(id, {
      phaseBinding: binding, unresolvedInputs: [], openQuestions,
    })))
  }
  const stateBefore = f.stateBytes(), eventsBefore = f.eventBytes()
  const rejected = f.rejects(/has an expired deadline/, 'finish-phase-planning', 'P1', '--plan-dir', planDir)
  assert.match(rejected.stdout + rejected.stderr, /task-plan-A\.json: task A plan open question 1.*before phase P2/)
  assert.deepEqual(f.stateBytes(), stateBefore, 'the rejected phase batch must leave state bytes unchanged')
  assert.deepEqual(f.eventBytes(), eventsBefore, 'the rejected phase batch must leave event bytes unchanged')
  assert.equal(f.state().tasks.A.taskPlan, undefined)
  assert.equal(f.state().tasks.C.taskPlan, undefined)
})

test('lote identifica todos os artefatos inválidos em inglês e pt-BR e preserva o estado até a correção', t => {
  for (const lang of ['en', 'pt-BR']) {
    const f = fixture(t, { run: `question-artifacts-${lang}`, lang, requireReview: true, planningMode: 'phase',
      phases: [{ id: 'P1', title: 'Entregas' }], tasks: ['T1', 'T2', 'T3'].map(id => ({ id, title: id, phase: 'P1' })) })
    f.ok('begin-phase-discussion', 'P1')
    finishPhaseDiscussion(f, 'P1')
    f.ok('plan-phase', 'P1', '--agent', 'planejador')
    const round = f.state().phaseWorkflows.P1.planningAttempts.at(-1)
    const planDir = join(f.root, 'plans')
    mkdirSync(planDir)
    for (const id of round.targets) {
      const openQuestions = id === 'T1' ? [] : [{ question: 'Qual regra vale?', blocking: false,
        decideBy: id === 'T2' ? { beforeTask: 'inexistente' } : { beforeTask: 'T3' } }]
      writeFileSync(join(planDir, `task-plan-${id}.json`), JSON.stringify(f.basePlan(id, {
        phaseBinding: { phaseId: 'P1', discussionRoundId: round.discussionRoundId, plannerRound: round.n },
        unresolvedInputs: round.requiredInputs[id], openQuestions,
      })))
    }
    const stateBefore = f.stateBytes(), eventsBefore = f.eventBytes()
    const rejected = f.rejects(/task-plan-T3\.json/, 'finish-phase-planning', 'P1', '--plan-dir', planDir)
    const output = rejected.stdout + rejected.stderr
    assert.match(output, /task-plan-T2\.json/)
    assert.match(output, /beforeTask/)
    assert.match(output, lang === 'en' ? /task T3 plan open question 1/ : /pergunta aberta 1 do plano da tarefa T3/)
    assert.match(output, /Qual regra vale\?/)
    assert.ok(output.includes(join(planDir, 'task-plan-T3.json')))
    assert.deepEqual(f.stateBytes(), stateBefore)
    assert.deepEqual(f.eventBytes(), eventsBefore)
    for (const id of ['T2', 'T3']) {
      const path = join(planDir, `task-plan-${id}.json`), plan = JSON.parse(readFileSync(path, 'utf8'))
      if (id === 'T2') plan.openQuestions = []
      else plan.openQuestions[0].answer = 'Regra confirmada.'
      writeFileSync(path, JSON.stringify(plan))
    }
    f.ok('finish-phase-planning', 'P1', '--plan-dir', planDir)
    assert.equal(f.state().phaseWorkflows.P1.state, 'planned')
    assert.equal(f.state().tasks.T3.taskPlan.openQuestions[0].answer, 'Regra confirmada.')
    assert.equal(f.state().tasks.T3.attempts.length, 0, 'O reparo não inicia uma tentativa artificial.')
    assert.equal(f.state().plan.requireReview, true)
  }
})

test('legacy overdue questions block validate --ok and done in task and phase deadline modes', t => {
  for (const deadlineKind of ['beforeTask', 'beforePhase']) {
    const phases = [{ id: 'F1', title: 'Source' }, { id: 'F2', title: 'Target' }]
    const tasks = [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target', phase: 'F2' }]
    const decideBy = deadlineKind === 'beforeTask' ? { beforeTask: 'B' } : { beforePhase: 'F2' }
    const validate = fixture(t, { run: `legacy-overdue-validate-${deadlineKind}`, planningMode: 'task', phases, tasks })
    validate.planTask('A')
    validate.planTask('B')
    validate.ok('start', 'B', '--agent', 'executor-B')
    addLegacyOverdueQuestion(validate, decideBy)
    const validateState = validate.stateBytes(), validateEvents = validate.eventBytes()
    validate.rejects(/unresolved questions due before it starts/, 'validate', 'B', '--ok', '--evidence', 'The approved check passed.')
    assert.deepEqual(validate.stateBytes(), validateState, `${deadlineKind}: rejected validate must not change state`)
    assert.deepEqual(validate.eventBytes(), validateEvents, `${deadlineKind}: rejected validate must not append events`)

    const done = fixture(t, { run: `legacy-overdue-done-${deadlineKind}`, planningMode: 'task', phases, tasks })
    done.planTask('A')
    done.planTask('B')
    done.ok('start', 'B', '--agent', 'executor-B')
    done.ok('validate', 'B', '--ok', '--evidence', 'The approved check passed.', '--cwd', done.project)
    addLegacyOverdueQuestion(done, decideBy)
    const doneState = done.stateBytes(), doneEvents = done.eventBytes()
    done.rejects(/unresolved questions due before it starts/, 'done', 'B')
    assert.deepEqual(done.stateBytes(), doneState, `${deadlineKind}: rejected done must not change state`)
    assert.deepEqual(done.eventBytes(), doneEvents, `${deadlineKind}: rejected done must not append events`)
  }
})

test('execution authorization records scope and mode, gates only selected tasks, and sync-plan revokes changed contracts', t => {
  const f = fixture(t, { authorize: false })
  f.planTask('A')
  f.planTask('B')
  const before = f.state(), eventCount = f.events().length
  f.rejects(/requires --confirmed-by-user/, 'authorize', '--scope', 'tasks:A')
  assert.deepEqual(f.state(), before)
  assert.equal(f.events().length, eventCount)

  f.ok('authorize', '--scope', 'tasks:A', '--channel', 'chat', '--confirmed-by-user')
  const authorization = f.state().tasks.A.executionAuthorization
  assert.equal(authorization.scope, 'tasks:A')
  assert.equal(authorization.mode, 'auto')
  assert.equal(authorization.channel, 'chat')
  assert.ok(authorization.at)
  const readyAuto = f.ok('ready').stdout
  assert.match(readyAuto, /A  Source  \[ready · authorized auto\].*start A --agent <executor>/)
  assert.match(readyAuto, /run before dispatch: node ".*engine\.mjs" start A --agent <executor> --run ".+"/)
  assert.match(readyAuto, /If start fails, do not dispatch/)
  assert.match(readyAuto, /B  Target  \[ready · authorization required\].*ask user to authorize/)
  assert.doesNotMatch(readyAuto, /run before dispatch:.*start B/)
  f.rejects(/no execution authorization/, 'start', 'B', '--agent', 'executor-B')
  f.ok('authorize', '--scope', 'tasks:B', '--mode', 'manual', '--confirmed-by-user')
  assert.equal(f.state().tasks.B.executionAuthorization.mode, 'manual')
  assert.match(f.ok('status').stdout, /B.*authorized manual.*ask user before dispatching B/)

  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  const changed = structuredClone(f.plan)
  changed.tasks.find(task => task.id === 'A').title = 'Source contract changed'
  f.savePlan(changed)
  f.ok('sync-plan', '--plan', f.planPath)
  assert.equal(f.state().tasks.A.executionAuthorization, undefined)
  assert.equal(f.state().tasks.A.contractConfirmationRequired.proposed, undefined,
    'ordinary synchronization preserves its existing authorization gate instead of selecting the proposal gate')
  assert.ok(f.state().tasks.B.executionAuthorization)
  f.rejects(/no execution authorization/, 'start', 'A', '--agent', 'executor-A')
  f.ok('start', 'B', '--agent', 'executor-B')
})

test('a run without any recorded authorization scope starts as before, including legacy state without the field', t => {
  const f = fixture(t, { authorize: false })
  f.planTask('A')
  f.planTask('B')
  assert.match(f.ok('ready').stdout, /A  Source  \[ready · no authorization scope recorded\]/)
  const started = f.ok('start', 'A', '--agent', 'executor-A')
  assert.match(started.stdout, /no execution authorization scope is recorded for this run; A started as before/)
  assert.equal(f.state().tasks.A.state, 'running')
  assert.equal(f.state().tasks.A.executionAuthorization, undefined)

  const legacy = f.state()
  delete legacy.authorizations
  f.saveState(legacy)
  f.ok('start', 'B', '--agent', 'executor-B')
  assert.equal(f.state().tasks.B.state, 'running')

  const pt = fixture(t, { authorize: false, run: 'legacy-pt', lang: 'pt-BR' })
  pt.planTask('A')
  assert.match(pt.ok('start', 'A', '--agent', 'executor-A').stdout,
    /nenhum escopo de autorização de execução está registrado nesta execução; A foi iniciada como antes/)
})

test('ready orienta start antes do despacho e start --cwd não abre uma tentativa, em inglês e pt-BR', t => {
  for (const lang of ['en', 'pt-BR']) {
    const f = fixture(t, { run: `dispatch-order-${lang}`, lang })
    const beforePlanning = f.ok('ready').stdout
    assert.doesNotMatch(beforePlanning, /run before dispatch:|execute antes do despacho:/)
    assert.doesNotMatch(beforePlanning, /Register start successfully|Registre start com sucesso/)
    f.planTask('A')
    const before = f.stateBytes(), events = f.eventBytes()
    const ready = f.ok('ready').stdout
    assert.match(ready, new RegExp(`node ".*engine\\.mjs" start A --agent <executor> --run "dispatch-order-${lang}"`))
    assert.match(ready, lang === 'en' ? /If start fails, do not dispatch/ : /Se start falhar, não dispare/)
    const invalid = f.cli('start', 'A', '--agent', 'executor-A', '--cwd', f.project)
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stdout + invalid.stderr, lang === 'en' ? /start does not support --cwd/ : /start não aceita --cwd/)
    assert.deepEqual(f.stateBytes(), before)
    assert.deepEqual(f.eventBytes(), events)
    f.rejects(lang === 'en' ? /not running/ : /não em running/, 'progress', 'A', '--agent', 'executor-A', '--step', '1')
    f.ok('start', 'A', '--agent', 'executor-A')
    f.ok('progress', 'A', '--agent', 'executor-A', '--step', '1')
    assert.equal(f.state().tasks.A.attempts.length, 1)
  }
})

test('a recorded scope refuses tasks outside it, and a freed slot names only authorized ready work', t => {
  const f = fixture(t, { authorize: false, tasks: [{ id: 'A', title: 'Source' }, { id: 'B', title: 'Target' }, { id: 'C', title: 'Outside' }] })
  const capped = f.state()
  capped.plan.maxAgents = 1
  f.saveState(capped)
  for (const id of ['A', 'B', 'C']) f.planTask(id)
  f.ok('authorize', '--scope', 'tasks:A,B', '--confirmed-by-user')
  const before = f.stateBytes()
  f.rejects(/C has no execution authorization/, 'start', 'C', '--agent', 'executor-C')
  assert.deepEqual(f.stateBytes(), before)

  f.ok('start', 'A', '--agent', 'executor-A')
  const review = f.ok('review', 'A', '--agent', 'reviewer-A')
  assert.doesNotMatch(review.stdout, /execution slot freed/)
  f.rejects(/agents busy|executors already running/, 'start', 'B', '--agent', 'executor-B')
  f.ok('validate', 'A', '--ok', '--evidence', 'Approved behavior verified independently', '--cwd', f.project)
  const completed = f.ok('done', 'A')
  assert.match(completed.stdout, /execution slot freed by A \(done\); authorized next: start B --agent <executor>/)
  const freed = f.events().filter(event => event.type === 'slot_freed')
  assert.deepEqual(freed.map(({ freedBy, cause, slots, next }) => ({ freedBy, cause, slots, next })),
    [{ freedBy: 'A', cause: 'done', slots: 1, next: ['B'] }])
  assert.doesNotMatch(completed.stdout, /start C/)

  f.ok('start', 'B', '--agent', 'executor-B')
  const second = f.ok('review', 'B', '--agent', 'reviewer-B')
  assert.doesNotMatch(second.stdout, /execution slot freed/)
  assert.equal(f.events().filter(event => event.type === 'slot_freed').length, 1)
})

test('refresh-contract revokes only the changed task authorization and preserves its acceptance history', t => {
  const f = fixture(t, { run: 'refresh-auth', tasks: [{ id: 'A', title: 'Delivery' }] })
  f.planTask('A')
  const accepted = f.state().tasks.A.executionAuthorization
  const changed = structuredClone(f.plan)
  changed.tasks[0].validation = [{ ...validation[0], expect: 'the updated behavior passes' }]
  f.savePlan(changed)
  const refresh = f.ok('refresh-contract', 'A', '--plan', f.planPath)
  assert.match(refresh.stdout, /execution authorization revoked for A/)
  const task = f.state().tasks.A
  assert.equal(task.executionAuthorization, undefined)
  assert.deepEqual(task.authorizationHistory.at(-1), { ...accepted, revokedAt: task.authorizationHistory.at(-1).revokedAt,
    revokeReason: 'refresh-contract changed this task validation contract' })
  assert.ok(task.authorizationHistory.at(-1).revokedAt)
  assert.equal(f.events().at(-1).type, 'task_contract_refreshed')
  assert.equal(f.events().at(-1).authorizationRevoked, true)
  f.rejects(/no execution authorization/, 'start', 'A', '--agent', 'executor-A')
  f.ok('authorize', '--scope', 'tasks:A', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor-A')
})

test('manual authorization confirms every dispatch, retry and active resume, while auto stays unprompted', t => {
  const f = fixture(t, { run: 'manual-dispatch', tasks: [{ id: 'A', title: 'Delivery' }] })
  f.planTask('A')
  f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
  const beforeStart = f.state(), beforeEvents = f.events()
  f.rejects(/requires --confirmed-by-user before dispatch/, 'start', 'A', '--agent', 'executor-1')
  assert.deepEqual(f.state(), beforeStart)
  assert.deepEqual(f.events(), beforeEvents)
  f.ok('start', 'A', '--agent', 'executor-1', '--confirmed-by-user')
  let task = f.state().tasks.A
  const dispatch = task.attempts[0].manualDispatchConfirmation
  assert.equal(dispatch.confirmedByUser, true)
  assert.equal(dispatch.authorizationId, task.executionAuthorization.authorizationId)
  assert.ok(dispatch.at)
  assert.equal(f.events().at(-1).manualDispatchConfirmation.confirmedByUser, true)

  f.ok('block', 'A', '--reason', 'Pause before resuming the executor')
  const beforeUnblock = f.state(), unblockEvents = f.events()
  f.rejects(/requires --confirmed-by-user to resume execution/, 'unblock', 'A')
  assert.deepEqual(f.state(), beforeUnblock)
  assert.deepEqual(f.events(), unblockEvents)
  f.ok('unblock', 'A', '--confirmed-by-user')
  task = f.state().tasks.A
  assert.equal(task.attempts[0].manualResumeConfirmation.confirmedByUser, true)
  assert.equal(f.events().at(-1).manualDispatchConfirmation.confirmedByUser, true)
  assert.equal(task.attempts[0].manualConfirmations.filter(entry => entry.action === 'resume').length, 1)

  const beforeReview = f.state(), reviewEvents = f.events()
  f.rejects(/requires --confirmed-by-user before dispatch/, 'review', 'A', '--agent', 'reviewer-A')
  assert.deepEqual(f.state(), beforeReview)
  assert.deepEqual(f.events(), reviewEvents)
  f.ok('review', 'A', '--agent', 'reviewer-A', '--confirmed-by-user')
  assert.equal(f.state().tasks.A.attempts[0].manualReviewConfirmation.confirmedByUser, true)
  assert.equal(f.events().at(-1).manualDispatchConfirmation.confirmedByUser, true)

  const olderState = f.state()
  delete olderState.tasks.A.attempts[0].manualConfirmations
  f.saveState(olderState)
  f.ok('block', 'A', '--reason', 'Pause after review before the second resume')
  f.ok('unblock', 'A', '--confirmed-by-user')
  task = f.state().tasks.A
  const confirmationHistory = task.attempts[0].manualConfirmations
  assert.deepEqual(confirmationHistory.map(entry => entry.action), ['dispatch', 'resume', 'review', 'resume'])
  const confirmationTimes = confirmationHistory.map(entry => Date.parse(entry.at))
  assert.ok(confirmationTimes.every((time, index) => index === 0 || confirmationTimes[index - 1] <= time),
    'legacy scalar confirmations merge into chronological order')
  assert.deepEqual(task.attempts[0].manualResumeConfirmation,
    (({ action, ...confirmation }) => confirmation)(confirmationHistory.filter(entry => entry.action === 'resume').at(-1)))
  assert.equal(f.events().filter(event => event.type === 'task_unblock' && event.manualDispatchConfirmation).length, 2)
  f.ok('fail', 'A', '--reason', 'The reviewer found a real defect')
  const beforeRetry = f.state(), retryEvents = f.events()
  f.rejects(/requires --confirmed-by-user before retry/, 'retry', 'A')
  assert.deepEqual(f.state(), beforeRetry)
  assert.deepEqual(f.events(), retryEvents)
  f.ok('retry', 'A', '--confirmed-by-user')
  task = f.state().tasks.A
  assert.equal(task.attempts[0].manualRetryConfirmation.confirmedByUser, true)
  assert.equal(f.events().at(-1).manualRetryConfirmation.confirmedByUser, true)
  const beforeSecondStart = f.state()
  f.rejects(/requires --confirmed-by-user before dispatch/, 'start', 'A', '--agent', 'executor-2')
  assert.deepEqual(f.state(), beforeSecondStart)
  f.ok('start', 'A', '--agent', 'executor-2', '--confirmed-by-user')
  assert.equal(f.state().tasks.A.attempts[1].manualDispatchConfirmation.confirmedByUser, true)

  const auto = fixture(t, { run: 'auto-dispatch', tasks: [{ id: 'A', title: 'Automatic' }] })
  auto.planTask('A')
  auto.ok('start', 'A', '--agent', 'executor-auto')
  assert.equal(auto.state().tasks.A.attempts[0].manualDispatchConfirmation, undefined)
})

test('manual confirmation backfill distinguishes same-time receipts by channel', t => {
  const f = fixture(t, { run: 'manual-confirmation-channel', tasks: [{ id: 'A', title: 'Delivery' }] })
  f.planTask('A')
  f.ok('authorize', '--scope', 'tasks:A', '--mode', 'manual', '--confirmed-by-user')
  f.ok('start', 'A', '--agent', 'executor-A', '--confirmed-by-user')
  const state = f.state(), attempt = state.tasks.A.attempts[0]
  const dispatch = attempt.manualDispatchConfirmation
  const sameTime = { authorizationId: dispatch.authorizationId, confirmedByUser: true, at: dispatch.at }
  attempt.manualConfirmations.push({ action: 'resume', ...sameTime, channel: 'chat' })
  attempt.manualResumeConfirmation = { ...sameTime, channel: 'cli' }
  f.saveState(state)
  f.ok('block', 'A', '--reason', 'Backfill legacy channel evidence')
  f.ok('unblock', 'A', '--confirmed-by-user', '--channel', 'web')
  const receipts = f.state().tasks.A.attempts[0].manualConfirmations
    .filter(entry => entry.action === 'resume' && entry.at === dispatch.at)
  assert.deepEqual(receipts.map(entry => entry.channel), ['chat', 'cli'])
})

test('done announces a newly eligible phase once without starting its discussion', t => {
  const f = fixture(t, { run: 'phase-done', phases: [{ id: 'F1', title: 'First' }, { id: 'F2', title: 'Second' }],
    tasks: [{ id: 'A', title: 'First task', phase: 'F1' }, { id: 'B', title: 'Second task', phase: 'F2', deps: ['A'] }] })
  phasePlan(f, 'F1')
  f.ok('start', 'A', '--agent', 'executor-A')
  f.ok('validate', 'A', '--ok', '--evidence', 'Behavior passes', '--cwd', f.project)
  assert.match(f.ok('done', 'A').stdout, /phase F2 is eligible for discussion; tasks: B/)
  const eligible = f.events().filter(event => event.type === 'phase_eligible')
  assert.deepEqual(eligible.map(({ phase, tasks, cause }) => ({ phase, tasks, cause })), [
    { phase: 'F2', tasks: ['B'], cause: 'done' },
  ])
  assert.equal(f.state().phaseWorkflows.F2.state, 'pending')
  assert.equal(f.state().phaseWorkflows.F2.discussionAttempts.length, 0)
  f.ok('status')
  assert.equal(f.events().filter(event => event.type === 'phase_eligible').length, 1)
})

test('skip announces a newly eligible phase', t => {
  const f = fixture(t, { run: 'phase-skip', phases: [{ id: 'F1', title: 'First' }, { id: 'F2', title: 'Second' }],
    tasks: [{ id: 'A', title: 'First task', phase: 'F1' }, { id: 'B', title: 'Second task', phase: 'F2', deps: ['A'] }] })
  assert.match(f.ok('skip', 'A', '--reason', 'The approved plan waives this task').stdout, /phase F2 is eligible for discussion; tasks: B/)
  const eligible = f.events().filter(event => event.type === 'phase_eligible')
  assert.deepEqual(eligible.map(({ phase, tasks, cause }) => ({ phase, tasks, cause })), [
    { phase: 'F2', tasks: ['B'], cause: 'skip' },
  ])
  assert.equal(f.state().phaseWorkflows.F2.state, 'pending')
})

test('sync-plan announces a newly eligible phase once', t => {
  const f = fixture(t, { run: 'phase-sync', phases: [{ id: 'F1', title: 'First' }, { id: 'F2', title: 'Second' }],
    tasks: [{ id: 'A', title: 'First task', phase: 'F1' }, { id: 'B', title: 'Second task', phase: 'F2', deps: ['A'] }] })
  const changed = structuredClone(f.plan)
  changed.tasks.find(task => task.id === 'B').deps = []
  f.savePlan(changed)
  assert.match(f.ok('sync-plan', '--plan', f.planPath).stdout, /phase F2 is eligible for discussion; tasks: B/)
  f.ok('sync-plan', '--plan', f.planPath)
  const eligible = f.events().filter(event => event.type === 'phase_eligible')
  assert.deepEqual(eligible.map(({ phase, tasks, cause }) => ({ phase, tasks, cause })), [
    { phase: 'F2', tasks: ['B'], cause: 'sync-plan' },
  ])
  assert.equal(f.state().phaseWorkflows.F2.state, 'pending')
})

test('block questions and repeated options are saved, answered into history, and clear on resume', t => {
  const f = fixture(t, { tasks: [{ id: 'A', title: 'Blocked task' }] })
  f.ok('block', 'A', '--reason', 'Needs a product decision', '--question', 'Which policy applies?',
    '--option', 'Keep current', '--option', 'Adopt proposed')
  const blocked = f.state().tasks.A
  assert.equal(blocked.blockQuestion, 'Which policy applies?')
  assert.deepEqual(blocked.blockOptions, ['Keep current', 'Adopt proposed'])
  const before = f.state(), events = f.events()
  f.rejects(/needs --answer/, 'unblock', 'A')
  assert.deepEqual(f.state(), before)
  assert.deepEqual(f.events(), events)
  f.ok('unblock', 'A', '--answer', 'Keep current')
  const resumed = f.state().tasks.A
  assert.equal(resumed.blockQuestion, undefined)
  assert.equal(resumed.blockOptions, undefined)
  assert.deepEqual(resumed.blockHistory[0], {
    reason: 'Needs a product decision', question: 'Which policy applies?', answer: 'Keep current', at: resumed.blockHistory[0].at,
  })
  assert.ok(resumed.blockHistory[0].at)

  f.ok('block', 'A', '--reason', 'Legacy style pause')
  f.ok('unblock', 'A')
  assert.equal(f.state().tasks.A.blockHistory.at(-1).reason, 'Legacy style pause')
})

test('new block and unblock validation errors are translated to pt-BR', t => {
  const f = fixture(t, { run: 'block-translation', lang: 'pt-BR', tasks: [{ id: 'A', title: 'Blocked task' }] })
  f.rejects(/block --option exige --question/, 'block', 'A', '--reason', 'Escolha necessária', '--option', 'Manter')
  f.ok('block', 'A', '--reason', 'Escolha necessária', '--question', 'Qual política?')
  f.rejects(/unblock exige --answer/, 'unblock', 'A')
})

for (const lang of ['en', 'pt-BR']) test(`decisão de planejamento de outra tarefa não resolve pergunta para o usuário agora em ${lang}`, t => {
  // Uma pergunta para o usuário agora só se resolve com a resposta dele (answer-question ou discussão); o plano de
  // outra tarefa não pode respondê-la por resolvesQuestion. Planos gravados antes da regra conservam o caminho antigo.
  const f = fixture(t, { run: `user-now-resolution-${lang}`, lang })
  f.planTask('A', { openQuestions: [{ question: 'Which retention period applies?', blocking: false, decideBy: 'user-now' }] })
  const ref = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  const refusal = f.rejects(new RegExp(ref), 'start', 'A', '--agent', 'executor-A')
  assert.doesNotMatch(refusal.stdout + refusal.stderr, /planning decisions|decisões da discussão ou do planejamento/)
  assert.match(refusal.stdout + refusal.stderr, lang === 'en' ? /answer-question <ref>/ : /registre a resposta literal com answer-question <ref>/)
  f.discuss('B')
  f.ok('plan-task', 'B', '--agent', 'planner-B')
  const path = join(f.root, 'B-resolution-plan.json')
  writeFileSync(path, JSON.stringify(f.basePlan('B', { decisions: [{ question: 'Which retention period applies?', answer: '30 days', resolvesQuestion: ref }] })))
  const before = f.stateBytes()
  const rejected = f.rejects(lang === 'en' ? /is for the user now; a planning decision cannot resolve it/ : /é para o usuário agora; uma decisão do planejamento não pode resolvê-la/,
    'finish-planning', 'B', '--plan', path)
  assert.match(rejected.stdout + rejected.stderr, new RegExp(`answer-question ${ref}`))
  assert.deepEqual(f.stateBytes(), before)
  f.rejects(new RegExp(ref), 'start', 'A', '--agent', 'executor-A')
  // Contraprova legada: sem a marca no plano de A, a decisão do planejamento continua resolvendo como antes.
  const legacy = f.state(); delete legacy.tasks.A.taskPlan.userNowAnswerRule; f.saveState(legacy)
  f.ok('finish-planning', 'B', '--plan', path)
  assert.equal(f.state().questionResolutions.at(-1).questionRef, ref)
  f.ok('start', 'A', '--agent', 'executor-A')
})

test('answer-question resolve a pergunta para o usuário agora que o planejamento não pode resolver', t => {
  const f = fixture(t, { run: 'user-now-answer' })
  f.planTask('A', { openQuestions: [{ question: 'Which retention period applies?', blocking: false, decideBy: 'user-now' }] })
  const ref = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  f.ok('answer-question', ref, '--answer', '30 days', '--confirmed-by-user')
  assert.equal(f.state().questionResolutions.at(-1).confirmedByUser, true)
  f.ok('start', 'A', '--agent', 'executor-A')
})

for (const lang of ['en', 'pt-BR']) test(`orientação para pergunta do usuário agora aponta answer-question, não decisões do plano, em ${lang}`, t => {
  // A próxima ação e a lista mostrada na discussão não mandam o planejador resolver por resolvesQuestion uma pergunta
  // que só o usuário pode responder.
  const f = fixture(t, { run: `user-now-guidance-${lang}`, lang })
  f.planTask('A', { openQuestions: [{ question: 'Which retention period applies?', blocking: false, decideBy: 'user-now' }] })
  const ref = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  const advice = lang === 'en'
    ? `ask the user and record the answer to ${ref} with answer-question <ref> --answer "..." --confirmed-by-user`
    : `pergunte ao usuário e registre a resposta de ${ref} com answer-question <ref> --answer "..." --confirmed-by-user`
  const status = f.ok('status').stdout
  assert.ok(status.includes(advice), status)
  assert.doesNotMatch(status, new RegExp(`resolve due questions ${ref}|resolva as perguntas vencidas ${ref}`))
  // Contraprova legada: sem a marca, a orientação antiga continua.
  const current = f.state(), legacy = structuredClone(current)
  delete legacy.tasks.A.taskPlan.userNowAnswerRule; f.saveState(legacy)
  const legacyStatus = f.ok('status').stdout
  assert.ok(legacyStatus.includes(lang === 'en' ? `resolve due questions ${ref} before dispatch` : `resolva as perguntas vencidas ${ref} antes do despacho`), legacyStatus)
  assert.doesNotMatch(legacyStatus, /answer-question <ref>/)
  f.saveState(current)
  const discussion = f.ok('begin-discussion', 'A').stdout
  assert.match(discussion, lang === 'en' ? /questions for the user now; a plan cannot resolve them/ : /perguntas para o usuário agora; um plano não pode resolvê-las/)
  assert.match(discussion, new RegExp(`${ref} \\(from A\\)`))
  assert.doesNotMatch(discussion, /decisions\[\]\.resolvesQuestion/)
})

for (const lang of ['en', 'pt-BR']) test(`próxima ação de pergunta do usuário agora leva ao start seguida ao pé da letra em ${lang}`, t => {
  // Com só perguntas para o usuário agora vencidas, a próxima ação orienta answer-question e não reabre a discussão,
  // que descartaria o plano válido; seguida literalmente, ela leva ao start.
  const f = fixture(t, { run: `user-now-literal-${lang}`, lang,
    tasks: [{ id: 'A', title: 'Source' }, { id: 'B', title: 'Target' }, { id: 'C', title: 'Report' }] })
  // Linha da tarefa no status: "  A  ready ... → próxima ação".
  const suggestion = (output, id) => output.split('\n').find(line => line.startsWith(`  ${id}  `) && line.includes('→'))?.split('→')[1] ?? ''
  f.planTask('A', { openQuestions: [{ question: 'Which retention period applies?', blocking: false, decideBy: 'user-now' }] })
  const ref = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  const advice = suggestion(f.ok('status').stdout, 'A')
  assert.doesNotMatch(advice, /begin-discussion|begin-phase-discussion/)
  assert.ok(advice.includes('answer-question <ref> --answer "..." --confirmed-by-user') && advice.includes(ref), advice)
  f.ok('answer-question', ref, '--answer', '30 days', '--confirmed-by-user')
  assert.match(suggestion(f.ok('status').stdout, 'A'), /start A --agent <executor>/)
  f.ok('start', 'A', '--agent', 'executor-A')
  // Um plano novo que repete literalmente a resposta confirmada pelo usuário conta como verificado; outra resposta, não.
  f.planTask('C', { openQuestions: [{ question: 'Which retention period applies?', answer: '30 days', blocking: false, decideBy: 'user-now' }] })
  f.planTask('B', { openQuestions: [{ question: 'Which retention period applies?', answer: '60 days', blocking: false, decideBy: 'user-now' }] })
  const status = f.ok('status').stdout
  assert.doesNotMatch(suggestion(status, 'C'), /answer-question/)
  assert.ok(suggestion(status, 'B').includes(f.state().tasks.B.taskPlan.openQuestions[0].questionRef), status)
})

for (const lang of ['en', 'pt-BR']) test(`decisão de rodada anterior da fase continua valendo após nova rodada em ${lang}`, t => {
  // No modo por fase, a decisão tomada com o usuário numa rodada anterior da discussão da fase continua valendo depois
  // de uma nova rodada, igual ao modo por tarefa: o status, o start e o painel tratam a pergunta como resolvida.
  const phases = [{ id: 'F1', title: 'Source' }]
  const f = fixture(t, { run: `phase-previous-round-${lang}`, lang, phases, tasks: [{ id: 'A', title: 'Source', phase: 'F1' }, { id: 'B', title: 'Target', phase: 'F1' }] })
  f.ok('begin-phase-discussion', 'F1')
  finishPhaseDiscussion(f, 'F1', [{ question: 'Which retention period applies?', answer: '30 days' }])
  f.ok('begin-phase-discussion', 'F1')
  finishPhaseDiscussion(f, 'F1')
  assert.equal(f.state().phaseWorkflows.F1.discussionAttempts.length, 2)
  planPhase(f, 'F1', {
    A: [{ question: 'Which retention period applies?', answer: '30 days', blocking: false, decideBy: 'user-now' }],
    B: [{ question: 'Which retention period applies?', answer: '60 days', blocking: false, decideBy: 'user-now' }],
  })
  const runDirectory = join(f.root, '.specs', 'graph', `phase-previous-round-${lang}`)
  // O painel recebe do servidor só a pergunta cuja resposta não repete a decisão da rodada anterior.
  assert.deepEqual(pendingUserAnswers(hydrateDiscoveries(f.state(), runDirectory)), { B: [0] })
  const status = f.ok('status').stdout
  const line = id => status.split('\n').find(item => item.startsWith(`  ${id}  `) && item.includes('→')) ?? ''
  assert.doesNotMatch(line('A'), /answer-question/)
  assert.ok(line('B').includes(f.state().tasks.B.taskPlan.openQuestions[0].questionRef), status)
  f.ok('start', 'A', '--agent', 'executor-A')
  f.rejects(new RegExp(f.state().tasks.B.taskPlan.openQuestions[0].questionRef), 'start', 'B', '--agent', 'executor-B')
})

for (const lang of ['en', 'pt-BR']) test(`resumo do plano cita answer-question para pergunta do usuário agora em ${lang}`, t => {
  const f = fixture(t, { run: `planned-summary-${lang}`, lang })
  f.discuss('A')
  f.ok('plan-task', 'A', '--agent', 'planner-A')
  const path = join(f.root, 'A-summary-plan.json')
  writeFileSync(path, JSON.stringify(f.basePlan('A', { openQuestions: [{ question: 'Which retention period applies?', blocking: false, decideBy: 'user-now' }] })))
  const output = f.ok('finish-planning', 'A', '--plan', path).stdout
  const ref = f.state().tasks.A.taskPlan.openQuestions[0].questionRef
  assert.ok(output.includes(lang === 'en'
    ? `ask the user and record the answer to ${ref} with answer-question <ref> --answer "..." --confirmed-by-user`
    : `pergunte ao usuário e registre a resposta de ${ref} com answer-question <ref> --answer "..." --confirmed-by-user`), output)
})
