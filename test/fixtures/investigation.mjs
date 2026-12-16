import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

export const proven = id => ({ id, verdict: 'proven', steps: ['Send the synthetic request', 'Read the saved result'], runs: 2, observed: 'The problem occurred in both runs',
  control: 'A nearby request worked', cause: 'src/flow.js:10 skips the rule', affected: 'Everyone who retries', regression: 'The retry keeps a single result' })
export const falseAlarm = id => ({ id, verdict: 'false-alarm', tried: 'Ran the described path twice', reason: 'The entry check refuses it' })
export const inconclusive = id => ({ id, verdict: 'inconclusive', tried: 'Ran the described path twice', missing: 'A provider sandbox' })

/** Percorre a comprovação como o chat principal faria: seleção, investigador independente e relatório. */
export function investigate(f, role, attempt, results, agent = role + '-prover') {
  f.ok('investigate-request', '--role', role, '--attempt', String(attempt), '--findings', results.map(item => item.id).join(','), '--confirmed-by-user')
  f.ok('investigate-start', '--role', role, '--agent', agent)
  return record(f, role, attempt, results)
}
export function record(f, role, attempt, results) {
  const round = (role === 'qa' ? f.state().qaReview : f.state().securityAudit).attempts.at(-1).investigations.at(-1).n
  const path = join(f.home, `${role}-investigation-${round}.json`)
  writeFileSync(path, JSON.stringify({ attempt, round, summary: 'Checked in an isolated copy', isolation: 'Copy with synthetic data', results }))
  return f.ok('investigate-finish', '--role', role, '--report', path)
}
