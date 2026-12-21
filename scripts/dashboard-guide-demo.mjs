// O guia usa apenas um plano em memoria; os mesmos renderizadores recebem dados ficticios.
export function createGuideDemoData(mode = 'board') {
  const completed = mode === 'results' || mode === 'security'
  const at = minutes => new Date(Date.UTC(2026, 0, 1, 9) + minutes * 60_000).toISOString()
  const states = ['done', 'done', 'ready_for_discussion', 'discussing', 'ready_to_plan', 'planning', 'ready', 'running', 'reviewing', 'waiting', 'blocked', 'failed', 'skipped']
  const titles = ['orders schema', 'API contracts', 'Scope agreement', 'Checkout discussion', 'Implementation plan', 'Payment planning', 'feature flags', 'payment service', 'event queue', 'end-to-end tests', 'gradual rollout', 'gateway webhooks', 'Legacy integration']
  const tasks = Object.fromEntries(states.map((state, i) => {
    const id = `T${i + 1}`
    const base = i < 2 ? 0 : (Math.floor((i - 2) / 3) + 1) * 25
    const attempt = { n: 1, agent: `executor-${i % 3 + 1}`, reviewer: `reviewer-${i % 3 + 1}`, startedAt: at(base + 5), endedAt: at(base + 15), reviewStartedAt: at(base + 15), reviewEndedAt: at(base + 20), activityTiming: 'explicit',
      activityIntervals: [{ role: 'execution', startedAt: at(base + 5), endedAt: at(base + 15) }, { role: 'review', startedAt: at(base + 15), endedAt: at(base + 20) }], result: 'done' }
    if (mode === 'board' && ['running', 'reviewing'].includes(state)) {
      attempt.endedAt = null
      attempt.result = 'running'
    }
    if (mode === 'board' && state === 'failed') attempt.result = 'failed'
    return [id, { id, title: titles[i], state: completed ? 'done' : state, phase: `F${i < 4 ? 1 : i < 9 ? 2 : 3}`, deps: i > 1 ? ['T1'] : [],
      summary: 'The task records its scope, dependencies and validation evidence.', validationSummary: 'The Reviewer verifies the result before completion.', validation: 'echo validation', notes: [],
      attempts: completed || ['done', 'running', 'reviewing', 'failed'].includes(state) ? [attempt] : [],
      validations: completed || state === 'done' ? [{ by: 'review', ok: true, at: at(base + 20), summary: 'Reviewed and approved.', agent: attempt.reviewer }] : [],
      planningAttempts: [{ n: 1, agent: `planner-${i % 3 + 1}`, startedAt: at(base), endedAt: at(base + 5), activityTiming: 'explicit', activityIntervals: [{ role: 'planning', startedAt: at(base), endedAt: at(base + 5) }] }],
      discussionAttempts: (mode === 'results' && i === 0) || (mode === 'board' && state === 'discussing') ? [{ n: 1, agent: 'orchestrator', startedAt: at(-5), endedAt: at(0), activityTiming: 'explicit', activityIntervals: [{ role: 'discussion', startedAt: at(-5), endedAt: at(0) }] }] : [],
      blockReason: state === 'blocked' ? 'awaiting your decision' : '', blockQuestion: state === 'blocked' ? 'Approve the gradual rollout?' : '', skipReason: state === 'skipped' ? 'This integration is outside the approved scope.' : '',
    }]
  }))
  if (mode === 'board') tasks.T14 = { id: 'T14', title: 'Review handoff', state: 'running', phase: 'F3', deps: ['T2'], agent: 'executor-1', summary: 'Execution is complete; the independent Reviewer is next.', validation: 'echo validation', notes: [], validations: [], planningAttempts: [], attempts: [{ n: 1, agent: 'executor-1', startedAt: at(120), activityTiming: 'explicit', activityIntervals: [{ role: 'execution', agent: 'executor-1', startedAt: at(120), endedAt: at(130) }] }] }
  const derived = Object.fromEntries(Object.values(tasks).map(task => [task.id, { effective: task.state }]))
  return { run: 'checkout', createdAt: at(0), plan: { name: 'Checkout', description: 'An approved checkout plan.', maxParallel: 3, phases: [{ id: 'F1', title: 'Scope and contracts' }, { id: 'F2', title: 'Implementation and review' }, { id: 'F3', title: 'Validation and release' }] }, tasks, derived,
    // O guia mostra o relatório que pede uma decisão: achados comprovados para marcar, um alarme falso que não entra e o resultado das áreas.
    ...(mode === 'security' ? { securityAuditView: { state: 'done', graphClosed: true, gate: false, advisory: true,
      attempts: [{ n: 1, agent: 'auditor-1', environment: 'http://localhost:3000', startedAt: at(150), endedAt: at(175), result: 'done' }],
      findings: [
        { id: 'F1', severity: 'high', title: 'A customer can read another customer\'s order', cwe: 'CWE-639', taskRefs: ['T8'], attackPath: 'Open an order number that belongs to someone else.',
          evidence: 'The order of another customer was returned.', reproduction: 'Create an order as Ana and read it as Bruno.', remediation: 'Check the owner before answering.',
          proof: { verdict: 'proven', steps: ['Create an order as Ana', 'Read the same order as Bruno'], runs: 2, observed: 'Bruno received Ana\'s order in both runs.', control: 'Ana reading her own order worked.',
            cause: 'The order lookup does not compare the owner.', affected: 'Every customer with an order.', regression: 'Reading another customer\'s order is refused.' } },
        { id: 'F2', severity: 'medium', title: 'The price sent by the browser is accepted', cwe: 'CWE-602', taskRefs: ['T7'], attackPath: 'Send a lower price with the order.',
          evidence: 'The order was saved with price 1.', reproduction: 'Send the order with price 1.', remediation: 'Calculate the price on the server.',
          proof: { verdict: 'proven', steps: ['Send the order with price 1'], runs: 2, observed: 'The order was saved with price 1.', control: 'The normal price was kept without changes.',
            cause: 'The server trusts the price field.', affected: 'Every paid order.', regression: 'The saved price always comes from the price table.' } },
        { id: 'F3', severity: 'low', title: 'Malformed postal code reaches the address service', cwe: 'CWE-20', taskRefs: ['T9'], attackPath: 'Send letters as postal code.',
          evidence: 'The request was refused before the service.', reproduction: 'Send ABC as postal code.', remediation: 'Keep the current validation.',
          proof: { verdict: 'false-alarm', tried: 'Sent letters and symbols as postal code.', reason: 'The validation refuses them before the address service.' } },
      ], counts: { high: 1, medium: 1, low: 1 }, blocking: [], previousBlocking: [],
      coverage: { checked: ['Who can read and change each order', 'Prices and totals sent by the browser', 'Input validation', 'Error messages'],
        notChecked: [{ area: 'Real login', reason: 'The demonstration identifies the customer with a simple header' }] },
    } } : {}),
    events: mode === 'board' ? [{type:'run_init',at:at(0)}, {type:'phase_planning',phase:'F2',at:at(10)}, {type:'task_check',task:'T1',by:'review',status:'started',at:at(15),current:5,total:6}, {type:'task_check',task:'T1',by:'review',status:'passed',at:at(20),current:5,total:6}, {type:'task_note',task:'T14',at:at(130),text:'T1 → T14 · F3'}] : [],
    commandMetrics: { total: 39, complete: true, byCommand: { 'plan-task': 13, start: 13, review: 13 } },
  }
}
