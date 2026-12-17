/** Shared reading of specialist reports: which findings were proven and which delivery each report covers. It only reads the state. */
const CORRECTION_TAGS = { qa: /^qa-finding:\d+:/, security: /^security-finding:\d+:/ }
const otherRole = role => role === 'qa' ? 'security' : 'qa'

/**
 * The delivery a report covers. Corrections that came from the other specialist after the report do not change it,
 * so quality and security can work and be corrected at the same time without invalidating each other.
 */
export function deliveredTasks(state, role, known = []) {
  return Object.values(state.tasks ?? {}).filter(task => known.includes(task.id) || !task.tags?.some(tag => CORRECTION_TAGS[otherRole(role)].test(tag)))
}
export function deliveryClosed(state, role, known) {
  const tasks = deliveredTasks(state, role, known)
  return tasks.some(task => task.state === 'done') && tasks.every(task => ['done', 'skipped'].includes(task.state))
}

/** Only tasks in prumo are evaluated: the others are known to exist, and their behavior is not ready to be judged. */
export const inPrumo = task => task.state === 'done'
export const openTasks = state => Object.values(state.tasks ?? {}).filter(task => !['done', 'skipped'].includes(task.state)).map(task => task.id)

/**
 * Tasks that can still wait for a correction: the functional part is delivered and nothing left has started.
 * The engine cannot tell a publication from other work, so the user declares it; this only says whether declaring still helps.
 */
export function publicationTasks(state) {
  const open = openTasks(state)
  return Object.values(state.tasks ?? {}).some(inPrumo) && open.every(id => state.tasks[id].state === 'pending') ? open : []
}

/** What the isolated test showed about each finding of a report. */
export const findingProofs = attempt => new Map((attempt?.report?.proofs ?? []).map(proof => [proof.id, proof]))
/** Reports recorded before the proof was part of the report keep their direct path to corrections. */
export const requiresProof = attempt => attempt?.provesFindings === true
export const isProven = (attempt, id) => findingProofs(attempt).get(id)?.verdict === 'proven'
export const isFalseAlarm = (attempt, id) => findingProofs(attempt).get(id)?.verdict === 'false-alarm'
/**
 * Doubts that still wait for the user. Creating corrections closes the selection of a report, so an open doubt would be left behind:
 * corrections start only after each one is settled, accepted or set aside by the user.
 */
export const openDoubts = attempt => requiresProof(attempt) ? [...findingProofs(attempt).values()]
  .filter(proof => proof.verdict === 'inconclusive' && !proof.setAside && !attempt.report.findings.find(item => item.id === proof.id)?.accepted).map(proof => proof.id) : []

/**
 * Settles one inconclusive finding with the proof obtained after the missing answer. The previous proof stays in the history,
 * so the report still shows why the finding was open and which answer closed it.
 */
export function settleFinding(attempt, id, { proof, decision, at }) {
  const index = attempt.report.proofs.findIndex(item => item.id === id)
  ;(attempt.settlements ??= []).push({ finding: id, previous: attempt.report.proofs[index], decision, at, confirmedByUser: true })
  attempt.report.proofs[index] = proof
}
export function proofCounts(attempt) {
  const ids = verdict => (attempt?.report?.proofs ?? []).filter(proof => proof.verdict === verdict).map(proof => proof.id)
  return requiresProof(attempt) ? { proven: ids('proven'), falseAlarms: ids('false-alarm'), inconclusive: ids('inconclusive') } : {}
}

/** The proof behind a correction task, so whoever fixes or reviews it starts from the reproduced problem instead of the original suspicion. */
export function provenFinding(state, task) {
  for (const role of Object.keys(CORRECTION_TAGS)) {
    const tag = task.tags?.find(item => CORRECTION_TAGS[role].test(item))
    if (!tag) continue
    const [, number, ...id] = tag.split(':')
    const attempt = (role === 'qa' ? state.qaReview : state.securityAudit)?.attempts?.find(item => String(item.n) === number)
    const finding = attempt?.report?.findings.find(item => item.id === id.join(':')), proof = findingProofs(attempt).get(finding?.id)
    if (proof?.verdict === 'proven') return { specialist: role, finding, proof }
  }
  return null
}
