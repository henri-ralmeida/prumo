import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { businessContract } from './contract-drift.mjs'
import { AuditError, CONFIRM_BEFORE_FIX, auditAgentsInUse, functionalCheck, graphClosed, openAuditAttempt } from './security-audit.mjs'
import { investigationGuide, isolationDirectory, readFindingProofs, readSettlement } from './investigation.mjs'
import { deliveredTasks, deliveryClosed, findingProofs, inPrumo, heldDeps, holdableTasks, isProven, openDoubts, readHeldTasks, requiresProof, settleFinding } from './specialist-findings.mjs'
import { specialistPhaseId } from './task-identifiers.mjs'
import { planTaskFromState } from './validation.mjs'

export const QA_FINDING_TAG = /^qa-finding:\d+:/
const tagFor = (attempt, id) => 'qa-finding:' + attempt + ':' + id
const hasText = value => typeof value === 'string' && value.trim().length > 0
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const jsonValue = value => JSON.parse(JSON.stringify(value))
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function delivery(state, approved) {
  // A report keeps describing the delivery it approved when only the security corrections of that delivery were added afterwards.
  const tasks = approved ? deliveredTasks(state, 'qa', approved.tasks.map(task => task.id)) : Object.values(state.tasks)
  const added = new Set(Object.values(state.tasks).filter(task => !tasks.includes(task)).map(task => task.phase))
  return jsonValue({
    run: state.run,
    context: businessContract(state.plan, {}).plan,
    project: state.plan.cwd,
    phases: (state.plan.phases ?? []).filter(phase => !added.has(phase.id) || approved.phases.some(item => item.id === phase.id)),
    tasks: tasks.map(task => {
      const review = task.validations?.at(-1)
      return {
        ...businessContract(state.plan, task).task,
        state: task.state, summary: task.summary, validationSummary: task.validationSummary,
        decisions: [...(task.discovery?.decisions ?? []), ...(task.taskPlan?.decisions ?? [])],
        skipReason: task.skipReason, completionDecision: task.completionDecision,
        review: review && { outcome: review.ok, summary: review.summary, evidence: review.evidence,
          by: review.by, attempt: review.attempt, at: review.at, fingerprint: review.deliveryCheck?.fingerprint },
      }
    }),
  })
}

/* An early report keeps its value while the tasks it evaluated stay the same; the others are expected to move. */
function isCurrent(state, attempt) {
  const { contract } = attempt, now = delivery(state, contract.scope)
  if (!contract.partial) return contract.delivery === digest(now)
  return contract.scope.tasks.filter(inPrumo).every(task => isDeepStrictEqual(now.tasks.find(item => item.id === task.id), task))
}
/* No contrato antecipado, o andamento de uma tarefa aberta não muda o que foi aprovado; o contrato de negócio dela continua valendo. */
const approvedScope = (scope, partial) => !partial || !Array.isArray(scope?.tasks) ? scope : { ...scope, tasks: scope.tasks.map(task => {
  if (['done', 'skipped'].includes(task.state)) return task
  const { state, review, decisions, skipReason, completionDecision, ...business } = task
  return business
}) }
const isClosed = (state, attempt) => deliveryClosed(state, 'qa', attempt.contract.scope.tasks.map(task => task.id))

export function openQaReview(state) {
  const attempt = state.qaReview?.attempts?.at(-1)
  return attempt && !attempt.endedAt ? attempt : null
}

export function proposeQaReview(state, environment, { allowInProgress = false } = {}) {
  const partial = !graphClosed(state)
  if (partial && !allowInProgress) throw new AuditError('Spec QA requires a finished delivery with at least one completed task')
  if (!hasText(environment)) throw new AuditError('Describe the approved test environment with --environment')
  const scope = delivery(state)
  const tasks = scope.tasks.filter(inPrumo)
  if (!tasks.length) throw new AuditError('Spec QA needs at least one task in prumo')
  return {
    schema: 1, run: state.run, delivery: digest(scope), environment: environment.trim(), scope,
    ...(partial ? { partial: true } : {}),
    scenarios: tasks.map(task => ({
      id: 'delivery-' + task.id, tasks: [task.id], behavior: task.title,
      expected: task.validationSummary || task.summary || task.title,
    })),
  }
}

