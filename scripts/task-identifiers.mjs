const taskId = /^T(\d+)([a-z]?)$/i
const problem = (message, ...values) => ({ message, values })

// O plano inicial fixa os números; ampliações vinculadas preservam esses números e o histórico.
export function taskIdentifierProblem(tasks, existingIds, existingTasks, { phases = [], existingPhases = [], reservedIds = [] } = {}) {
  const numbered = tasks.filter(task => /^t\d/i.test(task.id))
  if (existingIds === undefined) {
    if (numbered.length && numbered.length !== tasks.length)
      return problem('Initial task identifiers cannot mix T1, T2, ... with other identifier formats')
    for (const task of tasks)
      if (!/^T[1-9]\d*$/.test(task.id))
        return problem('Initial task {0} must use T1, T2, ... without suffixes or leading zeros', task.id)
    const numbers = numbered.map(task => Number(task.id.slice(1))).sort((a, b) => a - b)
    for (let i = 0; i < numbers.length; i++)
      if (numbers[i] !== i + 1)
        return problem('Initial task numbering must be sequential from T1; expected T{0}', i + 1)
    return null
  }

  const existing = new Set(existingIds)
  const roots = new Map(existingIds.filter(id => /^T\d+$/i.test(id)).map(id => [id.toUpperCase(), id]))
  const byId = new Map(tasks.map(task => [task.id, task]))
  const originalById = new Map(Object.entries(existingTasks ?? {}))
  // Letras ampliam a tarefa na fase original; registros legados inalterados continuam legíveis.
  for (const task of tasks) {
    const match = /^T([1-9]\d*)[a-z]$/.exec(task.id)
    if (!match) continue
    const parent = roots.get('T' + match[1])
    if (!parent) continue
    const original = originalById.get(task.id), originalParent = originalById.get(parent)
    const plannedParent = byId.get(parent)
    const phase = (originalParent ?? plannedParent)?.phase ?? null
    const plannedPhase = plannedParent ? plannedParent.phase ?? null : phase
    const compatible = (task.phase ?? null) === phase && plannedPhase === phase
    const unchangedLegacy = existing.has(task.id) && original && (task.phase ?? null) === (original.phase ?? null) &&
      (plannedParent?.phase ?? null) === (originalParent?.phase ?? null)
    if (!compatible && !unchangedLegacy)
      return problem('Extension {0} must remain in the same phase as its existing parent {1} ({2}); do not create a new phase for a task extension', task.id, parent, phase ?? '—')
  }
  const added = (roots.size ? tasks : numbered).filter(task => !existing.has(task.id))
  // Fase declarada sem nenhuma tarefa no estado aceita números novos como uma fase acrescentada.
  const priorPhases = new Set(Object.values(existingTasks ?? {}).map(task => task.phase).filter(Boolean))
  const lastPriorIndex = Math.max(-1, ...phases.map((phase, index) => priorPhases.has(phase.id) ? index : -1))
  const emptyPhases = new Set(existingPhases)
  const appendedPhases = new Set(phases.filter((phase, index) => !priorPhases.has(phase.id) && (index > lastPriorIndex || emptyPhases.has(phase.id))).map(phase => phase.id))
  const newNumbers = added.filter(task => /^T[1-9]\d*$/.test(task.id) && appendedPhases.has(task.phase))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
  let nextNumber = Math.max(0, ...existingIds.filter(id => /^T\d+[a-z]?$/i.test(id)).map(id => Number(taskId.exec(id)[1]))) + 1
  const reserved = new Set(reservedIds)
  for (const task of newNumbers) {
    while (reserved.has('T' + nextNumber)) nextNumber++
    if (task.id !== 'T' + nextNumber) return problem('New task {0} in an appended phase must use the next number T{1}; existing identifiers are preserved', task.id, nextNumber)
    nextNumber++
  }
  const appendedIds = new Set(newNumbers.map(task => task.id))
  const groups = new Map()
  for (const task of added) {
    if (appendedIds.has(task.id)) continue
    const match = taskId.exec(task.id)
    if (!match || !/^T[1-9]\d*[a-z]$/.test(task.id))
      return problem('New task {0} must extend an existing task with a lowercase suffix, such as T9a; original task numbers are preserved', task.id)
    const base = 'T' + match[1]
    const parent = roots.get(base)
    if (!parent) return problem('New task {0} has no existing parent {1}', task.id, base)
    const group = groups.get(base) ?? { parent, tasks: [] }
    group.tasks.push(task)
    groups.set(base, group)
  }

  const reaches = (from, to, seen = new Set()) => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (byId.get(from)?.deps ?? []).some(dep => reaches(dep, to, seen))
  }
  for (const [base, group] of groups) {
    const used = existingIds.map(id => taskId.exec(id)).filter(match => match && 'T' + match[1] === base && match[2])
      .map(match => match[2].toLowerCase().charCodeAt(0) - 97)
    let next = used.length ? Math.max(...used) + 1 : 0
    for (const task of group.tasks.sort((a, b) => a.id.localeCompare(b.id))) {
      if (next >= 26) return problem('Task {0} already uses all extension suffixes from a to z', group.parent)
      const expected = base + String.fromCharCode(97 + next++)
      if (task.id !== expected) return problem('New task {0} must use the next extension identifier {1}', task.id, expected)
      if (!reaches(group.parent, task.id) && !reaches(task.id, group.parent))
        return problem('Extension {0} must be linked to its parent {1} through dependencies', task.id, group.parent)
    }
  }
  return null
}

// As correções dos especialistas ficam em fases próprias: FQA e FS na primeira rodada, FQA2 e FS2 na seguinte.
export function specialistPhaseId(prefix, existingIds = []) {
  let round = 1
  const id = () => prefix + (round === 1 ? '' : round)
  while (existingIds.includes(id())) round++
  return id()
}

const SPECIALIST_PHASES = { FQA: /^qa-finding:\d+:/, FS: /^security-finding:\d+:/ }

// Fases novas seguem a ordem do plano; fases legadas já persistidas continuam legíveis.
export function phaseIdentifierProblem(phases, existingIds = [], tasks = []) {
  const existing = new Set(existingIds)
  // As rodadas aceitas no próprio plano contam para o nome da seguinte, mesmo antes de gravadas.
  const known = [...existingIds]
  let next = Math.max(0, ...existingIds.filter(id => /^F[1-9]\d*$/.test(id)).map(id => Number(id.slice(1)))) + 1
  for (const phase of phases) {
    if (existing.has(phase.id)) continue
    const prefix = Object.keys(SPECIALIST_PHASES).find(name => phase.id === specialistPhaseId(name, known))
    const members = tasks.filter(task => task.phase === phase.id)
    // O nome reservado só vale para correções vinculadas a achados do especialista correspondente.
    // Ao iniciar a partir de um plano já corrigido, a fase pode trazer também tarefas comuns acrescentadas depois.
    const linked = task => task.tags?.some(tag => SPECIALIST_PHASES[prefix].test(tag))
    if (prefix && members.length && (existingIds.length ? members.every(linked) : members.some(linked))) { known.push(phase.id); continue }
    const expected = 'F' + next++
    if (phase.id !== expected) return problem('New phase {0} must use the next sequential identifier {1}', phase.id, expected)
  }
  return null
}
