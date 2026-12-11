// Marca gravada no taskPlan por finish-planning e finish-phase-planning: neste plano, a resposta de uma pergunta para
// o usuário agora só vale quando repete a discussão registrada com ele ou foi confirmada por answer-question.
export const USER_VERIFIED_ANSWERS = 'user-verified'

// Propostas e notas dão contexto; não substituem contratos nem comprovam decisões do usuário.
// A resposta é identificada como do usuário quando repete literalmente uma pergunta respondida ou uma decisão
// registrada na discussão, ou uma resposta confirmada pelo usuário com answer-question; assim uma decisão já tomada
// com o usuário não precisa ser pedida de novo quando um plano novo a repete.
// No modo por fase, decisões de rodadas anteriores da fase continuam valendo, como as rodadas anteriores da tarefa.
export function questionAnswerOrigin(question, task, phaseWorkflow, resolutions = []) {
  if (!question.answer) return 'proposal'
  const discoveries = [phaseWorkflow?.discovery, ...(phaseWorkflow?.discussionAttempts ?? []).map(round => round.discovery),
    task.discovery, ...(task.discussionAttempts ?? []).map(round => round.discovery)]
  const repeats = item => item.question === question.question && item.answer === question.answer
  if (resolutions.some(item => item.confirmedByUser && repeats(item))) return 'user-answer'
  return discoveries.some(discovery => discovery?.questions?.some(item => repeats(item) && item.channel) ||
    discovery?.decisions?.some(repeats))
    ? 'user-discussion' : 'unverified'
}

export function missingExecutionSteps(task) {
  const attempt = task.attempts.at(-1) ?? {}
  if (!Array.isArray(attempt.executionSteps)) return null
  const recorded = new Set(attempt.executionSteps)
  return task.taskPlan.steps.map((_, index) => index + 1).filter(index => !recorded.has(index))
}

// A ordem visual pode mudar sem inventar dependências ou reescrever trabalho já executado.
export function phaseOrderChange(state, plan) {
  const oldOrder = (state.plan.phases ?? []).map(phase => phase.id)
  const nextOrder = (plan.phases ?? []).map(phase => phase.id)
  const common = nextOrder.filter(id => oldOrder.includes(id))
  const previous = oldOrder.filter(id => common.includes(id))
  if (JSON.stringify(common) === JSON.stringify(previous)) return null
  const moved = common.filter((id, index) => id !== previous[index])
  const started = Object.values(state.tasks).filter(task => moved.includes(task.phase) &&
    ((task.attempts?.length ?? 0) > 0 || ['running', 'reviewing', 'done', 'skipped'].includes(task.state)))
  const positions = new Map(nextOrder.map((id, index) => [id, index]))
  const tasks = new Map(plan.tasks.map(task => [task.id, task]))
  const conflicts = plan.tasks.flatMap(task => (task.deps ?? []).filter(dep =>
    positions.get(tasks.get(dep)?.phase) > positions.get(task.phase))
    .map(dep => `${task.id} <- ${dep}`))
  return { previous: oldOrder, order: nextOrder, started: started.map(task => task.id), conflicts }
}
