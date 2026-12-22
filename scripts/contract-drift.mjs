import { existsSync, readFileSync } from 'node:fs'
import { planTaskFromState } from './validation.mjs'

export const TASK_CONTRACT_FIELDS = ['phase', 'title', 'deps', 'validation', 'validationMode', 'inspectionReason', 'requireReview', 'maxAttempts', 'tags', 'touches', 'project', 'unavailable', 'writeScope', 'sharedResources', 'textRules', 'deliveries', 'numericProvenance']
export const GLOBAL_PLAN_FIELDS = ['name', 'description', 'requireReview', 'scopePolicy']

// Contratos encerrados permanecem históricos; ausência de tarefa no plano continua sendo divergência.
export function preservesCompletedContract(task) {
  return ['done', 'skipped'].includes(task?.state)
}

export function preservedContractDrift(state, change) {
  return preservesCompletedContract(state.tasks?.[change.task]) &&
    !change.fields.some(field => ['notSynchronized', 'missingFromApprovedPlan'].includes(field))
}

function globalPlanValues(plan = {}) {
  return {
    name: plan.name,
    description: plan.description ?? '',
    requireReview: plan.requireReview !== false,
    ...(plan.scopePolicy === undefined ? {} : { scopePolicy: plan.scopePolicy }),
  }
}

// Separador duplicado depois da letra da unidade nomeia o mesmo diretório; o contrato guarda e compara a forma simples.
export function normalizedValidation(validation) {
  if (!Array.isArray(validation)) return validation
  return validation.map(step => typeof step?.cwd === 'string' && /^[A-Za-z]:\\/.test(step.cwd)
    ? { ...step, cwd: step.cwd.replace(/\\{2,}/g, '\\') } : step)
}

function sourceTask(task) {
  return {
    id: task.id,
    phase: task.phase ?? null,
    title: task.title,
    deps: task.deps ?? [],
    validation: task.validation ?? '',
    validationMode: task.validationMode,
    inspectionReason: task.inspectionReason,
    requireReview: task.requireReview,
    maxAttempts: task.maxAttempts,
    tags: task.tags ?? [],
    touches: task.touches ?? [],
    ...(task.project === undefined ? {} : { project: task.project }),
    ...(task.writeScope === undefined ? {} : { writeScope: task.writeScope }),
    ...(task.sharedResources === undefined ? {} : { sharedResources: task.sharedResources }),
    ...Object.fromEntries(['textRules', 'deliveries', 'numericProvenance'].filter(key => task[key] !== undefined).map(key => [key, task[key]])),
    unavailable: task.unavailable === undefined ? undefined : [...new Set(task.unavailable)],
  }
}

function sourcePlan(state, suppliedPlan) {
  if (suppliedPlan) return { plan: suppliedPlan }
  const path = state.plan?.source
  if (typeof path !== 'string' || !path) return { error: 'missing' }
  if (!existsSync(path)) return { error: 'missing' }
  try {
    const plan = JSON.parse(readFileSync(path, 'utf8'))
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.tasks) ||
        plan.tasks.some(task => !task || typeof task !== 'object' || typeof task.id !== 'string'))
      return { error: 'unreadable' }
    return { plan }
  } catch {
    return { error: 'unreadable' }
  }
}

/** Compara o contrato persistido da execução com a fonte aprovada sem bloquear quem consulta. */
export function contractDrift(state, { plan: suppliedPlan, preserveCompleted = false } = {}) {
  const source = sourcePlan(state, suppliedPlan)
  if (!source.plan) return { available: false, reason: source.error, planFields: [], tasks: [] }

  const approved = source.plan
  const persistedGlobals = globalPlanValues(state.plan)
  const approvedGlobals = globalPlanValues(approved)
  const planFields = GLOBAL_PLAN_FIELDS.filter(field =>
    JSON.stringify(persistedGlobals[field]) !== JSON.stringify(approvedGlobals[field]))

  const persistedIds = new Set(Object.keys(state.tasks ?? {}))
  const approvedIds = new Set(approved.tasks.map(task => task.id))
  const tasks = []
  for (const task of approved.tasks) {
    const current = Object.hasOwn(state.tasks ?? {}, task.id) ? state.tasks[task.id] : undefined
    if (!current) {
      tasks.push({ task: task.id, fields: ['notSynchronized'] })
      continue
    }
    const comparable = value => ({ ...value, validation: normalizedValidation(value.validation) })
    const persisted = comparable(planTaskFromState(current))
    const planned = comparable(sourceTask(task))
    const fields = TASK_CONTRACT_FIELDS.filter(field =>
      JSON.stringify(persisted[field]) !== JSON.stringify(planned[field]))
    if (fields.length && !(preserveCompleted && preservesCompletedContract(current)))
      tasks.push({ task: task.id, fields })
  }
  for (const id of persistedIds) {
    if (!approvedIds.has(id)) tasks.push({ task: id, fields: ['missingFromApprovedPlan'] })
  }

  return { available: true, planFields, tasks }
}

/** Exibe o contrato em formato legível sem incluir comandos executáveis de validação. */
export function businessContract(plan, task) {
  const value = sourceTask(task)
  const validation = Array.isArray(value.validation)
    ? value.validation.map(step => ({
      ...(step?.kind === undefined ? {} : { kind: step.kind }),
      expect: step?.expect,
    }))
    : value.validation
  return {
    plan: globalPlanValues(plan),
    task: {
      ...value,
      validation,
    },
  }
}
