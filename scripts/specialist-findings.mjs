/** Shared reading of specialist reports: which findings were proven and which delivery each report covers. It only reads the state. */
const CORRECTION_TAGS = { qa: /^qa-finding:\d+:/, security: /^security-finding:\d+:/ }
export const SPECIALIST_ROLES = Object.keys(CORRECTION_TAGS)
const otherRole = role => SPECIALIST_ROLES.find(item => item !== role)

export const specialistAttempt = (state, role) => (role === 'qa' ? state.qaReview : state.securityAudit)?.attempts?.at(-1) ?? null

/**
 * The delivery a report covers. Corrections that came from the other specialist after the report do not change it,
 * so quality and security can be investigated and corrected at the same time without invalidating each other.
 */
export function deliveredTasks(state, role, known = []) {
  return Object.values(state.tasks ?? {}).filter(task => known.includes(task.id) || !task.tags?.some(tag => CORRECTION_TAGS[otherRole(role)].test(tag)))
}
export function deliveryClosed(state, role, known) {
  const tasks = deliveredTasks(state, role, known)
  return tasks.some(task => task.state === 'done') && tasks.every(task => ['done', 'skipped'].includes(task.state))
}

/** The investigation the user asked for and that has not ended: requested until an agent starts it, then running. */
export function openInvestigation(attempt) {
  const last = attempt?.investigations?.at(-1)
  return last && !last.endedAt ? last : null
}
export const runningInvestigation = (state, role) => {
  const open = openInvestigation(specialistAttempt(state, role))
  return open?.startedAt ? open : null
}
/** The latest recorded verdict of each finding; a new round replaces an inconclusive one. */
export function investigationResults(attempt) {
  return new Map((attempt?.investigations ?? []).flatMap(item => item.results ?? []).map(result => [result.id, result]))
}
/** Reports recorded before the investigation existed keep their direct path to corrections unless one was requested. */
export const requiresProof = attempt => attempt?.proofRequired === true || Boolean(attempt?.investigations?.length)
export const isProven = (attempt, id) => investigationResults(attempt).get(id)?.verdict === 'proven'

export function investigationView(attempt) {
  const last = attempt?.investigations?.at(-1)
  if (!last) return null
  return { round: last.n, selected: last.selected, requestedAt: last.requestedAt, startedAt: last.startedAt ?? null, endedAt: last.endedAt ?? null,
    state: last.cancellation ? 'cancelled' : last.endedAt ? 'finished' : last.startedAt ? 'running' : 'requested', summary: last.summary ?? null }
}

/** The proof behind a correction task, so whoever fixes or reviews it starts from the reproduced problem instead of the original suspicion. */
export function provenFinding(state, task) {
  for (const role of SPECIALIST_ROLES) {
    const tag = task.tags?.find(item => CORRECTION_TAGS[role].test(item))
    if (!tag) continue
    const [, number, ...id] = tag.split(':')
    const attempt = (role === 'qa' ? state.qaReview : state.securityAudit)?.attempts?.find(item => String(item.n) === number)
    const finding = attempt?.report?.findings.find(item => item.id === id.join(':')), proof = investigationResults(attempt).get(finding?.id)
    if (proof?.verdict === 'proven') return { specialist: role, finding, proof }
  }
  return null
}