export function startQaReview(state, contract, { agent, at, dispatchOwners, used, cap }) {
  if (openQaReview(state)) throw new AuditError('Spec QA is already reviewing this delivery')
  if (!hasText(agent)) throw new AuditError('qa-start requires --agent <name>')
  const normalized = agent.trim().toLowerCase()
  if (auditAgentsInUse(state, dispatchOwners).has(normalized) || openAuditAttempt(state)?.agent?.trim().toLowerCase() === normalized)
    throw new AuditError('Spec QA requires an independent agent; {0} already worked on the delivery or is running its security review', agent)
  if (used >= cap) throw new AuditError('no agent slot available for Spec QA ({0}/{1} in use)', used, cap)
  const current = proposeQaReview(state, contract?.environment, { allowInProgress: contract?.partial === true })
  if (contract.schema !== current.schema || contract.run !== state.run || contract.partial !== current.partial ||
      contract.delivery !== (contract.partial ? digest(contract.scope) : current.delivery) ||
      !isDeepStrictEqual(approvedScope(contract.scope, contract.partial), approvedScope(current.scope, contract.partial)))
    throw new AuditError('Spec QA contract does not match the current delivery; propose it again')
  const delivered = new Set(current.scenarios.flatMap(scenario => scenario.tasks))
  const ids = new Set(), covered = new Set()
  if (!Array.isArray(contract.scenarios)) throw new AuditError('Spec QA contract requires approved scenarios for the whole delivery')
  const scenarios = contract.scenarios.map(scenario => {
    if (!isRecord(scenario) || typeof scenario.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(scenario.id) || ids.has(scenario.id) ||
        !hasText(scenario.behavior) || !hasText(scenario.expected) || !Array.isArray(scenario.tasks) || !scenario.tasks.length ||
        new Set(scenario.tasks).size !== scenario.tasks.length || scenario.tasks.some(id => !delivered.has(id)))
      throw new AuditError('Each QA scenario needs a unique identifier, delivered tasks, behavior and an expected result')
    ids.add(scenario.id)
    scenario.tasks.forEach(id => covered.add(id))
    return { id: scenario.id, tasks: scenario.tasks, behavior: scenario.behavior, expected: scenario.expected }
  })
  if (covered.size !== delivered.size) throw new AuditError('Spec QA contract requires approved scenarios for the whole delivery')
  const attempts = state.qaReview?.attempts ?? []
  const n = attempts.length + 1
  const attempt = { n, agent: agent.trim(), startedAt: at, confirmedByUser: true, provesFindings: true, isolation: isolationDirectory(state, 'qa', n, at), contract: { ...current, delivery: contract.delivery, scope: contract.scope, scenarios } }
  state.qaReview = { attempts: [...attempts, attempt] }
  return attempt
}

export function qaReviewBrief(state) {
  const attempt = openQaReview(state)
  if (!attempt) throw new AuditError('There is no running Spec QA review')
  return { role: 'qa', run: state.run, attempt: attempt.n, agent: attempt.agent, contract: attempt.contract,
    ...(requiresProof(attempt) ? { investigation: investigationGuide('qa', attempt) } : {}), modelPreference: state.plan.rolePreferences?.planning ?? null,
    reference: 'references/spec-qa/SKILL.md' }
}

export function finishQaReview(state, report, at) {
  const attempt = openQaReview(state)
  if (!attempt) throw new AuditError('There is no running Spec QA review')
  if (!attempt.contract.partial && !isCurrent(state, attempt))
    throw new AuditError('Delivery changed during the QA review; cancel it and approve a new contract')
  if (!isRecord(report) || report.attempt !== attempt.n || report.delivery !== attempt.contract.delivery || !hasText(report.summary) ||
      !Array.isArray(report.results) || !Array.isArray(report.findings))
    throw new AuditError('QA report requires the current attempt, delivery, summary, results and findings')
  const remaining = new Set(attempt.contract.scenarios.map(scenario => scenario.id))
  const failed = new Set(), outcomes = new Map()
  const results = report.results.map(item => {
    if (!isRecord(item) || !remaining.delete(item.id) || !['pass', 'fail', 'limited'].includes(item.outcome) || !hasText(item.evidence))
      throw new AuditError('Record each approved QA scenario once with pass, fail or limited and evidence')
    outcomes.set(item.id, item.outcome)
    if (item.outcome === 'fail') failed.add(item.id)
    return { id: item.id, outcome: item.outcome, evidence: item.evidence.trim() }
  })
  if (remaining.size) throw new AuditError('Record each approved QA scenario once with pass, fail or limited and evidence')
  const findingIds = new Set(), explained = new Set()
  // A proven problem needs a failed scenario; what was ruled out or could not be decided may belong to one that passed or was limited.
  const accepts = { proven: ['fail'], inconclusive: ['fail', 'limited'], 'false-alarm': ['pass', 'fail', 'limited'] }
  const allowed = item => requiresProof(attempt) && accepts[item.proof?.verdict] || ['fail']
  const findings = report.findings.map(item => {
    if (!isRecord(item) || typeof item.id !== 'string' || !/^Q[1-9]\d*$/.test(item.id) || findingIds.has(item.id) ||
        !['critical', 'high', 'medium', 'low'].includes(item.severity) || !Array.isArray(item.scenarios) || !item.scenarios.length ||
        new Set(item.scenarios).size !== item.scenarios.length || item.scenarios.some(id => !allowed(item).includes(outcomes.get(id))) ||
        !['title', 'expected', 'observed', 'evidence'].every(key => hasText(item[key])))
      throw new AuditError('QA findings need a unique Q-number, severity, failed scenarios, title, expected and observed behavior, and evidence')
    findingIds.add(item.id)
    if (item.proof?.verdict !== 'false-alarm' || !requiresProof(attempt)) item.scenarios.forEach(id => { if (failed.has(id)) explained.add(id) })
    const { id, severity, scenarios, title, expected, observed, evidence } = item
    return { id, severity, scenarios, title, expected, observed, evidence }
  })
  if (explained.size !== failed.size) throw new AuditError('Every failed QA scenario must be linked to a finding')
  const proofs = requiresProof(attempt) ? readFindingProofs(report, (...problem) => { throw new AuditError(...problem) }) : null
  attempt.report = { summary: report.summary.trim(), results, findings, ...(proofs?.length ? { isolation: report.isolation.trim(), proofs } : {}) }
  attempt.endedAt = at
  return attempt
}

export function settleQaFinding(state, { attempt: selected, at, ...input }) {
  const attempt = state.qaReview?.attempts?.at(-1)
  if (!attempt || String(attempt.n) !== selected || !['ready', 'partial'].includes(qaReviewView(state).state)) throw new AuditError('Select an inconclusive finding from the current finished report')
  settleFinding(attempt, input.finding, { ...readSettlement(attempt, input, (...problem) => { throw new AuditError(...problem) }), at })
  return attempt
}

export function cancelQaReview(state, reason, at) {
  const attempt = openQaReview(state)
  if (!attempt) throw new AuditError('There is no running Spec QA review')
  if (!hasText(reason)) throw new AuditError('qa-cancel requires --reason <text>')
  attempt.cancellation = { reason: reason.trim(), confirmedByUser: true }
  attempt.endedAt = at
  return attempt
}

export function qaReviewView(state) {
  const attempt = state.qaReview?.attempts?.at(-1)
  if (!attempt?.report) {
    if (openQaReview(state)) return { state: 'running', attempt: attempt.n, agent: attempt.agent, startedAt: attempt.startedAt,
      ...(attempt.contract.partial ? { partial: true } : {}) }
    return { state: graphClosed(state) ? 'available' : 'idle' }
  }
  const current = isCurrent(state, attempt) && (attempt.contract.partial || isClosed(state, attempt))
  const proofs = findingProofs(attempt)
  const corrections = attempt.corrections
  const scenarios = new Map(attempt.contract.scenarios.map(item => [item.id, item]))
  return {
    state: corrections ? 'corrections' : !current ? 'outdated' : attempt.contract.partial ? 'partial' : 'ready',
    // An early report never replaces the final review of the finished delivery, even after its corrections.
    ...(attempt.contract.partial ? { partial: true } : {}),
    ...(current && !corrections ? { holdable: holdableTasks(state) } : {}),
    attempt: attempt.n, agent: attempt.agent, finishedAt: attempt.endedAt, environment: attempt.contract.environment,
    summary: attempt.report.summary,
    results: attempt.report.results.map(result => ({ ...scenarios.get(result.id), ...result })),
    findings: attempt.report.findings.map(finding => ({
      ...finding,
      ...(proofs.has(finding.id) ? { proof: proofs.get(finding.id) } : {}),
      correctionTask: corrections?.findings.includes(finding.id)
        ? Object.values(state.tasks).find(task => task.tags?.includes(tagFor(attempt.n, finding.id)))?.id ?? null : null,
    })),
  }
}

export function qaCorrectionPlan(state, { attempt: selected, findings: list, testCommand, before, translate = text => text }) {
  const attempt = state.qaReview?.attempts?.at(-1)
  if (!attempt?.report || attempt.corrections || String(attempt.n) !== String(selected) ||
      !(attempt.contract.partial || isClosed(state, attempt)) || !isCurrent(state, attempt))
    throw new AuditError('Select findings from the current finished QA review before creating corrections')
  const proofs = findingProofs(attempt)
  // Without an explicit choice, the corrections are the findings whose problem was proven.
  const proven = attempt.report.findings.filter(item => isProven(attempt, item.id)).map(item => item.id)
  if (list === undefined && requiresProof(attempt) && !proven.length) throw new AuditError('No finding was proven, so there is nothing to correct')
  const ids = list === undefined && requiresProof(attempt) ? proven : typeof list === 'string' ? list.split(',').map(id => id.trim()) : []
  const findings = attempt.report.findings.filter(item => ids.includes(item.id))
  if (!ids.length || ids.length !== findings.length || new Set(ids).size !== ids.length)
    throw new AuditError('Select unique findings recorded in the QA report')
  const unproven = requiresProof(attempt) ? ids.filter(id => !proven.includes(id)) : []
  if (unproven.length) throw new AuditError('Only proven findings become corrections, and these were not proven: {0}', unproven.join(', '))
  const doubts = openDoubts(attempt)
  if (doubts.length) throw new AuditError('Settle these inconclusive findings before creating corrections: {0}', doubts.join(', '))
  const held = readHeldTasks(state, before, (...problem) => { throw new AuditError(...problem) })
  if (testCommand !== undefined && !hasText(testCommand)) throw new AuditError('Provide a trusted functional check with --test-command')
  const plan = state.plan
  const phases = plan.phases ?? []
  const taskIds = [...Object.keys(state.tasks), ...Object.keys(state.removedTasks ?? {})]
  const number = (id, pattern) => Number(pattern.exec(id)?.[1] ?? 0)
  let next = Math.max(0, ...taskIds.map(id => number(id, /^T(\d+)/i))) + 1
  const phaseId = specialistPhaseId('FQA', phases.map(phase => phase.id))
  const fixes = findings.map(finding => {
    while (Object.hasOwn(state.taskIdAliases ?? {}, 'T' + next)) next++
    const references = attempt.contract.scenarios.filter(item => finding.scenarios.includes(item.id)).flatMap(item => item.tasks)
    const projects = new Set(references.map(id => state.tasks[id].project))
    const project = projects.size === 1 ? [...projects][0] : undefined
    const proof = proofs.get(finding.id)
    const check = testCommand === undefined ? functionalCheck(state, references.map(id => state.tasks[id]), project) : { run: testCommand.trim() }
    if (!check) throw new AuditError('Finding {0} has no functional check in its project. Ask in the main chat to create its correction with --test-command <command>, or leave it unselected to create the others', finding.id)
    return {
      id: 'T' + next++, phase: phaseId, title: finding.title, deps: [], requireReview: true,
      summary: finding.observed + ' → ' + finding.expected.replace(/[.\s]+$/, '') + '. ' + (proof ? translate('Proven cause: {0}', proof.cause).replace(/[.\s]+$/, '') + '. ' : '') + translate(CONFIRM_BEFORE_FIX),
      validationSummary: finding.expected,
      validation: [{ kind: 'functional', ...check, expect: proof ? translate('A test that fails without the correction passes: {0}', proof.regression) : finding.expected }],
      tags: [tagFor(attempt.n, finding.id), 'qa-fix'], touches: [], writeScope: 'unknown',
      ...(project === undefined ? {} : { project }),
    }
  })
  const existing = Object.values(state.tasks).map(task => ({
    ...planTaskFromState(task),
    ...heldDeps(task, held, fixes),
    ...Object.fromEntries(['label', 'summary', 'validationSummary', 'timeCondition', 'manualEstimate']
      .filter(key => task[key] !== undefined).map(key => [key, task[key]])),
  }))
  return jsonValue({
    name: plan.name, description: plan.description, maxParallel: plan.maxParallel, maxExecutors: plan.maxExecutors,
    requireReview: plan.requireReview, scopePolicy: plan.scopePolicy, rolePreferences: plan.rolePreferences,
    phases: [...phases, { id: phaseId, title: translate('QA corrections') }],
    tasks: [...existing, ...fixes],
    qaCorrections: { attempt: attempt.n, findings: findings.map(item => item.id).join(','), ...(testCommand === undefined ? {} : { testCommand: testCommand.trim() }),
      ...(held.length ? { before: held.join(',') } : {}), reportDigest: digest(attempt.report), delivery: attempt.contract.delivery },
  })
}

export function verifyQaCorrectionPlan(state, candidate, selected, { proposed, confirmed, dryRun, languages = [text => text] }) {
  const marker = candidate.qaCorrections
  const addsQaTask = candidate.tasks.some(task => !Object.hasOwn(state.tasks, task.id) && task.tags?.some(tag => QA_FINDING_TAG.test(tag)))
  if (!addsQaTask && selected === undefined) return null
  if (!marker || !proposed || (!dryRun && (!confirmed || String(marker.attempt) !== selected)))
    throw new AuditError('QA corrections require the proposed plan and explicit consent: sync-plan --propose --complete-qa <attempt> --confirmed-by-user')
  // The proposal may have been written in another supported language; only the phase title depends on it.
  if (!languages.some(translate => isDeepStrictEqual(candidate, qaCorrectionPlan(state, { ...marker, translate }))))
    throw new AuditError('The QA correction proposal changed; regenerate it and show the exact selection to the user')
  return marker
}
