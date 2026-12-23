#!/usr/bin/env node
/**
 * Prumo — estado genérico de execução de grafos de tarefas para planos conduzidos por agentes.
 *
 * O ENGINE é reutilizável e não conhece nenhum projeto específico. O que muda entre projetos
 * é o PLAN (um arquivo JSON: fases + tarefas + deps + como validar).
 * O orquestrador (uma pessoa ou um agente) o conduz por esta CLI; o dashboard
 * (serve.mjs) apenas LÊ o mesmo estado — é observabilidade, nunca um segundo cérebro.
 *
 * O estado fica em ~/.local/share/prumo/<workspace>/.specs/graph/<run>/:
 *   state.json     — a única fonte de verdade (instantâneo do plano + estado por tarefa)
 *   events.ndjson  — histórico somente de acréscimo de cada transição (alimenta o log do dashboard)
 *
 * Ciclo de vida da tarefa (imposto):
 *   pending ─begin-discussion→ discussing ─finish-discussion→ pending (pronto para planejar)
 *   pending ─plan-task→ planning ─finish-planning→ pending (pronto) ─start→ running
 *   running ─review→ reviewing ─validate(ok)→ ─done→ done
 *      │                │                  │└─validate(failed)→ permanece reviewing
 *      │                │└─fail→ failed ─retry→ pending
 *      │                └─(done a partir de running é recusado quando a revisão é obrigatória)
 *      ├─block→ blocked ─unblock→ pending
 *      └─skip→ skipped (com motivo)
 *
 * AUTOR ≠ VERIFICADOR: o executor escreve, um agente REVIEWER bate o martelo. `done` exige uma
 * validação aprovada registrada durante a revisão, por um agente diferente daquele que fez o trabalho.
 * Uma dispensa explícita de etapas usa outra trilha: conclusão por decisão do usuário, com histórico
 * visível das dispensas, sem inventar execução nem validação. Dependentes recebem um aceite distinto.
 *
 * A prontidão é DERIVED: deps satisfeitas → ready_to_plan; plano atual da tarefa → ready.
 * Tarefas sem planningRequired (ou marcadas explicitamente como false durante a migração)
 * mantêm seu ciclo de vida original.
 *
 * Uso (ENGINE = caminho para este arquivo, onde quer que a skill esteja instalada):
 *   node $ENGINE init --plan <plan.json> --run <name>
 *   node $ENGINE sync-plan --plan <plan.json> [--run <name>] [--cwd <project>] [--dry-run] [--confirm-invalidation] [--propose]
 *   node $ENGINE migrate [--check] [--run <name>]
 *   node $ENGINE status [--verify-install]|ready|graph [--run <name>]
 *   node $ENGINE show-contract <task> [--diff] [--full] [--run <name>]
 *   node $ENGINE begin-phase-discussion <phase> [--adopt-legacy]
 *   node $ENGINE skip-phase-discussion <phase> --reason <text> --confirmed-by-user
 *   node $ENGINE finish-phase-discussion <phase> --context <discovery.json> [--accept-premature-work]
 *   node $ENGINE plan-phase <phase> --agent <name> [--plan-dir <directory>]
 *   node $ENGINE skip-phase-planning <phase> --reason <text> --confirmed-by-user
 *   node $ENGINE finish-phase-planning <phase> --plan-dir <directory>
 *   node $ENGINE begin-discussion <task> [--adopt-legacy]
 *   node $ENGINE skip-discussion <task> --reason <text> --confirmed-by-user
 *   node $ENGINE finish-discussion <task> --context <discovery.json> [--accept-premature-work]
 *   node $ENGINE plan-task <task> --agent <name> [--context <legacy-discovery.json>]
 *   node $ENGINE skip-planning <task> --reason <text> --confirmed-by-user
 *   node $ENGINE finish-planning <task> --plan <task-plan.json>
 *   node $ENGINE answer-question <ref> --answer "..." --confirmed-by-user
 *   node $ENGINE start <task> --agent <name> [--confirmed-by-user]   (manual mode; max 3 executors)
 *   node $ENGINE progress <task> --step <1-based index> --agent <executor>
 *   node $ENGINE review <task> --agent <name> [--confirmed-by-user]  (manual mode; hands it to a reviewer)
 *   node $ENGINE review-progress <task> --step <1-based index> --agent <reviewer>
 *   node $ENGINE validate <task> --ok|--failed --evidence "<text>" [--cwd <project>] [--tail <lines>]
 *   node $ENGINE show-check <task> --check <1-based index> --attempt <number>
 *   node $ENGINE refresh-contract <task> --plan <approved-plan.json>
 *   node $ENGINE done <task>
 *   node $ENGINE fail <task> --reason "<text>" [--plan-defect]
 *   node $ENGINE retry <task> [--force] [--confirmed-by-user]   (manual mode)
 *   node $ENGINE authorize --scope run|phase:<phase>|tasks:<task,...> [--mode auto|manual] --confirmed-by-user
 *   node $ENGINE block <task> --reason [--question <text>] [--option <text>...]
 *   node $ENGINE unblock <task> [--answer <text>] [--reviewer <agent>] [--confirmed-by-user]   (manual active resume)
 *   node $ENGINE recover-replanning <task> --check|--confirmed-by-user
 *   node $ENGINE skip <task> --reason
 *   node $ENGINE note <task> --text "<text>"
 *   node $ENGINE audit-enable --confirmed-by-user | audit-skip --reason <text> --confirmed-by-user
 *   node $ENGINE audit-start --agent <auditor> --environment <local URL> --confirmed-by-user
 *   node $ENGINE audit-finish --report <report.json> | audit-accept <finding> --reason <text> --confirmed-by-user | audit-status | audit-cvss <vector> | audit-weakness <CWE-id>
 *   node $ENGINE audit-fix-plan [--out <file.json>] [--test-command <command>]   (proposes a fix phase for blocking findings; apply it with sync-plan --propose)
 *   node $ENGINE runs
 */
import {
  mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, readdirSync,
  rmSync, statSync, lstatSync, copyFileSync, realpathSync, renameSync, constants,
  openSync, fstatSync, writeSync, readSync, ftruncateSync, closeSync,
} from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isReadyForReview, isReviewRejected } from './review-readiness.mjs'
import { assertExplicitScope, scopeConflicts, sameProject, captureScopeBaseline, scopeEvidenceRequirement, verifyTaskScope, externalTouchPaths, validationProjectMismatch } from './task-scope.mjs'
import { executionReadiness, planQuestionRef, openQuestionRecords, questionResolutionMap, targetHasStarted, overdueQuestions, questionIsOverdue, awaitsUserAnswer, taskAuthorization, runHasAuthorizationScope, occupancy, isExternalBlock } from './execution-readiness.mjs'
import { writeAtomicState, writingPath } from './atomic-state.mjs'
import { hydrateDiscoveries, compactDiscoveries, discoveryArchivePaths } from './discovery-history.mjs'
import { runValidation, assertValidation, assertValidationEnvironment, validationContract, validationDirectories, assertDiscovery, assertDiscussionBoundary, discoveryDigest, assertTaskPlan,
  assertUnavailableResources,
  planTaskFromState, planningContext, hasCurrentTaskPlan, hasCurrentTaskScope, currentPlanningScope, usesCurrentPlanning,
  phasePlanningContext, phaseRequiredInputs, assertPhaseTaskPlan, executionInputReceipt, currentPlanningSkip,
  taskPlanDigest, phaseValidationRefreshBinding, unresolvedValidationCommand, withPlanningSnapshot } from './validation.mjs'

import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { findRoot, inside, storageHome, personalAgentLimit, savePersonalAgentLimit } from './storage.mjs'
import { createTranslator, messages, log, errorLog, tr } from './i18n.mjs'
import {
  auditSyncPlan, contractChanges, displayIdentifier, formatContractChange,
  sanitizeChanges, sanitizeDiagnostics, sanitizeTaskIds,
} from './sync-plan-audit.mjs'
import { businessContract, contractDrift, normalizedValidation, preservedContractDrift, preservesCompletedContract, GLOBAL_PLAN_FIELDS, TASK_CONTRACT_FIELDS } from './contract-drift.mjs'
import * as engineArgs from './engine-args.mjs'
const { parseEngineArgs, engineCommandHelp, engineGeneralHelp } = engineArgs
import { replanningRecovery } from './replanning-recovery.mjs'
import { taskIdentifierProblem, phaseIdentifierProblem } from './task-identifiers.mjs'
import { parseTaskMapping, parsePhaseOrder, renumberTasks, renumberBlockers, RenumberError, eventLogPath, renumberEventHistory } from './task-renumber.mjs'
import { terminalAttemptRepairs, repairTerminalAttempts, attemptsForContext } from './legacy-attempts.mjs'
import { captureBaseline, captureDelivery, assertReadingLimit, checkDelivery, verifyNumericProvenance, assertEvidenceContract, assertReviewedDelivery, readingLimitMessage, changedTouches } from './delivery-evidence.mjs'
import { assertRolePreferences, recordDispatchMetadata, dispatchOwners, reportedUsageTotals, pauseRun, resumeRun, shellCommand, taskBrief, agentRoles, repeatedPlanQuestions, recordedPlanIdentity } from './run-metadata.mjs'
import { scoreCvss4 } from './cvss4.mjs'
import { settleAuditFinding, refusalText, proposeAuditContract, completeAuditCorrections, graphClosed, openAuditAttempt, validateAuditReport, securityAuditView, securityBrief, securityFixPlan, SECURITY_FINDING_TAG, markAuditDecisionIfClosed, enableAudit, skipAudit, startAudit, recordAuditReport, acceptFinding, auditActivityTarget, auditNotices, auditGateNotice } from './security-audit.mjs'
import { openDoubts, openTasks, proofCounts, provenFinding } from './specialist-findings.mjs'
import { weaknessCard } from './weakness-criteria.mjs'
import { settleQaFinding, cancelQaReview, finishQaReview, openQaReview, proposeQaReview, qaCorrectionPlan, qaReviewBrief, qaReviewView, QA_FINDING_TAG, startQaReview, verifyQaCorrectionPlan } from './qa-review.mjs'
import { newCommandRecord, recordCommand } from './command-metrics.mjs'
import { questionAnswerOrigin, USER_VERIFIED_ANSWERS, missingExecutionSteps, phaseOrderChange } from './planning-context.mjs'
import { TASK_STAGES, stageSkipScope, stageSkipAttempt, stageSkipReviewRound, currentStageSkips, currentStageSkip } from './stage-skips.mjs'
// O painel mostra "No Prumo" para tarefas concluídas; no terminal, a coluna de estado descreve a tarefa como concluída.
const taskStateLabel = state => state === 'done' && tr('done') !== 'done' ? tr('Done') : tr(state)

// A ajuda geral também funciona fora de um workspace; consultar opções não grava métricas nem estado.
const [, , cmd, ...rest] = process.argv
let args
// Declaradas antes de qualquer comando: a ajuda da revisão lê o estado ainda durante a carga do motor.
let stateSnapshot = null
let eventLogSnapshot = null
if (cmd === '--help') {
  if (rest.length && (rest.length !== 2 || rest[0] !== '--lang'))
    die(tr('General help accepts only --lang <en|pt-BR>'))
  if (!engineGeneralHelp) die(tr('installed parser does not support general help; update Prumo; no action was executed'))
  log(tr('Engine commands (use <command> --help for options):'))
  for (const { command, description } of engineGeneralHelp()) log(`  ${command.padEnd(24)} ${tr(description)}`)
  process.exit(0)
}
if (rest.includes('--help')) {
  try { args = parseEngineArgs(cmd, rest) } catch (error) { die(error.message) }
  if (args.help !== true || !engineCommandHelp)
    die(tr('installed parser does not support command help; update Prumo before using --help; no action was executed'))
}
if (args?.help && !(cmd === 'review-progress' && args._[0])) {
  const help = engineCommandHelp(cmd)
  log(tr('Usage: {0}', help.usage))
  log(tr('Options: {0}', help.flags.join(' ')))
  if (cmd === 'validate') {
    log(tr('validate uses the reviewer recorded by review; --evidence records independent observations, not a progress counter'))
    printReviewAgentGuidance()
    log(tr('validate --ok executes the approved validation commands in their configured environment; --failed only records a refusal. Inspect commands and timeouts with show-contract <task> --full'))
  }
  if (cmd === 'review-progress') {
    log(tr('Read the numbered current criteria with show-contract <task>; progress is a reviewer report, not proof of inspection or approval'))
    printReviewAgentGuidance()
    printReviewValidationGuidance('<task>')
  }
  process.exit(0)
}

// Read-only and offline: scoring a vector needs no workspace, run or state, so it runs before the workspace is resolved.
if (cmd === 'audit-cvss') {
  try { args = parseEngineArgs(cmd, rest) } catch (error) { die(error.message) }
  const vector = args._[0] ?? die(tr('audit-cvss <vector>'))
  try { console.log(JSON.stringify({ vector, ...scoreCvss4(vector) }, null, 2)) } catch (error) {
    die(tr('audit-cvss: {0}', refusalText(error, tr)))
  }
  process.exit(0)
}

// Read-only and offline too: what has to be observed before a weakness is recorded, and what is often mistaken for it.
if (cmd === 'audit-weakness') {
  try { args = parseEngineArgs(cmd, rest) } catch (error) { die(error.message) }
  const code = args._[0] ?? die(tr('audit-weakness <CWE-id>'))
  console.log(JSON.stringify(weaknessCard(code) ?? die(tr('audit-weakness: {0} is not a weakness of the official list', code)), null, 2))
  process.exit(0)
}

let ROOT
try { ROOT = findRoot() } catch (error) { errorLog('[prumo] ERROR: ' + error.message); process.exit(1) }
const GRAPH_DIR = join(ROOT, '.specs', 'graph')
const CURRENT_FILE = join(GRAPH_DIR, 'CURRENT')
const MAX_ATTEMPTS_SOFT = 3
const DEFAULT_MAX_PARALLEL = 4
const DEFAULT_MAX_EXECUTORS = 3   // Metadado legado; maxAgents governa todos os papéis.
const STATE_SCHEMA_VERSION = 1
const LOCK_WAIT_MS = 5000         // quanto tempo um comando aguarda pelo bloqueio da execução
const ACTIVITY_LOCK_WAIT_MS = 30000 // registros leves aguardam uma escrita concorrente sem perder registros

// ---------- analisador minúsculo de argumentos ----------
let metricRunName
let currentRunAtStart
try { if (existsSync(CURRENT_FILE)) currentRunAtStart = readFileSync(CURRENT_FILE, 'utf8').trim() } catch { /* sem execução selecionada */ }
let recognizedCommand = false
try { parseEngineArgs(cmd, []); recognizedCommand = true } catch { /* comando desconhecido */ }
if (recognizedCommand) {
  const metric = newCommandRecord(cmd)
  process.on('exit', code => {
    try {
      if (['sync-plan', 'renumber-tasks', 'reorder-phases'].includes(cmd) && args?.['dry-run'] || cmd === 'migrate' && args?.check || args?.help) return
      const runFlag = rest.lastIndexOf('--run')
      if (runFlag >= 0 && rest[runFlag + 1] === undefined) return
      const requestedRun = args?.run ?? process.env.PRUMO_RUN ?? (runFlag >= 0 ? rest[runFlag + 1] : undefined)
      const name = requestedRun ?? (cmd === 'init' ? undefined : (metricRunName ?? currentRunAtStart))
      if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return
      recordCommand(join(GRAPH_DIR, name), metric, code)
    } catch { /* métricas não alteram o resultado do comando */ }
  })
}
try { args = parseEngineArgs(cmd, rest) } catch (error) { die(error.message) }
if (cmd === 'review-progress' && args.help) {
  log(tr('Usage: review-progress [<task>] --help | review-progress <task> --step <1-based index> --agent <reviewer> [--run <name>]'))
  log(tr('Options: {0}', engineCommandHelp(cmd).flags.join(' ')))
  log(tr('Read the numbered current criteria with show-contract <task>; progress is a reviewer report, not proof of inspection or approval'))
  printReviewAgentGuidance()
  printReviewValidationGuidance(args._[0])
  if (args._[0]) printReviewCriteria(getTask(loadState(runName()), args._[0]))
  process.exit(0)
}

var renumberOutcome, renumberReported = false
function reportRenumber(outcome) {
  renumberReported = true
  log(JSON.stringify(outcome, null, 2))
}
function die(msg) {
  if (['renumber-tasks', 'reorder-phases'].includes(cmd) && !renumberReported)
    reportRenumber({ dryRun: args?.['dry-run'] === true, ...renumberOutcome, applied: false, message: msg })
  errorLog(`[prumo] ERROR: ${msg}`)
  process.exit(1)
}

function readPlanningArtifact(path) {
  let source
  try { source = readFileSync(path, 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(tr('task plan artifact does not exist'))
    throw error
  }
  if (source.charCodeAt(0) === 0xFEFF) source = source.slice(1)
  try {
    const plan = JSON.parse(source)
    // O dashboard numera a lista; remova apenas o ordinal correspondente na conversão de novos planos.
    if (Array.isArray(plan?.steps)) plan.steps = plan.steps.map((step, index) => typeof step === 'string'
      ? step.replace(new RegExp(`^\\s*${index + 1}\\.\\s+(?=\\S)`), '') : step)
    return plan
  }
  catch (error) { throw new Error(tr('task plan artifact JSON is invalid: {0}', error.message)) }
}

function planningArtifactError(filename, error) {
  return tr('task plan artifact {0}: {1}', filename, tr(error.message))
}

function runName() {
  if (args.run !== undefined) return (metricRunName = safeRun(args.run))
  if (process.env.PRUMO_RUN !== undefined) return (metricRunName = safeRun(process.env.PRUMO_RUN))
  if (existsSync(CURRENT_FILE)) return (metricRunName = readFileSync(CURRENT_FILE, 'utf8').trim())
  die('no run selected — pass --run <name> or init one')
}

/* O nome da execução chega a join() como um segmento de caminho, então é validado por lista permitida, nunca confiável:
 * slug simples, sem ponto inicial, sem separadores — mesma regra de serve.mjs; mantenha sincronizado.
 * Imposto AQUI porque runDir é o único ponto de controle por onde passam todos os usos do sistema de arquivos
 * (state, events, lock, init) — um CURRENT editado para "../../x" deve morrer, não percorrer diretórios. */
function safeRun(name) {
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
    die(`invalid run name "${name}" — letters, digits, ".", "_" and "-" only (no leading dot, no path separators)`)
  return name
}

function safeId(id, kind = 'task') {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))
    die(`invalid ${kind} id "${id}" — letters, digits, ".", "_" and "-" only (no leading dot or path separators)`)
  return id
}

function runDir(name) {
  return join(GRAPH_DIR, safeRun(name))
}

/* Um mesmo comando lia o state.json várias vezes (prelúdio, checagens de pausa e bloqueio, o próprio comando e o
 * registro de eventos), o que custava segundos em execuções grandes. A leitura passa a ser reaproveitada somente
 * enquanto a assinatura completa (dispositivo, inode, tamanho, mtime e ctime) do state.json e dos arquivos de
 * descoberta hidratados continuar igual: qualquer alteração no disco força nova leitura, então nunca se serve
 * conteúdo desatualizado. O objeto em cache é entregue a um único comando, que pode alterá-lo; depois disso, a
 * próxima leitura volta ao disco. */

function fileSignature(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null
}

// A renomeação da gravação atômica preserva dispositivo, inode, tamanho e mtime; só o ctime pode mudar.
function writtenSnapshot(path, written, eventLog) {
  const signature = fileSignature(path), identity = `${written.dev}:${written.ino}:${written.size}:${written.mtimeNs}:`
  return signature?.startsWith(identity) ? { path, signature, eventLog } : null
}

function readState(name) {
  const dir = runDir(name), p = join(dir, 'state.json')
  if (!existsSync(p)) die(`run "${name}" has no state.json`)
  // A assinatura vem antes da leitura: uma troca durante a leitura deixa a assinatura antiga e força nova leitura.
  const signature = fileSignature(p)
  const state = JSON.parse(readFileSync(p, 'utf8'))
  eventLogSnapshot = { path: p, signature, eventLog: state.eventLog }
  const archives = discoveryArchivePaths(state, dir).map(file => [file, fileSignature(file)])
  return { path: p, signature, archives, state: hydrateDiscoveries(state, dir) }
}

function currentSnapshot(name) {
  const p = join(runDir(name), 'state.json')
  if (stateSnapshot?.path !== p || stateSnapshot.signature !== fileSignature(p)) return null
  return stateSnapshot.archives.every(([file, signature]) => signature === fileSignature(file)) ? stateSnapshot : null
}

// Somente leitores que não alteram o estado usam esta cópia compartilhada.
function peekState(name) {
  const snapshot = currentSnapshot(name)
  if (snapshot) return snapshot.state
  const fresh = readState(name)
  stateSnapshot = fresh
  return fresh.state
}

function loadState(name) {
  const snapshot = currentSnapshot(name)
  stateSnapshot = null
  return snapshot ? snapshot.state : readState(name).state
}

function saveState(name, state) {
  state.updatedAt = new Date().toISOString()
  const userCompletions = advanceStageSkips(state)
  const previous = existsSync(join(runDir(name), 'state.json')) ? loadState(name) : { tasks: {} }
  const aliases = state.taskIdAliases ?? {}
  const redispatchTask = cmd === 'unblock' ? Object.hasOwn(aliases, args._[0]) ? aliases[args._[0]] : args._[0] : undefined
  const dispatches = ['renumber-tasks', 'reorder-phases'].includes(cmd) ? [] : recordDispatchMetadata(previous, state, args, redispatchTask)
  closeInactiveActivity(state, state.updatedAt)
  const dir = runDir(name)
  let written
  try {
    compactDiscoveries(state, dir)
    written = writeAtomicState(join(dir, 'state.json'), JSON.stringify(state, null, 2), { validateJson: true })
  } catch (error) {
    if (cmd === 'start') die(tr('Execution of task {0} was not recorded: {1}. Check the run state before dispatching an executor.', args._[0], error.message))
    throw error
  }
  // O registro de eventos só precisa do campo eventLog. O valor recém-gravado vale apenas se o state.json ainda for o
  // arquivo escrito aqui; se outro processo o trocou ou alterou depois da gravação, a próxima consulta volta ao disco.
  stateSnapshot = null
  eventLogSnapshot = writtenSnapshot(join(dir, 'state.json'), written, state.eventLog)
  // Diagnósticos após a gravação precisam do mesmo histórico disponível na próxima leitura.
  hydrateDiscoveries(state, dir)
  for (const task of userCompletions) emit(name, 'task_done', task.id, { completionBy: 'user', ...task.completionDecision })
  if (cmd !== 'start') for (const record of dispatches) log('[prumo] model dispatch (reported, not verified): ' + JSON.stringify(record))
  return dispatches
}

function stopOpenActivity(owner, at) {
  const open = owner?.activityIntervals?.findLast(interval => !interval.endedAt)
  if (open) { open.endedAt = at; open.endedBy = cmd }
}

function closeInactiveActivity(state, at) {
  for (const phase of Object.values(state.phaseWorkflows ?? {})) {
    if (phase.state !== 'discussing' || phase.discussionAttempts?.at(-1)?.endedAt) stopOpenActivity(phase.discussionAttempts?.at(-1), at)
    if (phase.state !== 'planning' || phase.planningAttempts?.at(-1)?.endedAt) stopOpenActivity(phase.planningAttempts?.at(-1), at)
    for (const role of ['discussion', 'planning']) {
      const round = phase[`${role}Attempts`]?.at(-1)
      for (const worker of Object.values(round?.workers ?? {}))
        if (worker.endedAt || round.endedAt || phase.state !== (role === 'discussion' ? 'discussing' : 'planning')) stopOpenActivity(worker, at)
    }
  }
  for (const task of Object.values(state.tasks ?? {})) {
    if (task.state !== 'discussing' || task.discussionAttempts?.at(-1)?.endedAt) stopOpenActivity(task.discussionAttempts?.at(-1), at)
    if (task.state !== 'planning' || task.planningAttempts?.at(-1)?.endedAt) stopOpenActivity(task.planningAttempts?.at(-1), at)
    const attempt = task.attempts?.at(-1)
    const open = attempt?.activityIntervals?.findLast(interval => !interval.endedAt)
    if (open && (task.state !== (open.role === 'execution' ? 'running' : 'reviewing') || attempt.endedAt)) stopOpenActivity(attempt, at)
  }
  const lastAudit = state.securityAudit?.attempts?.at(-1)
  if (lastAudit && !openAuditAttempt(state)) stopOpenActivity(lastAudit, at)
}

function migrationStatus(state) {
  if (Number(state.schemaVersion) > STATE_SCHEMA_VERSION)
    die(`run uses newer schema v${state.schemaVersion}; update Prumo before opening it`)
  const nonterminal = Object.values(state.tasks ?? {}).filter(task => !['done', 'skipped'].includes(task.state))
  const missingMode = !['phase', 'task'].includes(state.plan?.planningMode)
  const mode = missingMode ? ((state.plan?.phases?.length ?? 0) ? 'phase' : 'task') : state.plan.planningMode
  const missingWorkflows = mode === 'phase' && (state.plan?.phases ?? []).some(phase => !state.phaseWorkflows?.[phase.id])
  const structural = missingMode || missingWorkflows
  const blockers = []
  if (structural) {
    for (const task of nonterminal) {
      const reasons = []
      const openDiscussion = task.discussionAttempts?.some(round => !round.endedAt)
      const openPlanning = task.planningAttempts?.some(round => !round.endedAt)
      const executionStarted = (task.attempts?.length ?? 0) > 0
      // Uma tarefa com um fluxo atual aberto não pode ser movida entre os planejadores de tarefas
      // e de fases enquanto esse fluxo estiver em andamento. Uma tentativa legada já
      // iniciada pode continuar no ciclo de vida antigo, porém;
      // transformá-la em bloqueio de migração era o que congelava trabalho não relacionado.
      // Uma tentativa no modo de tarefa 1.2 também encerrava seu próprio plano de tarefa antes da execução.
      const currentPlanning = !executionStarted && task.planningRequired !== false
      if (currentPlanning && !['pending', 'failed', 'blocked'].includes(task.state)) reasons.push(`state ${task.state}`)
      if (openDiscussion) reasons.push('open discussion')
      if (openPlanning) reasons.push('open planning')
      if (reasons.length) blockers.push(`${task.id}: ${reasons.join(', ')}`)
    }
    for (const phase of Object.values(state.phaseWorkflows ?? {})) {
      if (phase.discussionAttempts?.some(round => !round.endedAt)) blockers.push(`${phase.id}: open phase discussion`)
      if (phase.planningAttempts?.some(round => !round.endedAt)) blockers.push(`${phase.id}: open phase planning`)
    }
  }
  const schemaNeeded = state.schemaVersion !== STATE_SCHEMA_VERSION || structural || state.plan.maxAgents === undefined
  const legacy = terminalAttemptRepairs(state)
  return { needed: schemaNeeded || legacy.repairs.length > 0 || legacy.unresolved.length > 0, schemaNeeded, structural, mode, blockers }
}

function migrateState(name, { check = false, quiet = false } = {}) {
  const state = loadState(name)
  const status = migrationStatus(state)
  const path = eventsPath(name)
  const events = existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []
  const legacy = terminalAttemptRepairs(state, events)
  if (check) {
    log(status.schemaNeeded ? `[prumo] run "${name}" needs schema migration to v${STATE_SCHEMA_VERSION}` :
      `[prumo] run "${name}" already uses schema v${STATE_SCHEMA_VERSION}`)
    if (status.blockers.length) log(`[prumo] migration blocked by ${status.blockers.join('; ')}`)
    if (legacy.repairs.length || legacy.unresolved.length)
      log(tr('legacy terminal attempts: {0} can be closed from recorded evidence; {1} lack evidence; run migrate to apply supported repairs', legacy.repairs.length, legacy.unresolved.length))
    return { ...status, legacy }
  }
  if (!status.needed) return status
  if (status.blockers.length) die(`run "${name}" needs migration, blocked by ${status.blockers.join('; ')}`)
  if (!status.schemaNeeded && !legacy.repairs.length) {
    log(tr('legacy attempts lack closing evidence: {0}; records preserved without inventing dates', legacy.unresolved.map(item => `${item.owner} #${item.attempt}`).join(', ')))
    return { ...status, legacy, migrated: false }
  }
  const dir = runDir(name)
  const schemaBackup = join(dir, `state.pre-migrate-v${STATE_SCHEMA_VERSION}.json`)
  const backup = legacy.repairs.length > 0 && existsSync(schemaBackup)
    ? join(dir, `state.pre-migrate-v${STATE_SCHEMA_VERSION}-legacy-${randomUUID()}.json`) : schemaBackup
  // A cópia anterior à migração é gravada por inteiro ou não é gravada; uma cópia truncada por falta de espaço em uma
  // versão anterior não é JSON válido e é refeita, para que a migração nunca dependa de um backup inutilizável.
  if (!existsSync(backup) || !readableJson(backup)) writeAtomicState(backup, readFileSync(join(dir, 'state.json'), 'utf8'))
  // A cópia anterior é preservada como está; se ela não for JSON legível, a pessoa é avisada de que a cópia válida é a nova.
  if (backup !== schemaBackup && !readableJson(schemaBackup))
    log('[prumo] ' + tr('WARNING: previous migration backup {0} is not valid JSON (possibly truncated) and was kept unchanged; the state before this migration was saved to {1}', schemaBackup, backup))
  repairTerminalAttempts(state, events)
  if (!status.schemaNeeded) {
    saveState(name, state)
    emit(name, 'legacy_attempts_repaired', null, { repairs: legacy.repairs, unresolved: legacy.unresolved, backup })
    log(tr('closed {0} legacy terminal attempts from recorded evidence; backup: {1}', legacy.repairs.length, backup))
    return { ...status, legacy, migrated: true, backup }
  }
  const adoptingLegacy = !['phase', 'task'].includes(state.plan.planningMode)
  state.schemaVersion = STATE_SCHEMA_VERSION
  state.plan.planningMode = status.mode
  if (state.plan.maxAgents === undefined) {
    state.plan.maxAgents = personalAgentLimit()
    state.agentLimitHistory ??= []
    state.agentLimitHistory.push({ previous: null, maxAgents: state.plan.maxAgents, actor: 'migration', at: new Date().toISOString(),
      previousLimits: { maxParallel: state.plan.maxParallel ?? null, maxExecutors: state.plan.maxExecutors ?? null } })
  }
  if (status.mode === 'phase') {
    state.phaseWorkflows ??= {}
    for (const phase of state.plan.phases ?? []) {
      state.phaseWorkflows[phase.id] ??= { id: phase.id, title: phase.title, state: 'pending', discussionAttempts: [], planningAttempts: [], planningHistory: [] }
      if (adoptingLegacy) state.phaseWorkflows[phase.id].adoptedLegacy = true
    }
    if (adoptingLegacy) delete state.legacyPhaseAdoption
  }
  for (const task of Object.values(state.tasks)) {
    if (['done', 'skipped'].includes(task.state)) continue
    if (isExternalBlock(task)) {
      task.blockKind = 'external'
      excludeBlockedPhaseTask(state, task)
    }
    const started = (task.attempts?.length ?? 0) > 0
    const openWorkflow = task.discussionAttempts?.some(round => !round.endedAt) ||
      task.planningAttempts?.some(round => !round.endedAt)
    const legacy = task.planningRequired === false || started ||
      (task.planningRequired === undefined && ['running', 'reviewing'].includes(task.state))
    if (legacy) {
      // Este marcador é o limite de compatibilidade por tarefa. Ele permite que a
      // execução global adote a estrutura atual do grafo sem forçar uma
      // tentativa existente a passar por uma nova rodada de discussão/planejamento.
      if (adoptingLegacy && task.planningRequired === undefined) task.planningRequired = false
      continue
    }
    // Um fluxo aberto malformado é rejeitado por migrationStatus acima. Mantenha
    // seus campos intactos caso uma chamada futura ainda chegue a este ramo.
    if (openWorkflow) continue
    if (task.planningRequired === undefined) {
      task.discussionRequired = true
      task.discoveryRequired = true
      task.planningRequired = true
      task.discussionAttempts ??= []
      task.planningAttempts ??= []
      task.planningHistory ??= []
    } else if (adoptingLegacy) {
      task.discussionRequired = true
      task.discoveryRequired = true
      task.planningRequired = true
      task.discussionAttempts ??= []
      task.planningAttempts ??= []
      task.planningHistory ??= []
    }
  }
  saveState(name, state)
  emit(name, 'schema_migrate', null, { schemaVersion: STATE_SCHEMA_VERSION, planningMode: status.mode, legacyAttemptRepairs: legacy.repairs })
  if (!quiet) log(`[prumo] run "${name}" migrated to schema v${STATE_SCHEMA_VERSION}; backup: ${backup}`)
  return { ...status, migrated: true, backup }
}

/* Cada comando mutável faz uma leitura-modificação-gravação de state.json a partir de seu próprio
 * processo de curta duração, e o orquestrador recebe a instrução de despachar vários na MESMA
 * mensagem — portanto eles realmente executam ao mesmo tempo. Sem bloqueio, vence o último
 * gravador: um `start` imprime "running" e acrescenta seu evento enquanto sua alteração em state.json
 * é sobrescrita por um irmão, deixando uma tarefa que o grafo considera pending e um agente já trabalhando
 * nela. A renomeação atômica em saveState impede um arquivo truncado; somente isto evita uma gravação perdida.
 *
 * O bloqueio é um DIRETÓRIO: mkdir é atômico e falha claramente quando ele existe, em todas as
 * plataformas, sem as ressalvas de O_EXCL. Um bloqueio por execução, então duas execuções nunca
 * aguardam uma pela outra.
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

let heldLock = null
/* die() encerra o processo DENTRO da seção bloqueada (uma transição recusada é o
   caminho normal, não uma exceção), e process.exit ignora blocos finally — portanto a liberação
   também precisa ficar no evento exit ou cada recusa deixaria seu bloqueio preso. */
function releaseLock() {
  if (!heldLock) return
  // Retire a trava inteira antes da limpeza: uma remoção parcial não deixa o nome ativo sem dono.
  const retired = `${heldLock}.released-${randomUUID()}`
  for (let attempt = 0; ; attempt++) {
    try { renameSync(heldLock, retired); break }
    catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= 4) throw error
      sleepSync(25 * 2 ** attempt)
    }
  }
  heldLock = null
  for (let attempt = 0; ; attempt++) {
    try { rmSync(retired, { recursive: true, force: true }); break }
    catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code) || attempt >= 4) {
        errorLog('[prumo] ' + tr('Released lock cleanup is pending at {0}: {1}', retired, error.message))
        break
      }
      sleepSync(25 * 2 ** attempt)
    }
  }
}
// A liberação deve acontecer antes das métricas, inclusive quando die() pula o finally.
process.prependListener('exit', releaseLock)

function withLock(name, fn) {
  const dir = runDir(name)
  writingPath(dir, () => mkdirSync(dir, { recursive: true }))   // init adquire o bloqueio antes de o diretório da execução existir
  const lock = join(dir, '.lock')
  const waitMs = ['note', 'progress', 'activity-start', 'activity-stop'].includes(cmd) ? ACTIVITY_LOCK_WAIT_MS : LOCK_WAIT_MS
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      writingPath(lock, () => mkdirSync(lock))
      heldLock = lock
      // Comandos de escrita leem o estado depois de adquirir a trava, nunca uma leitura feita antes dela.
      stateSnapshot = eventLogSnapshot = null
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      let age
      try { age = Date.now() - statSync(lock).mtimeMs } catch (error) {
        // Outro comando pode liberar o bloqueio entre a disputa e a leitura; tente adquiri-lo novamente.
        if (error.code === 'ENOENT') continue
        throw error
      }
      let owner = null
      try {
        const value = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))
        if (Number.isInteger(value.pid) && value.pid > 0 && typeof value.command === 'string' && typeof value.acquiredAt === 'string') owner = value
      } catch { /* A idade de uma trava sem dono não comprova que o processo terminou. */ }
      let abandoned = false
      if (owner) {
        try { process.kill(owner.pid, 0) }
        catch (error) { abandoned = error.code === 'ESRCH' }
      }
      // A idade não autoriza remover a trava de um processo vivo; um dono comprovadamente encerrado libera a execução.
      if (abandoned) {
        rmSync(lock, { recursive: true, force: true })
        continue
      }
      if (Date.now() > deadline) die(tr('run "{0}" is locked by another command (waited {1}ms) — retry', name, waitMs) + ' ' +
        (owner ? tr('Lock owner: command {0}, PID {1}, acquired at {2}', owner.command, owner.pid, owner.acquiredAt) :
          tr('Lock owner metadata is unavailable; lock age: {0}ms; PID cannot be verified. Wait for the current writer or restore owner metadata from the original process; the lock was preserved', Math.max(0, Math.round(age)))))
      sleepSync(100)
    }
  }
  try {
    writingPath(join(lock, 'owner.json'), () => writeFileSync(join(lock, 'owner.json'),
      JSON.stringify({ pid: process.pid, command: cmd, acquiredAt: new Date().toISOString() }), { flag: 'wx' }))
    return fn()
  } finally {
    releaseLock()
  }
}

function readableJson(path) {
  try { JSON.parse(readFileSync(path, 'utf8')); return true } catch { return false }
}

// Uma falha ao acrescentar o evento devolve o registro ao tamanho anterior, sem linha parcial; com falta de espaço,
// a pessoa recebe o aviso traduzido em vez do erro cru, inclusive quando a abertura ou a restauração falham.
function emit(name, type, task, data = {}) {
  let line = Buffer.from(JSON.stringify({ at: new Date().toISOString(), type, task, ...data }) + '\n')
  const path = eventsPath(name)
  let fd, failure
  try {
    // Sem O_APPEND: no Windows um descritor só de acréscimo não pode ser truncado de volta ao tamanho anterior.
    fd = openSync(path, constants.O_CREAT | constants.O_RDWR)
    const size = fstatSync(fd).size, last = Buffer.alloc(1)
    // Uma falha anterior sem restauração pode ter deixado um registro parcial no fim; o novo evento começa em linha
    // própria para não se colar a ele, e a pessoa é avisada para conferir e remover a linha incompleta.
    if (size > 0 && (readSync(fd, last, 0, 1, size - 1), last[0] !== 10)) {
      line = Buffer.concat([Buffer.from('\n'), line])
      errorLog('[prumo] ' + tr('WARNING: the event log ended with an incomplete entry from an earlier failure; it was kept on its own line and the new event was recorded after it: {0}. Check and remove the incomplete line.', JSON.stringify(path)))
    }
    try {
      // Uma escrita pode gravar só parte dos bytes sem erro; repita até gravar a linha inteira.
      for (let written = 0; written < line.length;) written += writeSync(fd, line, written, line.length - written, size + written)
    } catch (error) {
      try { ftruncateSync(fd, size) } catch { error.prumoEventLogPartial = true }
      throw error
    }
  } catch (error) {
    error.prumoEventLog = path
    failure = error
    throw error
  } finally {
    // Uma falha ao fechar não substitui a falha já marcada da escrita; sozinha, recebe a mesma marca e o mesmo aviso.
    if (fd !== undefined) try { closeSync(fd) } catch (error) {
      if (failure) throw failure
      // A escrita já terminou: o evento pode estar gravado, e repetir o comando sem conferir o duplicaria.
      error.prumoEventLog = path
      error.prumoEventLogClose = true
      throw error
    }
  }
}

function eventsPath(name) {
  const p = join(runDir(name), 'state.json'), signature = fileSignature(p)
  if (eventLogSnapshot?.path === p && eventLogSnapshot.signature === signature)
    return eventLogPath(runDir(name), { eventLog: eventLogSnapshot.eventLog })
  return eventLogPath(runDir(name), peekState(name))
}

function getTask(state, id) {
  const aliases = state.taskIdAliases ?? {}
  const taskId = Object.hasOwn(aliases, id) ? aliases[id] : id
  const t = Object.hasOwn(state.tasks, taskId) ? state.tasks[taskId] : undefined
  if (!t) die(`unknown task "${id}"`)
  return t
}

function reviewDenominator(task) {
  let contract
  try { contract = validationContract(task) } catch { return null }
  const criteria = task.taskPlan?.verification
  if (contract.mode === 'inspection' && Array.isArray(criteria) && criteria.length)
    return { total: criteria.length, basis: 'inspection', inspection: true }
  if (contract.steps.length) return { total: contract.steps.length, basis: 'checks', inspection: contract.mode === 'inspection' }
  return null
}

function numberedReviewCriteria(task) {
  const denominator = reviewDenominator(task)
  if (!denominator) return []
  const criteria = denominator.basis === 'inspection' ? task.taskPlan.verification : validationContract(task).steps
  return criteria.map((criterion, index) => ({ step: index + 1, criterion: criterion.criterion ?? criterion.expect }))
}

function printReviewCriteria(task) {
  const criteria = numberedReviewCriteria(task)
  log('[prumo] ' + tr('Review criteria for {0}: {1}; use review-progress in this numbered order', task.id, criteria.length))
  if (!criteria.length) log('[prumo] ' + tr('No structured criteria recorded; legacy review progress remains unknown'))
  for (const { step, criterion } of criteria) log('[prumo] ' + step + '. ' + JSON.stringify(criterion))
}

function printReviewValidationGuidance(id) {
  log('[prumo] ' + tr('After inspecting the current delivery, use validate {0} --ok --evidence <observations> [--cwd <project>]. Evidence records what the reviewer inspected; no flag or progress counter proves inspection automatically, and validation still enforces the current contract', id))
}

function printReviewAgentGuidance() {
  log(tr('review-progress requires --agent <reviewer>; validate does not accept --agent because it uses the reviewer recorded by review'))
}

function printReviewCompletionGuidance(id) {
  log('[prumo] ' + tr('All criteria were traversed for {0}; record the independent observations with validate {0} --ok|--failed --evidence <observations> (validate takes no --agent)', id))
}

function reviewRejectionNotice(task) {
  return tr(taskAuthorization(task)?.mode === 'manual' ?
    'Review rejected for {0}; to redo the work, run fail {0} --reason "<reason>" and then retry {0} --confirmed-by-user' :
    'Review rejected for {0}; to redo the work, run fail {0} --reason "<reason>" and then retry {0}', task.id)
}

function reviewDeliveryMatches(progress, deliveryCheck) {
  return progress.contentFingerprint !== undefined
    ? progress.contentFingerprint === deliveryCheck.contentFingerprint
    : progress.deliveryFingerprint === deliveryCheck.fingerprint
}

function reviewProgressRecord(task, agent, denominator, deliveryCheck) {
  const attempt = task.attempts.at(-1)
  const deliveryFingerprint = deliveryCheck.fingerprint
  attempt.reviewDelivery = { fingerprint: deliveryFingerprint, contentFingerprint: deliveryCheck.contentFingerprint }
  if (attempt.reviewProgress) {
    attempt.reviewProgressHistory ??= []
    attempt.reviewProgressHistory.push({ ...attempt.reviewProgress, supersededAt: new Date().toISOString() })
  }
  if (!denominator) {
    delete attempt.reviewProgress
    return null
  }
  const record = { current: 1, total: denominator.total, traversed: 0, basis: denominator.basis,
    agent, selfReported: false, contractRevision: task.contractRevision ?? 0,
    scopeRevision: task.scopeRevision ?? 0, deliveryFingerprint, contentFingerprint: deliveryCheck.contentFingerprint }
  attempt.reviewProgress = record
  return record
}

// Shell que vai colar a linha de `progress` impressa por `start`. Fora do Windows é sempre POSIX.
// No Windows, o executor típico roda no Git Bash/MSYS2 (ferramenta Bash do Claude Code), que exporta
// MSYSTEM e/ou SHELL aos processos filhos; PowerShell e cmd não definem nenhuma das duas. Por isso a
// evidência positiva de shell POSIX decide e, só na ausência dela, a linha sai em PowerShell (o padrão
// do Windows). PSModulePath não serve de critério: é variável de sistema e aparece também no Git Bash.
function invokingShell(env = process.env) {
  if (process.platform !== 'win32') return 'posix'
  return env.MSYSTEM || env.SHELL ? 'posix' : 'powershell'
}

function quoteCommandArg(value, shell = invokingShell()) {
  const text = String(value)
  return shell === 'powershell'
    ? `'${text.replaceAll("'", "''")}'`
    : `'${text.replaceAll("'", "'\\''")}'`
}

function positiveIndex(value, label, choices) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    die(choices === undefined ? `${label} must be a positive integer` : `${label} must be a positive integer; available: ${JSON.stringify(choices)}`)
  return Number(value)
}

function tailLineLimit(value) {
  if (value === undefined) return 15
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    die('validate --tail must be a nonnegative integer')
  return Number(value)
}

function checkPassed(check) {
  const expected = Array.isArray(check.expectedExitCodes) ? check.expectedExitCodes : [0]
  return expected.includes(check.exitCode) && !check.error && !check.signal
}

function checkOutput(check) {
  const stdout = typeof check.stdout === 'string' ? check.stdout : ''
  const stderr = typeof check.stderr === 'string' ? check.stderr : ''
  if (!stdout || !stderr) return stdout + stderr
  return stdout + (stdout.endsWith('\n') || stdout.endsWith('\r') ? '' : '\n') + stderr
}

function printValidationTail(checks, limit) {
  if (limit === 0) return
  for (const [index, check] of checks.entries()) {
    if (check.kind !== 'functional' && checkPassed(check)) continue
    const lines = checkOutput(check).split(/\r\n|\n|\r/)
    while (lines.at(-1) === '') lines.pop()
    if (!lines.length) continue
    const tail = lines.slice(-limit)
    log(`[prumo] check ${index + 1}/${checks.length} output tail (${tail.length} lines; exit ${check.exitCode ?? 'unknown'}; reused ${tr(check.reusedAt ? 'yes' : 'no')}; summary labels are textual only)`)
    for (const line of tail) {
      const visible = line.length > 1024 ? `…${line.slice(-1024)}` : line
      const summary = /\b(?:summary|results?|total|passed|failed|skipped|errors?)\b|\b\d+\s+(?:tests?|checks?|cases?|scenarios?)\b/i.test(visible)
      console.log(`  ${summary ? tr('SUMMARY') : '|'} ${visible}`)
    }
  }
}

/** `from` pode alcançar `to` pelas deps? Duas tarefas tão relacionadas são ORDERED, nunca concorrentes. */
function reaches(byId, from, to, seen = new Set()) {
  if (from === to) return true
  if (seen.has(from)) return false
  seen.add(from)
  return (byId[from]?.deps ?? []).some((d) => reaches(byId, d, to, seen))
}

/** Os prefixos de caminho colidem quando um contém o outro. */
function pathsCollide(a, b) {
  return a.startsWith(b) || b.startsWith(a)
}

function touchPathSegments(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) return null
  return normalized.split('/').filter(part => part && part !== '.')
}

function projectCwd(stored) {
  if (args.cwd !== undefined) {
    if (!args.cwd.trim()) die(tr('project cwd is not an accessible directory: {0}', args.cwd))
    const directory = resolve(args.cwd)
    try { if (statSync(directory).isDirectory()) return directory } catch { /* erro informado abaixo */ }
    die(tr('project cwd is not an accessible directory: {0}', directory))
  }
  if (typeof stored === 'string' && stored.trim()) return resolve(stored)
  let cwd = process.cwd(), central = storageHome(), root = ROOT
  // Caminhos equivalentes da central não podem ser confundidos com o repositório do projeto.
  try { cwd = realpathSync(cwd); central = realpathSync(central); root = realpathSync(root) } catch { /* preserva a comparação lexical quando a pasta não está acessível */ }
  return cwd === central || (inside(central, root) && inside(root, cwd)) ? undefined : process.cwd()
}

function validationRoots(task, cwd) {
  if (task.project) return [task.project]
  const steps = Array.isArray(task.validation) ? task.validation : []
  const roots = steps.length
    ? steps.map(step => typeof step?.cwd === 'string' && step.cwd.trim() ? resolve(step.cwd) : cwd)
    : [cwd]
  return [...new Set(roots.filter(Boolean))]
}

function pathDistance(left, right) {
  const a = process.platform === 'win32' ? left.toLowerCase() : left
  const b = process.platform === 'win32' ? right.toLowerCase() : right
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return row[b.length]
}

function closestTouchPath(root, parts) {
  let parent = root
  const found = []
  for (let index = 0; index < parts.length; index++) {
    let entries
    try { entries = readdirSync(parent, { withFileTypes: true }) } catch { return null }
    const wanted = parts[index]
    const equal = name => process.platform === 'win32' ? name.toLowerCase() === wanted.toLowerCase() : name === wanted
    const exact = entries.find(entry => equal(entry.name))
    if (exact) {
      found.push(exact.name)
      parent = join(parent, exact.name)
      if (index < parts.length - 1 && !exact.isDirectory()) return null
      continue
    }
    const candidates = entries.map(entry => ({ name: entry.name, distance: pathDistance(wanted, entry.name) }))
      .sort((a, b) => a.distance - b.distance)
    const best = candidates[0]
    if (!best || best.distance > Math.max(1, Math.floor(wanted.length / 3)) || candidates[1]?.distance === best.distance)
      return null
    const suggestion = [...found, best.name, ...parts.slice(index + 1)]
    try { statSync(resolve(root, ...suggestion)); return suggestion.join('/') } catch { return null }
  }
  return null
}

function warnPlanTouchPaths(plan, cwd, state) {
  let unknownRootWarned = false
  // Nada é gravado no projeto durante os avisos: a lista de arquivos do Git e o tamanho de cada um valem para todas as tarefas.
  const inventory = new Map()
  for (const task of plan.tasks) {
    for (const directory of new Set((Array.isArray(task.validation) ? task.validation : [])
      .map(step => step?.cwd).filter(value => typeof value === 'string' && value.trim()))) {
      const mismatch = validationProjectMismatch(task, cwd, directory)
      if (mismatch) printValidationProjectWarning(mismatch)
    }
    if (!Array.isArray(task.touches) || !task.touches.length) continue
    // O start lê a evidência da entrega no projeto da tarefa; avisar aqui evita discutir e planejar touches que ele recusará.
    // Tarefa encerrada não volta a passar pelo start, então não há o que medir.
    if (!preservesCompletedContract(state?.tasks[task.id])) {
      try { assertReadingLimit(task, cwd, inventory) } catch (error) { if (error.readingLimit) log('[prumo] ' + readingLimitMessage(task.id, error)) }
    }
    const roots = validationRoots(task, cwd)
    if (!roots.length) {
      if (!unknownRootWarned) log('[prumo] ' + tr('touches check skipped: project directory is unknown; use sync-plan --cwd <project> or declare validation step.cwd'))
      unknownRootWarned = true
      continue
    }
    const accessible = roots.filter(root => {
      try { return statSync(root).isDirectory() } catch { return false }
    })
    const inaccessible = roots.filter(root => !accessible.includes(root))
    for (const touch of task.touches) {
      const parts = touchPathSegments(touch)
      if (!parts) {
        log('[prumo] ' + tr('touches check not run for task {0} path "{1}": only repository-relative paths can be checked',
          task.id, touch))
        continue
      }
      if (accessible.some(root => {
        try { statSync(resolve(root, ...parts)); return true } catch { return false }
      })) continue
      if (!accessible.length) {
        log('[prumo] ' + tr('touches check not run for task {0} path "{1}": validation repository/cwd is inaccessible ({2})',
          task.id, touch, roots.join(', ')))
        continue
      }
      const suggestion = accessible.map(root => closestTouchPath(root, parts)).find(Boolean)
      log('[prumo] ' + tr('touches warning: task {0} path "{1}" was not found in validation repository/cwd {2}{3}; a new file or folder is allowed, so confirm this is intentional',
        task.id, touch, accessible.join(', '), suggestion ? tr(' — closest existing path: {0}', suggestion) : ''))
      if (inaccessible.length)
        log('[prumo] ' + tr('touches check not run in inaccessible validation repository/cwd: {0}', inaccessible.join(', ')))
    }
  }
}

// O planejador descobre aqui como marcar um critério que afirma comportamento do código.
const CODE_CLAIM_VERIFICATION_MODEL = 'verification item: {"criterion": "<observable result>", "check": <validation step>}; when the criterion asserts code behavior, add "codeClaim": true and "codeReference": {"file": "<path>", "line": <n>}'

function warnCodeClaim(task, criterion, label) {
  // Somente o booleano true marca uma afirmação de código; outro valor seria ignorado sem que o plano soubesse.
  if (criterion?.codeClaim !== undefined && typeof criterion.codeClaim !== 'boolean')
    log('[prumo] ' + tr('WARNING: task {0} {1} has codeClaim {2}; use codeClaim: true (a boolean) to mark a code claim', task.id, label, JSON.stringify(criterion.codeClaim)))
  if (criterion?.codeClaim !== true) return
  const reference = criterion.codeReference, missing = []
  if (typeof reference?.file !== 'string' || !reference.file.trim() || reference.file.includes('\0')) missing.push('codeReference.file')
  if (!Number.isSafeInteger(reference?.line) || reference.line < 1) missing.push('codeReference.line')
  if (missing.length) log('[prumo] ' + tr('WARNING: task {0} {1} is marked as a code claim; provide {2}. Check the cited behavior independently; a reference alone does not prove it', task.id, label, missing.join(', ')))
}

function warnValidationProse(plan, historical, cwd) {
  const found = new Map()
  for (const task of plan.tasks) {
    if (historical.has(task.id)) continue
    for (const [index, step] of (Array.isArray(task.validation) ? task.validation : []).entries()) {
      warnCodeClaim(task, step, `validation #${index + 1}`)
      if (task.validationMode === 'inspection') continue
      const prose = /^\s*(?:inspecionar|conferir|revisar|verificar|inspect|review|verify|check)\s+(?:o|a|os|as|the|that|if)\s/iu.test(step.run)
      // Só avisa: o comando pode existir apenas no ambiente de execução, então nunca recusa.
      const unresolved = prose ? null : unresolvedValidationCommand(step.run, resolve(cwd ?? process.cwd(), step.cwd ?? '.'), { found })
      if (prose)
        log('[prumo] ' + tr('WARNING: task {0} validation step {1} looks like inspection prose. run executes a shell command; confirm an executable check before dispatch. For a justified manual inspection, approve validationMode: inspection and inspectionReason; no command was executed and no receipt was recorded', task.id, index + 1))
      else if (unresolved)
        log('[prumo] ' + tr('WARNING: task {0} validation step {1} starts with "{2}", which is not an executable on PATH, a shell builtin or an existing path. run executes a shell command; confirm an executable check before dispatch. For a justified manual inspection, approve validationMode: inspection and inspectionReason; no command was executed and no receipt was recorded', task.id, index + 1, unresolved))
    }
  }
}

function warnTaskPlan(task, plan, state) {
  for (const index of repeatedPlanQuestions(task, plan, state.phaseWorkflows?.[task.phase]?.discovery))
    log(`[prumo] planning warning: ${task.id} openQuestions[${index}] repeats a literally answered discussion/decision question; inspect the current contract and answer before retaining it. No answer or resolution was inferred.`)
  if (!plan.writes?.length)
    log('[prumo] ' + tr('task plan warning: {0} declares no writes; confirm the executor stays within approved touches', task.id))
  if (plan.externalDeliverables?.length)
    log('[prumo] ' + tr('External deliverables for {0}: {1}; locations are descriptive, not write authorization; retain approved touches and independent evidence',
      task.id, JSON.stringify(plan.externalDeliverables)))
  for (let index = 0; index < plan.verification.length; index++) {
    const item = plan.verification[index]
    warnCodeClaim(task, item, `verification #${index + 1}`)
    for (const resource of new Set(item.requires ?? [])) {
      if (task.unavailable?.includes(resource))
        log('[prumo] ' + tr('planning warning: task {0} verification {1} requires unavailable resource {2}; keep it pending for the reviewer',
          task.id, index + 1, resource))
    }
  }
}

/* Identifica o código que está de fato em execução. O instalador grava .prumo-install.json ao lado de
   scripts/; uma cópia do código-fonte tem package.json ali. A infraestrutura de testes só é informada
   quando o marcador a registra, nunca inferida. */
let dashboardDiagnostic
async function printEngineIdentity() {
  const engineFile = fileURLToPath(import.meta.url)
  const skillDir = dirname(dirname(engineFile))
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
  let marker = null
  try {
    const value = JSON.parse(readFileSync(join(skillDir, '.prumo-install.json'), 'utf8').replace(/^﻿/, ''))
    if (value?.product === 'prumo') marker = value
  } catch { /* cópia do código-fonte ou scripts copiados */ }
  if (!marker) {
    let version = tr('unknown version'), id = null
    try { version = JSON.parse(readFileSync(join(skillDir, 'package.json'), 'utf8')).version ?? version } catch { /* scripts copiados */ }
    try { id = (await import('./installation-bundle.mjs')).contentId('en', { packageRoot: skillDir }) } catch { /* cópia incompleta */ }
    log('[prumo] ' + tr('Prumo {0} ({1}) — source checkout without an installation marker; harness not recorded',
      version, id ?? tr('content identifier unavailable')))
    return
  }
  const harness = typeof marker.harness === 'string' && marker.harness ? marker.harness : tr('harness not recorded')
  const installedVersion = marker.version ?? tr('unknown version')
  if (marker.contentId) log(`[prumo] Prumo ${installedVersion} (${marker.contentId}) — ${harness}`)
  else log('[prumo] ' + tr('Prumo {0} (content identifier missing — run prumo update) — {1}', installedVersion, harness))
  let engineHash = null
  try { engineHash = sha256(readFileSync(engineFile)) } catch { /* arquivo do engine ilegível */ }
  if (marker.engineHash && engineHash && marker.engineHash !== engineHash)
    log('[prumo] ' + tr('WARNING: the running engine.mjs differs from the installation marker ({0} {1}); run prumo status --verify-install, then prumo update',
      installedVersion, marker.contentId ?? tr('content identifier missing')))
  try {
    const { engineDashboardMismatch, registeredDashboardIdentity } = await import('./installation-bundle.mjs')
    const mismatch = engineDashboardMismatch(skillDir, await registeredDashboardIdentity({ home: homedir(), diagnostic: dashboardDiagnostic }))
    if (mismatch) log('[prumo] ' + tr('WARNING: engine content {0} differs from dashboard content {1}; run prumo update',
      mismatch.engineContentId, mismatch.dashboardContentId))
  } catch { /* Cópias incompletas não comprovam divergência de conteúdo. */ }
  if (args['verify-install'] !== true) return
  let current = null
  try {
    const lang = ['en', 'pt-BR'].includes(marker.lang) ? marker.lang : 'en'
    current = (await import('./installation-bundle.mjs')).contentId(lang, { packageRoot: skillDir })
  } catch { /* instalação incompleta */ }
  if (current && current === marker.contentId) log('[prumo] ' + tr('installed files match the installation marker ({0})', current))
  else log('[prumo] ' + tr('WARNING: installed files differ from the installation marker (marker {0}, files {1}); run prumo update',
    marker.contentId ?? tr('content identifier missing'), current ?? tr('content identifier unavailable')))
}

function printContractDriftWarnings(state) {
  const drift = contractDrift(state)
  if (!drift.available) {
    log('[prumo] ' + tr('approved plan source unavailable ({0}); contract drift was not checked', tr(drift.reason)))
    return
  }
  if (drift.planFields.length)
    log('[prumo] ' + tr('contract drift: approved plan fields: {0} — run sync-plan', drift.planFields.join(', ')))
  const preserved = []
  for (const item of drift.tasks) {
    const task = displayIdentifier(item.task)
    if (preservedContractDrift(state, item)) {
      preserved.push(task)
      continue
    }
    if (item.fields.includes('notSynchronized'))
      log('[prumo] ' + tr('contract drift: task {0} is new in the approved plan and not synchronized — run sync-plan', task))
    else if (item.fields.includes('missingFromApprovedPlan'))
      log('[prumo] ' + tr('contract drift: task {0} is missing from the approved plan; sync-plan refuses task removal without explicit --remove and --reason for eligible unstarted tasks — restore it or inspect the removal with --dry-run', task))
    else log('[prumo] ' + tr('contract drift: task {0} fields: {1} — run sync-plan', task, item.fields.join(', ')))
  }
  if (preserved.length) log('[prumo] ' + tr('completed task contracts preserved: {0} — inspect with show-contract <task> --diff; create a follow-up task for approved changes', preserved.join(', ')))
}

function ageLabel(startedAt) {
  const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000))
  if (!Number.isFinite(elapsed)) return tr('unknown age')
  if (elapsed < 60) return tr('{0}s', elapsed)
  if (elapsed < 3600) return tr('{0}m', Math.floor(elapsed / 60))
  return tr('{0}h', Math.floor(elapsed / 3600))
}

function printPlanningRoundProgress(state) {
  // Uma rodada ainda aberta quando uma alteração posterior de contrato (sync-plan) exigiu confirmação não conta mais
  // como trabalho em andamento: ela não pode aparecer como "open", ou o orquestrador aguardará artefatos que
  // finish-planning recusaria.
  const invalidated = (owner, round) => !round.endedAt && typeof owner.contractConfirmationRequired?.at === 'string' &&
    Date.parse(owner.contractConfirmationRequired.at) >= Date.parse(round.startedAt)
  const line = (id, round, recorded, total, owner) => round.endedAt
    ? tr('planning round {0} ({1}) completed for {2}; artifacts {3}/{4}',
      id, round.n, ageLabel(round.startedAt), recorded, total)
    : invalidated(owner, round)
      ? tr('planning round {0} ({1}) is stale after a contract change; artifacts {2}/{3}', id, round.n, recorded, total)
      : tr('planning round {0} ({1}) {2} for {3}; artifacts {4}/{5}',
        id, round.n, tr('open'), ageLabel(round.startedAt), recorded, total)
  for (const phase of Object.values(state.phaseWorkflows ?? {})) {
    const round = phase.planningAttempts?.at(-1)
    if (!round || (round.endedAt && round.result !== 'planned')) continue
    const historicalTargets = round.endedAt ? (round.excludedTargets ?? [])
      .filter(item => Date.parse(item.at) >= Date.parse(round.endedAt)).map(item => item.task) : []
    const targets = [...new Set([...(round.targets ?? []), ...historicalTargets])]
    const total = targets.length
    // Uma rodada aberta que conhece seu diretório de artefatos contabiliza os arquivos já gravados ali.
    const recorded = Number.isSafeInteger(round.artifactCount) ? round.artifactCount :
      !round.endedAt && typeof round.planDir === 'string' ?
        targets.filter(id => existsSync(join(round.planDir, `task-plan-${id}.json`))).length :
      targets.filter(id => {
        const plan = state.tasks[id]?.taskPlan
        return plan?.phaseId === phase.id && plan.phaseBinding?.discussionRoundId === round.discussionRoundId &&
          plan.phaseBinding?.plannerRound === round.n
      }).length
    log('[prumo] ' + line(phase.id, round, recorded, total, phase))
  }
  for (const task of Object.values(state.tasks)) {
    if (task.phase || state.plan.planningMode === 'phase') continue
    const round = task.planningAttempts?.at(-1)
    if (!round || (round.endedAt && round.result !== 'planned')) continue
    const recorded = Number.isSafeInteger(round.artifactCount) ? round.artifactCount :
      (task.taskPlan?.startedAt === round.startedAt && task.taskPlan?.context === round.context ? 1 : 0)
    log('[prumo] ' + line(task.id, round, recorded, 1, task))
  }
}

function printPendingContractConfirmations(state) {
  for (const phase of Object.values(state.phaseWorkflows ?? {})) {
    if (!phase.contractConfirmationRequired) continue
    const tasks = (phase.contractConfirmationRequired.tasks ?? []).map(displayIdentifier).join(', ')
    log('[prumo] ' + tr('contract confirmation required for phase {0}: {1}', phase.id, tasks || tr('current phase tasks')))
    if ((phase.contractConfirmationRequired.tasks ?? phaseMembers(state, phase.id).map(task => task.id))
      .some(id => !state.tasks[id]?.individualPlanning))
      log('[prumo] ' + tr('skipping discussion is unavailable: inspect each updated contract with show-contract <task> --diff, then use begin-phase-discussion {0} and record the explicit user acceptance with confirmsContract', phase.id))
  }
  for (const task of Object.values(state.tasks)) {
    if (task.contractConfirmationRequired || individualPhaseConfirmation(state, task)) {
      log('[prumo] ' + tr('contract confirmation required for task {0}', displayIdentifier(task.id)))
      log('[prumo] ' + tr('skipping discussion is unavailable: inspect show-contract {0} --diff, then use begin-discussion {0} and record the explicit user acceptance with confirmsContract', displayIdentifier(task.id)))
      const dependencyChange = pausedDependencyOnlyChange(state, task)
      // O aceite exige as novas dependências concluídas; antes disso, a orientação é aguardar em vez de aceitar.
      const openDependencies = dependencyChange ? task.deps.filter(id => !['done', 'skipped'].includes(state.tasks[id]?.state)) : []
      if (openDependencies.length) log('[prumo] ' + tr('{0} changed only its dependencies: wait until {1} are done or skipped, then ask the user to accept the exact contract with skip-planning {0} --reason <reason> --contract <digest> --confirmed-by-user', displayIdentifier(task.id), openDependencies.join(', ')))
      else if (dependencyChange) log('[prumo] ' + tr('{0} changed only its dependencies: after the user accepts this exact contract, skip-planning {0} --reason <reason> --contract {1} --confirmed-by-user keeps the previous plan; the discussion above remains an alternative', displayIdentifier(task.id), dependencyChange.digest))
    }
  }
}

function manualInspectionPending(state, task) {
  const required = task.unavailable?.includes('manual-inspection') ||
    task.taskPlan?.verification?.some(item => item.requires?.includes('manual-inspection'))
  if (!required) return false
  const receipt = task.validations?.at(-1)
  const currentScope = !task.planningRequired || receipt?.planningScope === currentPlanningScope(state, task, receipt?.attempt)
  return !(receipt?.ok && receipt.by === 'review' && receipt.agent === task.reviewer && task.reviewer !== task.agent &&
    (receipt.reviewRound ?? 1) === (task.attempts?.at(-1)?.reviewRound ?? 1) &&
    receipt.attempt === task.attempts?.length && currentScope)
}

/* Estimativa humana opcional para fazer a tarefa manualmente, armazenada em minutos inteiros para que cada leitor
   compare o mesmo valor. Aceita minutos (45), "4h", "4h30", "90m", "45min" ou ISO "PT4H30M".
   É metadado de exibição para a visão de ganhos, nunca uma medição e nunca parte do contrato. */
function manualEstimateMinutes(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  let hours = 0, minutes = 0, match
  if ((match = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(text)) && (match[1] || match[2])) {
    hours = Number(match[1] ?? 0); minutes = Number(match[2] ?? 0)
  } else if ((match = /^(\d+)\s*h(?:\s*(\d+)\s*(?:m|min)?)?$/i.exec(text))) {
    hours = Number(match[1]); minutes = Number(match[2] ?? 0)
    if (match[2] !== undefined && minutes >= 60) return null
  } else if ((match = /^(\d+)\s*(?:m|min)$/i.exec(text))) {
    minutes = Number(match[1])
  } else return null
  const total = hours * 60 + minutes
  return Number.isSafeInteger(total) && total > 0 ? total : null
}

function validatePlan(plan, allowOverlap = false, historical = new Set(), defaultProject = projectCwd()) {
  try { assertRolePreferences(plan.rolePreferences) } catch (error) { die(error.message) }
  if (plan.maxAgents !== undefined && (!Number.isSafeInteger(plan.maxAgents) || plan.maxAgents < 1)) die('maxAgents must be a positive integer')
  if (!Array.isArray(plan.tasks) || plan.tasks.length === 0) die('plan has no tasks')
  const ids = new Set()
  const planningMode = plan.planningMode ?? ((plan.phases?.length ?? 0) ? 'phase' : 'task')
  if (!['phase', 'task'].includes(planningMode)) die('planningMode must be phase or task')
  const phaseIds = new Set()
  for (const phase of plan.phases ?? []) {
    safeId(phase.id, 'phase')
    if (phaseIds.has(phase.id)) die(`duplicate phase id ${phase.id}`)
    phaseIds.add(phase.id)
  }
  for (const t of plan.tasks) {
    if (!t.id || !t.title) die('every task needs id and title')
    try { assertEvidenceContract(t) } catch (error) { die(`task ${t.id}: ${error.message}`) }
    try { assertExplicitScope(t, historical.has(t.id) ? undefined : plan.scopePolicy) } catch (error) { die(tr('task {0}: {1}', t.id, tr(error.message))) }
    safeId(t.id)
    if (ids.has(t.id)) die(`duplicate task id ${t.id}`)
    for (const field of ['summary', 'validationSummary', 'timeCondition'])
      if (t[field] !== undefined && (typeof t[field] !== 'string' || !t[field].trim()))
        die(tr('task {0} {1} must be a nonempty string when present', t.id, field))
    if (t.label !== undefined) {
      const words = typeof t.label === 'string' && t.label.trim() ? t.label.trim().split(/\s+/u) : []
      if (!words.length || words.length > 3 || Array.from(t.label).length > 24)
        die(tr('task {0} label must have 1 to 3 words and no more than 24 characters', t.id))
    }
    if (t.manualEstimate !== undefined && manualEstimateMinutes(t.manualEstimate) === null)
      die(tr('task {0} manualEstimate must be a positive whole number of minutes or a duration such as 4h30, 90m or PT4H30M', t.id))
    if (planningMode === 'phase' && !phaseIds.has(t.phase)) die(`task ${t.id} needs a declared phase for phase planning`)
    try { assertUnavailableResources(t) } catch (error) { die(`task ${t.id}: ${error.message}`) }
    if (!historical.has(t.id))
      try { validationContract(t) } catch (error) { die(`task ${t.id}: ${error.message}`) }
    ids.add(t.id)
  }
  for (const t of plan.tasks)
    for (const d of t.deps ?? [])
      if (!ids.has(d)) die(`task ${t.id} depends on unknown task ${d}`)

  const depsOf = Object.fromEntries(plan.tasks.map((t) => [t.id, t.deps ?? []]))
  const visitState = {}
  const path = []
  const visit = (id) => {
    if (visitState[id] === 2) return null
    if (visitState[id] === 1) return [...path.slice(path.indexOf(id)), id]
    visitState[id] = 1
    path.push(id)
    for (const d of depsOf[id]) {
      const cycle = visit(d)
      if (cycle) return cycle
    }
    path.pop()
    visitState[id] = 2
    return null
  }
  for (const t of plan.tasks) {
    const cycle = visit(t.id)
    if (cycle) die(`plan has a dependency cycle: ${cycle.join(' → ')}`)
  }

  const byId = Object.fromEntries(plan.tasks.map((t) => [t.id, t]))
  const conflicts = [], resolved = new Map()
  for (let i = 0; i < plan.tasks.length; i++) {
    for (let j = i + 1; j < plan.tasks.length; j++) {
      const a = plan.tasks[i]
      const b = plan.tasks[j]
      if (historical.has(a.id) || historical.has(b.id)) continue
      const shared = scopeConflicts(a, b, undefined, resolved).resources
      if (shared.length && !allowOverlap && !reaches(byId, a.id, b.id) && !reaches(byId, b.id, a.id)) {
        // Um escritor exige ordem tanto contra outro escritor quanto contra um leitor; a mensagem
        // separa os dois casos para indicar qual tarefa lê e qual escreve o recurso.
        const writes = (task, id) => task.sharedResources.some(resource => resource.id === id && resource.access === 'write')
        const format = ids => ids.map(resource => JSON.stringify(resource).slice(1, -1)).join(', ')
        const project = task => JSON.stringify(task.project ?? defaultProject ?? '-')
        const bothWrite = shared.filter(id => writes(a, id) && writes(b, id))
        const aReads = shared.filter(id => !writes(a, id))
        const bReads = shared.filter(id => !writes(b, id))
        if (bothWrite.length)
          conflicts.push(tr('{0} and {1} share write resources: {2} — add a dep between them (or --allow-overlap); projects: {3}, {4}',
            a.id, b.id, format(bothWrite), project(a), project(b)))
        for (const [reader, writer, ids] of [[a, b, aReads], [b, a, bReads]])
          if (ids.length)
            conflicts.push(tr('{0} reads and {1} writes shared resources: {2} — a reader cannot run in parallel with a writer; add a dep between them (or --allow-overlap); projects: {3}, {4}',
              reader.id, writer.id, format(ids), project(reader), project(writer)))
      }
      if (!a.touches?.length || !b.touches?.length) continue
      if (reaches(byId, a.id, b.id) || reaches(byId, b.id, a.id)) continue
      const clash = plan.scopePolicy === 'explicit' ? scopeConflicts(a, b, defaultProject, resolved).paths[0] :
        sameProject(a, b, defaultProject, resolved) && a.touches.find((pa) => b.touches.some((pb) => pathsCollide(pa, pb)))
      if (clash && !allowOverlap)
        conflicts.push(tr('{0} and {1} can run in parallel but both touch "{2}" — add a dep between them (or --allow-overlap)', a.id, b.id, clash))
    }
  }
  if (conflicts.length) die(conflicts.join('\n'))
}

function historicalTasks(state) {
  return new Set(Object.values(state?.tasks ?? {}).filter(t => ['done', 'skipped'].includes(t.state)).map(t => t.id))
}

function printSyncPlanAudit(changes, diagnostics) {
  // Alterações aplicadas são o resultado acionável da CLI. Diferenças terminais preservadas permanecem
  // estruturadas no evento e são resumidas pelo ID da tarefa abaixo, evitando uma parede
  // de campos históricos quando uma execução antiga contém muitos contratos concluídos.
  for (const change of changes.filter(item => !item.preserved)) {
    const details = change.fields.map(formatContractChange).join('; ')
    log('[prumo] ' + tr('sync-plan task {0} changed: {1}', displayIdentifier(change.task), details))
  }
  for (const finding of diagnostics.blockReasonContradictions) {
    if (finding.missingDeps.length)
      log('[prumo] ' + tr(
        'sync-plan warning: {0} blockReason cites {1}, absent from persisted deps',
        displayIdentifier(finding.task), finding.missingDeps.map(displayIdentifier).join(', '),
      ))
    if (finding.plannedMissingDeps.length)
      log('[prumo] ' + tr(
        'sync-plan warning: {0} blockReason cites {1}, absent from planned deps',
        displayIdentifier(finding.task), finding.plannedMissingDeps.map(displayIdentifier).join(', '),
      ))
    const backEdges = [...new Set([...finding.backEdgesBefore, ...finding.backEdgesAfter])]
    if (backEdges.length)
      log('[prumo] ' + tr(
        'sync-plan strong warning: {0} blockReason cites {1}, and cited tasks depend on it',
        displayIdentifier(finding.task), backEdges.map(displayIdentifier).join(', '),
      ))
  }
  for (const leaf of diagnostics.newLeaves) {
    if (leaf.severity === 'warning') {
      const blocker = diagnostics.blockReasonContradictions.find(item => item.cited.includes(leaf.task)).task
      log('[prumo] ' + tr(
        'sync-plan warning: new leaf task {0} is cited by blocked task {1}',
        displayIdentifier(leaf.task), displayIdentifier(blocker),
      ))
    } else {
      log('[prumo] ' + tr('sync-plan info: new leaf task {0} has no dependents', displayIdentifier(leaf.task)))
    }
  }
  for (const finding of diagnostics.preDiscussionFunctionalContracts) {
    const unit = finding.count === 1 ? 'functional check' : 'functional checks'
    const indexLabel = finding.indices.length === 1 ? 'new index' : 'new indices'
    const indices = finding.indices.join(', ')
    log(`[prumo] sync-plan warning: ${displayIdentifier(finding.task)} is ${taskStateLabel(finding.effective)}, but validation now has ${finding.count} ${unit} (${indexLabel} ${indices}); is this planning?`)
  }
  for (const finding of diagnostics.activeDependencyChanges) {
    log('[prumo] ' + tr('sync-plan warning: running task {0} gained unfinished dependencies {1}; it still occupies its execution resources. Use block {0} --reason <reason> before dispatching dependencies that need those resources; no task was automatically paused',
      displayIdentifier(finding.task), finding.dependencies.map(displayIdentifier).join(', ')))
  }
  for (const invalidation of diagnostics.invalidatedWorkflows) {
    const workflow = tr(invalidation.workflow)
    const label = invalidation.task ? `${displayIdentifier(invalidation.task)} ${workflow}` :
      `${displayIdentifier(invalidation.id)} ${workflow}`
    log('[prumo] ' + tr('sync-plan warning: {0} was invalidated: {1}', label, invalidation.cause))
  }
}

const samePlanFile = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

// renumber-tasks grava a fonte da execução num arquivo novo e mantém o plano com o nome original no disco; editar esse arquivo
// não muda o que o sync-plan lê, inclusive quando ele roda sem --plan e responde que nada mudou.
function printOriginalPlansAfterRenumber(state, source) {
  // O aviso só vale quando o plano verificado é a fonte criada pelo próprio renumber-tasks. Com --plan apontando outro arquivo,
  // esse arquivo é que passa a ser a fonte; e depois de uma troca de fonte pelo sync-plan, a fonte já não veio da renumeração.
  if (!/[\\/][^\\/]*-renumbered-[0-9a-f-]{36}\.plan\.json$/.test(String(state.plan.source)) ||
      !samePlanFile(resolve(state.plan.source), source)) return
  const originals = new Set()
  for (const migration of [...(state.taskIdMigrations ?? []), ...(state.phaseIdMigrations ?? [])]) {
    let original
    // Sem a cópia do estado anterior no backup não há nome original conhecido; o sync-plan segue sem o aviso.
    try { original = JSON.parse(readFileSync(join(migration.backup, 'state.json'), 'utf8')).plan.source } catch { continue }
    if (existsSync(original) && !samePlanFile(resolve(original), source)) originals.add(original)
  }
  for (const original of originals)
    log('[prumo] ' + tr('WARNING: renumber-tasks moved this run source to {0}; the plan file with the original name {1} still exists and is not read by sync-plan. Edit {0} instead', JSON.stringify(state.plan.source), JSON.stringify(original)))
}

function printPreservedPlanDifferences(changes, storedSource, source) {
  log('[prumo] ' + tr('Run source plan: {0}; checked plan: {1}', JSON.stringify(storedSource ?? '-'), JSON.stringify(source)))
  for (const change of changes.filter(item => item.preserved))
    log('[prumo] ' + tr('Preserved task {0} differs in fields: {1}', displayIdentifier(change.task), change.fields.map(field => field.field).join(', ')))
  // Após renumber-tasks a fonte do run é um arquivo novo; editar o arquivo com o nome original não altera o que a execução compara.
  // Sem o arquivo-fonte no disco a execução lê a cópia central, e o aviso não manda editar um arquivo inexistente.
  if (storedSource && existsSync(storedSource) && !samePlanFile(resolve(storedSource), source))
    log('[prumo] ' + tr('The checked plan {0} is not the plan this run uses as its source; edit {1} (renumber-tasks creates a new source file) or pass it with --plan', JSON.stringify(source), JSON.stringify(storedSource)))
}

function readPlan(planPath, state) {
  const source = resolve(planPath)
  const plan = JSON.parse(readFileSync(source, 'utf8'))
  const validationPlan = state ? { ...plan, planningMode: state.plan.planningMode ?? 'task' } : plan
  const historical = historicalTasks(state)
  validatePlan(validationPlan, args['allow-overlap'] === true, historical, projectCwd(state?.plan.cwd))
  for (const task of plan.tasks) if (state && !Object.hasOwn(state.tasks, task.id) && Object.hasOwn(state.taskIdAliases ?? {}, task.id))
    die(tr('Task {0} conflicts with historical alias {0} for task {1}; choose a different identifier', task.id, state.taskIdAliases[task.id]))
  for (const task of plan.tasks) if (Object.hasOwn(state?.removedTasks ?? {}, task.id))
    die(tr('Task {0} uses a removed task identifier; keep its history and choose a new identifier', task.id))
  warnValidationProse(plan, historical, projectCwd(state?.plan.cwd))
  const identifierTasks = state ? plan.tasks.map(task => ['done', 'skipped'].includes(state.tasks[task.id]?.state)
    ? { ...task, deps: state.tasks[task.id].deps } : task) : plan.tasks
  const identifierProblem = taskIdentifierProblem(identifierTasks, state ? [...Object.keys(state.tasks), ...Object.keys(state.removedTasks ?? {})] : undefined, state?.tasks,
    { phases: plan.phases ?? [], existingPhases: (state?.plan.phases ?? []).map(phase => phase.id), reservedIds: Object.keys(state?.taskIdAliases ?? {}) })
  if (identifierProblem) die(tr(identifierProblem.message, ...identifierProblem.values))
  const phaseProblem = phaseIdentifierProblem(plan.phases ?? [], (state?.plan.phases ?? []).map(phase => phase.id), plan.tasks)
  if (phaseProblem) die(tr(phaseProblem.message, ...phaseProblem.values))
  return { plan, source }
}

function approvedTaskRemovals(state, plan) {
  const missing = Object.keys(state.tasks).filter(id => !plan.tasks.some(task => task.id === id))
  if (args.remove === undefined) {
    if (args.reason !== undefined) die(tr('sync-plan --reason requires --remove <task,...>'))
    if (missing.length) die(`sync-plan is additive: plan removed ${missing.join(', ')}`)
    return []
  }
  const requested = args.remove.split(',').map(id => id.trim())
  if (requested.some(id => !id) || new Set(requested).size !== requested.length ||
      JSON.stringify([...requested].sort()) !== JSON.stringify([...missing].sort()))
    die(tr('sync-plan --remove must list exactly the tasks omitted from the approved plan, without duplicates: {0}', missing.join(', ')))
  if (!args.reason?.trim()) die(tr('sync-plan --remove requires --reason explaining the approved removal'))
  if (args.propose) die(tr('sync-plan --remove cannot be combined with --propose; approve the removal before changing the active plan'))
  for (const id of requested) {
    const task = state.tasks[id]
    if (!['pending', 'skipped'].includes(task.state) || task.attempts.length || task.validations?.length || task.state === 'pending' && task.notes?.length)
      die(tr('Cannot remove {0}: only pending tasks without notes or skipped tasks, without execution attempts or validation receipts, can be removed; preserve executed history', id))
    const dependent = Object.values(state.tasks).find(other => other.deps.includes(id) ||
      other.taskPlan?.unresolvedInputs?.some(input => input.task === id) ||
      other.taskPlan?.openQuestions?.some(question => question?.decideBy?.beforeTask === id))
    if (dependent) die(tr('Cannot remove {0}: task {1} still references it; update and approve that contract first', id, dependent.id))
    const resolutions = questionResolutionMap(state)
    const question = openQuestionRecords(state).find(item => item.sourceTask === id &&
      !item.question.answer && !resolutions.has(item.ref) &&
      (item.decideBy?.beforeTask || item.decideBy?.beforePhase))
    if (question) die(tr('Cannot remove {0}: unanswered question {1} still governs another task or phase; record its resolution before removing the task', id, question.ref))
    const rounds = [...(task.discussionAttempts ?? []), ...(task.planningAttempts ?? []),
      ...Object.values(state.phaseWorkflows ?? {}).flatMap(phase =>
        [...(phase.discussionAttempts ?? []), ...(phase.planningAttempts ?? [])].filter(round => round.targets?.includes(id)))]
    if (rounds.some(round => !round.endedAt))
      die(tr('Cannot remove {0}: a discussion or planning round is still open; finish it before changing the plan', id))
  }
  return requested
}

// A validation cwd written as a Windows drive path breaks in two shell-quoting cases. Backslashes consumed by the shell
// leave a drive-relative path (a drive letter followed directly by folder names) that names no fixed folder: refuse it when
// the contract is built, so the error appears at plan approval instead of at validation. Backslashes escaped twice name
// the same folder as the single-separator form but are stored as a different text: keep the single-separator form.
function contractValidation(validation) {
  if (!Array.isArray(validation)) return validation
  validation.forEach(step => {
    const cwd = step?.cwd
    if (typeof cwd !== 'string') return
    if (/^[A-Za-z]:(?![\\/])/.test(cwd))
      die(tr('Validation cwd "{0}" looks like a Windows path whose backslashes were consumed by the shell; use a quoted absolute path with forward slashes, for example "C:/work/project"', cwd))
  })
  return normalizedValidation(validation)
}

function taskFromPlan(t) {
  return {
    id: t.id,
    phase: t.phase ?? null,
    title: t.title,
    label: t.label,
    summary: t.summary,
    validationSummary: t.validationSummary,
    timeCondition: t.timeCondition,
    manualEstimate: t.manualEstimate === undefined ? undefined : manualEstimateMinutes(t.manualEstimate),
    deps: t.deps ?? [],
    validation: contractValidation(t.validation) ?? '',
    validationMode: t.validationMode,
    inspectionReason: t.inspectionReason,
    requireReview: t.requireReview,
    maxAttempts: t.maxAttempts,
    tags: t.tags ?? [],
    touches: t.touches ?? [],
    ...(t.project === undefined ? {} : { project: t.project }),
    ...(t.writeScope === undefined ? {} : { writeScope: t.writeScope }),
    ...(t.sharedResources === undefined ? {} : { sharedResources: t.sharedResources }),
    ...Object.fromEntries(['textRules', 'deliveries', 'numericProvenance'].filter(key => t[key] !== undefined).map(key => [key, structuredClone(t[key])])),
    unavailable: t.unavailable === undefined ? undefined : [...new Set(t.unavailable)],
    state: 'pending',
    discussionRequired: true,
    discussionAttempts: [],
    discussionSkips: [],
    discoveryRequired: true,
    planningRequired: true,
    planner: null,
    planningAttempts: [],
    planningHistory: [],
    planningSkips: [],
    agent: null,
    reviewer: null,
    attempts: [],
    validations: [],
    notes: [],
  }
}

function globalPlanValues(plan) {
  return {
    name: plan.name,
    description: plan.description ?? '',
    requireReview: plan.requireReview !== false,
    ...(plan.scopePolicy === undefined ? {} : { scopePolicy: plan.scopePolicy }),
  }
}

function beginPlanning(state, task, agent, context = planningContext(state, task), digest = task.discovery?.digest) {
  task.planningRequired = true
  task.planner = agent
  task.planningAttempts ??= []
  task.planningHistory ??= []
  task.planningAttempts.push({ n: task.planningAttempts.length + 1, agent,
    startedAt: new Date().toISOString(), activityTiming: 'explicit', activityIntervals: [],
    context, attempt: task.attempts.length + (task.planningReturn ? 0 : 1),
    contextSnapshot: taskContextSnapshot(state, task),
    ...(digest ? { discoveryDigest: digest } : {}) })
  task.state = 'planning'
}

function closePlanning(task, result, cause) {
  const round = task.planningAttempts?.at(-1)
  if (round && !round.endedAt) Object.assign(round, { endedAt: new Date().toISOString(), result,
    ...(cause ? { cause } : {}) })
}

function closeDiscussion(task, result, cause) {
  const round = task.discussionAttempts?.at(-1)
  if (round && !round.endedAt) Object.assign(round, { endedAt: new Date().toISOString(), result,
    ...(cause ? { cause } : {}) })
}

function currentDiscussion(state, task, attempt = task.attempts.length + (task.planningReturn ? 0 : 1)) {
  const round = task.discussionAttempts?.at(-1)
  return round?.result === 'discussed' && round.context === planningContext(state, task, { attempt }) &&
    round.attempt === attempt &&
    task.discovery?.roundId === round.roundId && task.discovery?.nonce === round.nonce &&
    task.discovery?.digest === round.discoveryDigest && task.discovery.digest === discoveryDigest(task.discovery)
}

function phaseMembers(state, phaseId) {
  return Object.values(state.tasks).filter(task => task.phase === phaseId)
}

function getPhase(state, phaseId) {
  const phase = Object.hasOwn(state.phaseWorkflows ?? {}, phaseId) ? state.phaseWorkflows[phaseId] : undefined
  if (!phase) die(`unknown phase "${phaseId}"`)
  return phase
}

function phaseTargets(state, phaseId) {
  return phaseMembers(state, phaseId).filter(task => !['done', 'skipped'].includes(task.state) && !isExternalBlock(task) && !task.individualPlanning &&
    usesCurrentPlanning(state, task) &&
    !(task.taskPlan?.phaseId === phaseId && hasCurrentTaskPlan(state, task)))
}

function individualPhaseConfirmation(state, task) {
  const phase = state.phaseWorkflows?.[task.phase]
  return task.individualPlanning && phase?.contractConfirmationRequired?.tasks?.includes(task.id) ? phase : null
}

// O aceite individual remove apenas sua própria pendência, preservando os demais contratos da fase.
function reconcileIndividualConfirmation(state, task, round, digest) {
  const phase = individualPhaseConfirmation(state, task)
  if (!phase) return
  phase.contractConfirmationHistory ??= []
  phase.contractConfirmationHistory.push({ confirmation: structuredClone(phase.contractConfirmationRequired),
    at: new Date().toISOString(), task: task.id, roundId: round.roundId,
    contracts: [{ task: task.id, digest: phasePlanningContext(state, task) }], discoveryDigest: digest, result: 'confirmed' })
  const tasks = phase.contractConfirmationRequired.tasks.filter(id => id !== task.id)
  phase.contractConfirmationRequired = tasks.length ? { ...phase.contractConfirmationRequired, tasks } : null
}

function phaseDiscussionTargets(state, phaseId, round = null) {
  const targets = phaseTargets(state, phaseId)
  if (targets.length || !round?.targetsFallback) return targets
  return phaseMembers(state, phaseId).filter(task => usesCurrentPlanning(state, task) &&
    !['done', 'skipped'].includes(task.state) && !isExternalBlock(task) && !task.individualPlanning)
}

function phasePlanningBlockers(state, phaseId) {
  const blockers = new Set()
  for (const task of phaseMembers(state, phaseId)) {
    if (['done', 'skipped'].includes(task.state) || isExternalBlock(task) || task.individualPlanning || !usesCurrentPlanning(state, task)) continue
    for (const id of task.deps ?? []) {
      const dep = state.tasks[id]
      if (dep?.phase !== phaseId && !['done', 'skipped'].includes(dep?.state)) {
        blockers.add(dep?.phase ?? id)
      }
    }
  }
  return [...blockers]
}

function logExcludedTasks(state, phaseId) {
  const tasks = phaseMembers(state, phaseId).filter(isExternalBlock)
  if (tasks.length) log('[prumo] ' + tr('Outside this round (blocked): {0}', tasks.map(task => `${task.id} — ${task.blockReason || tr('external input pending')}`).join('; ')))
  // Dependentes de uma tarefa bloqueada continuam na rodada; adiá-los é uma escolha do usuário, nunca automática.
  const blocked = new Set(tasks.map(task => task.id))
  const dependents = phaseMembers(state, phaseId).filter(task => !['done', 'skipped'].includes(task.state) &&
    !isExternalBlock(task) && !task.individualPlanning && (task.deps ?? []).some(id => blocked.has(id)))
  if (!dependents.length) return
  const list = items => items.length > 1 ? items.slice(0, -1).join(', ') + tr(' and ') + items.at(-1) : items[0]
  const blockers = [...new Set(dependents.flatMap(task => task.deps.filter(id => blocked.has(id))))]
  const template = dependents.length > 1
    ? blockers.length > 1 ? 'WARNING: {0} depend on {1}, all blocked in this phase; they stay in this round. To plan them later, run: {2}'
      : 'WARNING: {0} depend on {1}, blocked in this phase; they stay in this round. To plan them later, run: {2}'
    : blockers.length > 1 ? 'WARNING: {0} depends on {1}, all blocked in this phase; it stays in this round. To plan it later, run: {2}'
      : 'WARNING: {0} depends on {1}, blocked in this phase; it stays in this round. To plan it later, run: {2}'
  log('[prumo] ' + tr(template, list(dependents.map(task => task.id)), list(blockers),
    dependents.map(task => `defer ${task.id} --reason ${tr('<reason>')}`).join('; ')))
}

function excludeBlockedPhaseTask(state, task, decision = null) {
  const phase = state.phaseWorkflows?.[task.phase]
  if (!phase || !isExternalBlock(task) && !decision) return
  task.individualPlanning = true
  for (const record of [phase.discussionAttempts?.at(-1), phase.discussionSkips?.at(-1), phase.planningAttempts?.at(-1)]) {
    if (!record?.targets?.includes(task.id) || record.endedAt) continue
    record.originalTargets ??= [...record.targets]
    record.excludedTargets ??= []
    record.excludedTargets.push({ task: task.id, reason: decision?.reason ?? task.blockReason, at: new Date().toISOString() })
    record.targets = record.targets.filter(id => id !== task.id)
    if (Object.hasOwn(record.workers ?? {}, task.id)) {
      stopOpenActivity(record.workers[task.id], new Date().toISOString())
      record.workers[task.id].endedAt = new Date().toISOString()
      if (decision) record.workers[task.id].result = 'skipped'
    }
    if (record.activeTargets) record.activeTargets = record.activeTargets.filter(id => id !== task.id)
    if (record.queuedTargets) record.queuedTargets = record.queuedTargets.filter(id => id !== task.id)
    if (record.stagedPlans) record.stagedPlans = record.stagedPlans.filter(item => item.task !== task.id)
    const discussion = record === phase.planningAttempts?.at(-1) ? currentPhaseDiscussionDecision(state, phase) : null
    if (discussion) record.contextTargets = [...discussion.targets]
    else if (record.contextTargets) record.contextTargets = record.contextTargets.filter(id => id !== task.id)
    const targets = (record.contextTargets ?? record.targets).map(id => state.tasks[id]).filter(Boolean)
    record.context = phaseContext(state, phase.id, targets)
    record.contextSnapshot = phaseContextSnapshot(state, targets)
    if (phase.discovery && phase.discovery.roundId === record.roundId) phase.discovery.context = record.context
    if (record.discovery && record.discovery.roundId === record.roundId) record.discovery.context = record.context
    if (decision && !record.targets.length) {
      Object.assign(record, { endedAt: decision.at, result: 'superseded', cause: 'Task stages dispensed by user' })
      phase.state = 'pending'
    }
    if (decision && record.queuedTargets?.length)
      activatePhaseWorkers(state, record, record === phase.discussionAttempts.at(-1) ? 'discussion' : 'planning')
  }
}

function reconcileSkippedPhaseDiscussion(state, task) {
  const phase = state.phaseWorkflows?.[task.phase]
  if (!phase) return null
  const at = new Date().toISOString()
  const confirmation = phase.contractConfirmationRequired
  if (confirmation?.tasks?.includes(task.id)) {
    phase.contractConfirmationHistory ??= []
    phase.contractConfirmationHistory.push({ confirmation: structuredClone(confirmation), at, task: task.id, reason: task.skipReason, result: 'skipped' })
    const tasks = confirmation.tasks.filter(id => id !== task.id)
    phase.contractConfirmationRequired = tasks.length ? { ...confirmation, tasks } : null
  }
  const round = phase.discussionAttempts?.at(-1)
  if (!round || round.endedAt || !round.targets.includes(task.id)) return null
  round.originalTargets ??= [...round.targets]
  round.originalContext ??= round.context
  round.excludedTargets ??= []
  round.excludedTargets.push({ task: task.id, at, reason: task.skipReason, result: 'skipped' })
  round.targets = round.targets.filter(id => id !== task.id)
  for (const field of ['activeTargets', 'queuedTargets'])
    if (round[field]) round[field] = round[field].filter(id => id !== task.id)
  const worker = round.workers?.[task.id]
  if (worker) { stopOpenActivity(worker, at); worker.endedAt = at; worker.result = 'skipped' }
  const targets = round.targets.map(id => state.tasks[id]).filter(task => !['done', 'skipped'].includes(task.state))
  const closed = targets.length === 0
  if (closed) {
    stopOpenActivity(round, at)
    Object.assign(round, { endedAt: at, result: 'superseded', cause: 'All discussion targets are terminal after a task was skipped' })
    if (phase.state === 'discussing') phase.state = 'pending'
  } else {
    round.context = phaseContext(state, phase.id, targets)
    round.contextSnapshot = phaseContextSnapshot(state, targets)
    if (round.requiresContractConfirmation) {
      round.originalConfirmsContract ??= structuredClone(round.confirmsContract)
      round.confirmsContract = phaseContractDigests(state, targets)
    }
    if (round.queuedTargets) activatePhaseWorkers(state, round, 'discussion')
  }
  return { phase: phase.id, roundId: round.roundId, excludedTask: task.id, remainingTargets: targets.map(task => task.id), closed }
}

function assertExternalBlockAction(state, id) {
  const task = state.tasks[id]
  if (isExternalBlock(task)) die(tr('{0} is blocked: {1}. Use unblock before discussing, planning, reviewing or executing.',
    id, task.blockReason || tr('external input pending')))
}

function agentLimitChange() {
  if (args['confirmed-by-user'] !== true) die('set-agent-limit requires --confirmed-by-user')
  const max = Number(args.max), actor = args.actor
  if (!Number.isSafeInteger(max) || max < 1) die('maxAgents must be a positive integer')
  if (typeof actor !== 'string' || !actor.trim()) die('set-agent-limit requires --actor')
  return { max, actor: actor.trim() }
}

function eligibleDiscussionPhases(state) {
  if (state.runPause && !state.runPause.endedAt) return []
  if (state.plan.planningMode !== 'phase') return []
  return (state.plan.phases ?? []).flatMap(phase => {
    const workflow = state.phaseWorkflows?.[phase.id]
    if (!workflow || ['discussing', 'planning'].includes(workflow.state) ||
        state.legacyPhaseAdoption && !workflow.adoptedLegacy || phasePlanningBlockers(state, phase.id).length)
      return []
    const targets = phaseTargets(state, phase.id)
    return targets.length ? [{ phase: phase.id, tasks: targets.map(task => task.id) }] : []
  })
}

function announceNewlyEligiblePhases(name, previouslyEligible, state, cause) {
  const previous = new Set(previouslyEligible.map(item => item.phase))
  for (const item of eligibleDiscussionPhases(state)) {
    if (previous.has(item.phase)) continue
    emit(name, 'phase_eligible', null, { ...item, cause })
    log('[prumo] ' + tr('phase {0} is eligible for discussion; tasks: {1}', item.phase, item.tasks.join(', ')))
  }
}



function annotatePlanQuestions(task, questions, startedAt) {
  return questions.map((question, index) => ({ ...question,
    questionRef: `${task.id}:plan:${digestValue([task.id, startedAt, index + 1, question.question]).slice(0, 12)}` }))
}





function validateQuestionDeadlines(state, taskId, openQuestions) {
  for (const [index, question] of openQuestions.entries()) {
    if (question.decideBy && typeof question.decideBy === 'object') {
      if (question.decideBy.beforeTask && (!Object.hasOwn(state.tasks, question.decideBy.beforeTask) || !state.tasks[question.decideBy.beforeTask]))
        throw new Error(tr('task {0} plan open question {1} references unknown task {2}', taskId, index + 1, question.decideBy.beforeTask))
      if (question.decideBy.beforePhase && !(state.plan.phases ?? []).some(phase => phase.id === question.decideBy.beforePhase))
        throw new Error(tr('task {0} plan open question {1} references unknown phase {2}', taskId, index + 1, question.decideBy.beforePhase))
    }
    const decideBy = question.blocking ? 'user-now' : (question.decideBy ?? 'executor')
    if (!question.answer && targetHasStarted(state, decideBy)) {
      const deadline = decideBy.beforeTask ? tr('before task {0}', decideBy.beforeTask) : tr('before phase {0}', decideBy.beforePhase)
      throw new Error(tr('task {0} plan open question {1} has an expired deadline ({2}) and must be answered before it can be added: {3}', taskId, index + 1, deadline, question.question.replace(/\s+/g, ' ').slice(0, 120)))
    }
  }
}

// Pergunta para o usuário agora de um plano com a regra de resposta verificada: só a resposta dele a resolve, por
// answer-question ou pela discussão; um planejamento não pode resolvê-la.
function userAnswerOnly(state, item) {
  return item.decideBy === 'user-now' && state.tasks[item.sourceTask].taskPlan.userNowAnswerRule === USER_VERIFIED_ANSWERS
}

// Orientação para perguntas vencidas: as do usuário vão para answer-question; as demais seguem o caminho indicado.
function dueQuestionAdvice(state, due, message) {
  const user = due.filter(item => userAnswerOnly(state, item)), other = due.filter(item => !userAnswerOnly(state, item))
  return [other.length ? tr(message, other.map(item => item.ref).join(', ')) : '',
    user.length ? tr('ask the user and record the answer to {0} with answer-question <ref> --answer "..." --confirmed-by-user', user.map(item => item.ref).join(', ')) : '']
    .filter(Boolean).join('; ')
}

function validateQuestionResolutions(state, decisions, { planning = false } = {}) {
  const records = openQuestionRecords(state)
  const known = new Set(records.map(item => item.ref))
  const requested = decisions.filter(item => item?.resolvesQuestion).map(item => item.resolvesQuestion)
  if (new Set(requested).size !== requested.length)
    die(tr('decisions cannot resolve the same open question more than once'))
  for (const ref of requested) if (!known.has(ref))
    die(tr('decision references unknown open question {0}', ref))
  const resolved = questionResolutionMap(state)
  for (const ref of requested) if (resolved.has(ref))
    die(tr('open question {0} was already resolved', ref))
  // Em planos com a regra de resposta verificada, uma pergunta para o usuário agora só se resolve com a resposta
  // dele: um planejador não pode respondê-la por decisions[].resolvesQuestion de outro plano.
  if (planning) for (const ref of requested) {
    if (userAnswerOnly(state, records.find(record => record.ref === ref)))
      die(tr('open question {0} is for the user now; a planning decision cannot resolve it. Ask the user and record the literal answer with answer-question {0} --answer "..." --confirmed-by-user', ref))
  }
  return requested
}

function recordQuestionResolutions(state, refs, decisions, { task, phase } = {}) {
  if (!refs.length) return
  state.questionResolutions ??= []
  for (const ref of refs) {
    const decision = decisions.find(item => item.resolvesQuestion === ref)
    state.questionResolutions.push({ questionRef: ref, ...(task ? { byTask: task } : {}),
      ...(phase ? { byPhase: phase } : {}), question: decision.question, answer: decision.answer,
      at: new Date().toISOString() })
  }
}











function scheduledQuestionsForTarget(state, taskId = null, phaseId = null) {
  const resolved = questionResolutionMap(state)
  return openQuestionRecords(state).filter(item => {
    if (item.question.answer || resolved.has(item.ref)) return false
    if (item.decideBy === 'executor') return false
    if (item.decideBy === 'user-now') return item.sourceTask === taskId
    if (item.decideBy?.beforeTask) return item.decideBy.beforeTask === taskId
    if (item.decideBy?.beforePhase) return item.decideBy.beforePhase === phaseId
    return false
  })
}

function printQuestionsForTarget(state, taskId, phaseId) {
  const questions = scheduledQuestionsForTarget(state, taskId, phaseId)
  const user = questions.filter(item => userAnswerOnly(state, item)), other = questions.filter(item => !userAnswerOnly(state, item))
  if (other.length) {
    log('[prumo] ' + tr('resolve open questions before proceeding; reference each question ID in decisions[].resolvesQuestion:'))
    for (const item of other) log(`[prumo] ${item.ref} (from ${item.sourceTask}): ${item.question.question}`)
  }
  if (user.length) {
    log('[prumo] ' + tr('questions for the user now; a plan cannot resolve them. Ask the user and record the literal answer with answer-question <ref> --answer "..." --confirmed-by-user, or resolve them in the discussion with the user:'))
    for (const item of user) log(`[prumo] ${item.ref} (from ${item.sourceTask}): ${item.question.question}`)
  }
}

/* Depois que um plano é registrado, informe ao orquestrador quais perguntas abertas vão ao usuário agora e quais
   aguardam uma tarefa ou fase posterior, para que uma decisão futura não seja trazida junto com a
   autorização de execução. Perguntas que o executor aplica a partir da resposta proposta não são listadas. */
function printPlannedQuestionSummary(tasks, state) {
  const now = [], later = [], answered = [], unanswered = [], proposals = []
  for (const task of tasks) {
    for (const question of task.taskPlan.openQuestions) {
      const decideBy = question.blocking ? 'user-now' : (question.decideBy ?? 'executor')
      const item = { ref: question.questionRef, task: task.id, question }
      if (question.proposedAnswer) proposals.push(item)
      if (question.answer) log('[prumo] ' + tr('Answer origin for {0}: {1}; only an exact recorded user discussion is identified as user input',
        item.ref, tr(questionAnswerOrigin(question, task, state.phaseWorkflows?.[task.phase], state.questionResolutions))))
      if (decideBy === 'user-now') (question.answer && !awaitsUserAnswer(state, task, question) ? answered : now).push(item)
      else if (decideBy && typeof decideBy === 'object') (question.answer ? answered : later).push({ ...item, decideBy })
      else if (question.decideBy === 'executor' && !question.answer && !question.proposedAnswer) unanswered.push(item)
    }
  }
  for (const item of proposals) log('[prumo] ' + tr('Planner proposal for {0}: {1}; this is not a user answer and does not resolve the question',
    item.ref, item.question.proposedAnswer))
  if (answered.length) {
    log('[prumo] ' + tr('answered questions recorded in the plan:'))
    for (const item of answered) log('[prumo]   ' + tr('{0} ({1}): {2} — recorded answer: {3}',
      item.ref, item.task, item.question.question, item.question.answer))
  }
  if (now.length) {
    log('[prumo] ' + tr('open questions for the user now:'))
    for (const item of now) log(`[prumo]   ${item.ref} (${item.task}): ${item.question.question}`)
    // Num plano com a regra de resposta verificada, só a resposta do usuário as resolve: diga como registrá-la.
    const user = now.filter(item => userAnswerOnly(state, { decideBy: 'user-now', sourceTask: item.task }))
    if (user.length) log('[prumo] ' + tr('ask the user and record the answer to {0} with answer-question <ref> --answer "..." --confirmed-by-user',
      user.map(item => item.ref).join(', ')))
  }
  if (later.length) {
    log('[prumo] ' + tr('open questions with a later deadline; do not ask them now, they reappear at their target:'))
    for (const item of later) {
      const deadline = item.decideBy.beforeTask ? tr('before task {0}', item.decideBy.beforeTask) :
        tr('before phase {0}', item.decideBy.beforePhase)
      log(`[prumo]   ${item.ref} (${item.task}, ${deadline}): ${item.question.question}`)
    }
  }
  for (const item of unanswered)
    log('[prumo] ' + tr('WARNING: open question {0} ({1}) is decided by the executor but has no proposed answer',
      item.ref, item.task))
}

function printMissingExecutionSteps(task) {
  if (!task.taskPlan?.steps?.length || task.taskPlan.steps.length === 1) return
  const missing = missingExecutionSteps(task)
  if (missing === null) {
    log('[prumo] ' + tr('Legacy progress records only the last position; missing steps cannot be reconstructed from this attempt. Existing progress and approvals are preserved'))
    return
  }
  if (missing.length) log('[prumo] ' + tr('Executor steps without a record: {0}; record only steps actually performed with progress {1} --step <N> --agent {2}, including during review; progress is not completion evidence',
    missing.join(', '), task.id, task.agent))
}

function assertNoOverdueQuestions(state, task) {
  const questions = overdueQuestions(state, task.id, task.phase)
  const others = questions.filter(item => item.decideBy !== 'user-now')
  if (others.length)
    die(tr('{0} has unresolved questions due before it starts: {1}; resolve them in discussion or planning decisions',
      task.id, others.map(item => item.ref).join(', ')) + userNowAnswerHint(questions))
  if (questions.length)
    die(tr('{0} has unresolved questions due before it starts: {1}', task.id, questions.map(item => item.ref).join(', ')) +
      userNowAnswerHint(questions))
}

// Uma pergunta para o usuário agora só se resolve com a resposta dele; a recusa aponta o comando que a registra.
function userNowAnswerHint(questions) {
  const refs = questions.filter(item => item.decideBy === 'user-now').map(item => item.ref)
  return refs.length ? '; ' + tr('for questions for the user now ({0}), ask the user and record the literal answer with answer-question <ref> --answer "..." --confirmed-by-user',
    refs.join(', ')) : ''
}

function assertPhaseQuestionResolutions(state, phaseId, decisions) {
  const resolved = new Set(decisions.map(decision => decision.resolvesQuestion))
  const questions = overdueQuestions(state, null, phaseId).filter(item =>
    item.decideBy?.beforePhase === phaseId && !resolved.has(item.ref))
  if (questions.length) die(tr('Phase {0} has unresolved questions due before this phase: {1}; answer them in decisions[].resolvesQuestion before closing the round; nothing was recorded',
    phaseId, questions.map(item => item.ref).join(', ')))
}

function printValidationProjectWarning(mismatch) {
  log('[prumo] ' + tr('WARNING: validation cwd {0} and approved scope project {1} belong to different Git repositories. Empty scope paths do not verify changes in {2}; inspect that repository independently or approve task.project before execution',
    mismatch.validationCwd, mismatch.project, mismatch.validationProject))
}

function validationProjectEvidence(task, mismatches, paths, evidence) {
  if (!mismatches.length || paths.length) return undefined
  // Sem arquivos medidos no projeto aprovado, só a inspeção independente cobre o outro repositório.
  if (!evidence?.evidence?.trim() || !task.reviewer || evidence.agent !== task.reviewer || task.reviewer === task.agent)
    throw new Error(tr('Task {0} has empty scope paths and validation in another Git repository; validate again with independent reviewer --scope-evidence identifying inspected paths and attribution; nothing was approved', task.id))
  return evidence
}

function printSharedValidationWarnings(state, derived) {
  if (occupancy(state).maxExec < 2) return
  const tasks = Object.values(derived).filter(task => ['ready', 'running', 'reviewing'].includes(task.effective))
  // Um cwd relativo pertence ao projeto da tarefa; o mesmo nome em projetos distintos não é a mesma pasta.
  const roots = task => { const base = task.project ?? state.plan.cwd
    return [...new Set((Array.isArray(task.validation) ? task.validation : [])
      .map(step => step?.cwd ?? base).filter(cwd => typeof cwd === 'string' && cwd.trim())
      .map(cwd => resolve(...[base].filter(Boolean), cwd)))] }
  for (let i = 0; i < tasks.length; i++) for (let j = i + 1; j < tasks.length; j++) {
    const a = tasks[i], b = tasks[j]
    for (const directory of roots(a)) {
      if (!roots(b).some(other => sameProject({ project: directory }, { project: other }))) continue
      // Caminhos de escrita disjuntos não isolam os arquivos usados pela compilação e pelos testes.
      log('[prumo] ' + tr('Tasks {0} and {1} share validation project {2}; parallel edits may affect build or tests. Coordinate validation or use isolated checkouts; this warning does not block execution', a.id, b.id, directory))
    }
  }
}

function assertPhaseTargetsPaused(targets) {
  const active = targets.find(task => ['running', 'reviewing'].includes(task.state))
  if (active) die(tr('{0} is {1} and needs updated planning; use pause-replanning {0} --reason <reason>, then the task discussion and planning flow. The current attempt and plan were preserved', active.id, active.state))
}

function printPlanningRecoveryWarnings(state) {
  for (const task of Object.values(state.tasks))
    if (['running', 'reviewing'].includes(task.state) && usesCurrentPlanning(state, task) && !hasCurrentTaskScope(state, task))
      log('[prumo] ' + tr('WARNING: {0} planning does not match its current execution; use pause-replanning {0} --reason <reason>, discuss and plan the task, then unblock explicitly. No attempt or historical plan was changed', task.id))
}

function printQuestionStatus(state) {
  const resolved = questionResolutionMap(state)
  for (const item of openQuestionRecords(state)) {
    if (item.question.answer || resolved.has(item.ref) || item.decideBy === 'executor') continue
    const deadline = item.decideBy === 'user-now' ? tr('now') : item.decideBy.beforeTask ?
      tr('before task {0}', item.decideBy.beforeTask) : tr('before phase {0}', item.decideBy.beforePhase)
    const label = questionIsOverdue(state, item) ? tr('overdue') : tr('scheduled')
    log('[prumo] ' + tr('open question {0} ({1}, {2}): {3}', item.ref, label, deadline, item.question.question))
  }
}

/** Runs a pure audit reducer; its refusals are translated here so the module stays free of output. */
function auditAction(action) {
  try { return action() } catch (error) { die(refusalText(error, tr)) }
}

function scopeAttributionHint(id, paths) {
  return tr('Paths overlapping recorded concurrent work: {0}. Ask the independent reviewer to inspect and attribute the changes with validate {1} --ok --evidence <evidence> --scope-evidence <paths and attribution>.', paths.join(', '), id)
}

/** Tells the orchestrator what to do with the report: warn that tasks are still open, or ask the user about the doubts. */
function printReportFollowUp(state, attempt) {
  const open = openTasks(state), doubts = openDoubts(attempt)
  if ((attempt.partial ?? attempt.contract?.partial) && open.length)
    log('[prumo] ' + tr('Only the tasks in prumo were checked. Still open: {0}. If any of them changes what the user receives, tell the user that the functional tasks are not finished and recommend waiting for the final check.', open.join(', ')))
  if (doubts.length) log('[prumo] ' + tr('Corrections are locked. Ask the user about all these doubts in a single message, investigate them together and settle only these findings: {0}', doubts.join(', ')))
}

function readQaArtifact(file, guidance) {
  if (!file?.trim()) die(tr(guidance))
  try { return JSON.parse(readFileSync(resolve(file), 'utf8').replace(/^\uFEFF/, '')) }
  catch (error) { die(error.message) }
}

/* Nothing is overwritten: continuing with an older file would open a review with a scope the user did not approve. */
function refuseOutput(error, path) {
  die(error.code === 'EEXIST' ? tr('{0} already exists and was kept as it was; nothing was saved. Repeat with another name in --out', resolve(path)) : error.message)
}
function outputQaArtifact(artifact, path) {
  const body = JSON.stringify(artifact, null, 2)
  if (!path) return console.log(body)
  try { writeFileSync(resolve(path), body + '\n', { flag: 'wx' }) }
  catch (error) { refuseOutput(error, path) }
  log('[prumo] ' + resolve(path))
}

function printSecurityAuditNotice(state) {
  for (const [message, ...params] of auditNotices(state)) log('[prumo] ' + tr(message, ...params))
}

function printSecurityAuditGate(state) {
  const gate = auditGateNotice(state)
  if (gate) log('[prumo] ' + tr(gate[0], ...gate.slice(1)))
}

function runActivity(kind, name, id, role, agent) {
  const state = loadState(name), attempt = auditAction(() => auditActivityTarget(state, id, role, agent))
  if (kind === 'start') {
    if (attempt.activityIntervals?.some(interval => !interval.endedAt)) die(tr('{0} already has active work', id))
    attempt.activityTiming = 'explicit'
    ;(attempt.activityIntervals ??= []).push({ role, agent, startedAt: new Date().toISOString() })
    saveState(name, state)
    emit(name, 'activity_start', id, { scope: 'run', role, agent })
    return log('[prumo] ' + tr('{0} {1} activity started by {2}', id, role, agent))
  }
  const open = attempt.activityIntervals?.findLast(interval => !interval.endedAt)
  if (!open) die(tr('{0} has no active {1} work by {2}', id, role, agent))
  open.endedAt = new Date().toISOString(); open.endedBy = cmd
  saveState(name, state)
  emit(name, 'activity_stop', id, { scope: 'run', role, agent })
  log('[prumo] ' + tr('{0} {1} activity stopped by {2}', id, role, agent))
}



// Uma execução só restringe o despacho depois que o escopo do usuário foi registrado pelo menos uma vez.
// Execuções criadas antes de existir autorização, ou nunca autorizadas, mantêm o comportamento anterior.


/** Retorna true quando start prossegue sob o comportamento anterior, sem escopo. */
function assertTaskExecutionAuthorized(state, task) {
  if (taskAuthorization(task)) return false
  if (task.authorizationHistory?.length || runHasAuthorizationScope(state))
    die(tr('{0} has no execution authorization; ask the user to accept a scope with authorize --confirmed-by-user', task.id))
  return true
}

function assertReauthorizedAfterContractChange(task) {
  if (needsReauthorization(task))
    die(tr('{0} has no execution authorization; ask the user to accept a scope with authorize --confirmed-by-user', task.id))
}

function manualDispatchConfirmation(task, message) {
  const authorization = taskAuthorization(task)
  if (authorization?.mode !== 'manual') return null
  if (args['confirmed-by-user'] !== true) die(tr(message, task.id))
  const channel = args.channel ?? 'cli'
  if (typeof channel !== 'string' || !channel.trim()) die(tr('confirmation channel must be nonempty'))
  return { authorizationId: authorization.authorizationId, confirmedByUser: true,
    at: new Date().toISOString(), channel: channel.trim() }
}

function manualConfirmationIdentity(entry) {
  const { action, ...payload } = entry
  return JSON.stringify([action, Object.entries(payload).sort(([left], [right]) => left.localeCompare(right))])
}

function compareManualConfirmationTime(left, right) {
  const leftAt = Date.parse(left.at), rightAt = Date.parse(right.at)
  const a = Number.isFinite(leftAt) ? leftAt : Number.POSITIVE_INFINITY
  const b = Number.isFinite(rightAt) ? rightAt : Number.POSITIVE_INFINITY
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function mergeMissingManualConfirmations(history, missing) {
  const orderedMissing = missing.map((entry, index) => ({ entry, index }))
    .sort((left, right) => compareManualConfirmationTime(left.entry, right.entry) || left.index - right.index)
    .map(item => item.entry)
  const merged = []
  let existingIndex = 0, missingIndex = 0
  while (existingIndex < history.length && missingIndex < orderedMissing.length) {
    if (compareManualConfirmationTime(orderedMissing[missingIndex], history[existingIndex]) < 0)
      merged.push(orderedMissing[missingIndex++])
    else merged.push(history[existingIndex++])
  }
  merged.push(...history.slice(existingIndex), ...orderedMissing.slice(missingIndex))
  return merged
}

function recordManualConfirmation(attempt, action, confirmation) {
  if (!attempt || !confirmation) return
  const fields = {
    dispatch: 'manualDispatchConfirmation',
    review: 'manualReviewConfirmation',
    retry: 'manualRetryConfirmation',
    resume: 'manualResumeConfirmation',
  }
  let history = Array.isArray(attempt.manualConfirmations) ? [...attempt.manualConfirmations] : []
  const seen = new Set(history.map(manualConfirmationIdentity))
  const missing = []
  for (const [legacyAction, field] of Object.entries(fields)) {
    const legacy = attempt[field]
    if (!legacy) continue
    const entry = { action: legacyAction, ...legacy }
    const identity = manualConfirmationIdentity(entry)
    if (seen.has(identity)) continue
    seen.add(identity)
    missing.push(entry)
  }
  history = mergeMissingManualConfirmations(history, missing)
  history.push({ action, ...confirmation })
  attempt.manualConfirmations = history
  attempt[fields[action]] = confirmation
}

function authorizeScope(state, scope) {
  if (scope === 'run') return Object.keys(state.tasks)
  if (typeof scope !== 'string' || !scope.includes(':')) die('authorize needs --scope run|phase:<phase>|tasks:<task,...>')
  const [kind, value, ...extra] = scope.split(':')
  if (extra.length || !value) die('authorize scope must be run, phase:<phase> or tasks:<task,...>')
  if (kind === 'phase') {
    if (!(state.plan.phases ?? []).some(phase => phase.id === value)) die(`unknown phase "${value}"`)
    return Object.values(state.tasks).filter(task => task.phase === value).map(task => task.id)
  }
  if (kind === 'tasks') {
    const ids = value.split(',').filter(Boolean)
    if (!ids.length || new Set(ids).size !== ids.length) die('tasks scope needs distinct task IDs')
    for (const id of ids) getTask(state, id)
    return ids
  }
  die('authorize scope must be run, phase:<phase> or tasks:<task,...>')
}

function executionSlots(state) {
  if (state.runPause && !state.runPause.endedAt) return 0
  const occ = occupancy(state)
  return Math.max(0, Math.min(occ.maxExec - occ.executors.length, occ.cap - occ.busy.length))
}

function actionForTask(state, task, slots) {
  if (state.runPause && !state.runPause.endedAt) return ''
  if (task.effective === 'ready_for_review') {
    if (task.state === 'pending') {
      const authorization = taskAuthorization(task)
      if (!authorization && runHasAuthorizationScope(state)) return `${tr('ask user to authorize')}: authorize --scope tasks:${task.id} --confirmed-by-user`
      if (authorization?.mode === 'manual') return tr('ask user before dispatching {0}', task.id)
      const due = overdueQuestions(state, task.id, task.phase)
      if (due.length) return dueQuestionAdvice(state, due, 'Resolve due questions before review: {0}')
    }
    const occupied = occupancy(state)
    if (occupied.busy.filter(other => other.id !== task.id).length >= occupied.cap)
      return tr('Wait for an agent slot before reviewing {0}', task.id)
    return `review ${task.id} --agent <reviewer>`
  }
  if (!['ready_for_discussion', 'ready_to_plan', 'ready'].includes(task.effective)) return ''
  if (task.effective === 'ready_for_discussion')
    return state.plan.planningMode === 'phase' && !task.individualPlanning ? tr('ask user to begin discussion for {0}', task.phase) :
      `begin-discussion ${task.id}; ${tr('ask user')}`
  const due = overdueQuestions(state, task.id, task.phase)
  if (task.effective === 'ready_to_plan') {
    const command = state.plan.planningMode === 'phase' && !task.individualPlanning ? `plan-phase ${task.phase} --agent <planner>` : `plan-task ${task.id} --agent <planner>`
    return `${command}${due.length ? `; ${dueQuestionAdvice(state, due, 'resolve due questions {0} in the plan decisions')}` : ''}`
  }
  if (due.length) {
    // Só perguntas para o usuário agora: answer-question basta, e reabrir a discussão descartaria o plano válido.
    if (due.every(item => userAnswerOnly(state, item))) return dueQuestionAdvice(state, due, '')
    const command = state.plan.planningMode === 'phase' && !task.individualPlanning ? `begin-phase-discussion ${task.phase}` : `begin-discussion ${task.id}`
    return `${command}; ${dueQuestionAdvice(state, due, 'resolve due questions {0} before dispatch')}`
  }
  const authorization = taskAuthorization(task)
  if (!authorization) return `${tr('ask user to authorize')}: authorize --scope tasks:${task.id} --confirmed-by-user`
  if (authorization.mode === 'manual') return tr('ask user before dispatching {0}', task.id)
  if (slots > 0) return `start ${task.id} --agent <executor>`
  return tr('wait for an execution slot, then start {0}', task.id)
}

function printDispatchSuggestions(state, tasks = null) {
  printPlanningRecoveryWarnings(state)
  if (state.runPause && !state.runPause.endedAt) return
  const d = derive(state)
  const candidates = tasks ?? Object.values(d).filter(task => ['ready_for_discussion', 'ready_to_plan', 'ready', 'ready_for_review'].includes(task.effective))
  let slots = executionSlots(state)
  for (const task of candidates) {
    const current = d[task.id] ?? task
    const action = actionForTask(state, current, slots)
    if (action) log('[prumo] ' + tr('suggested action for {0}: {1}', current.id, action))
    if (current.effective === 'ready' && taskAuthorization(current)?.mode === 'auto' && slots > 0 &&
        !overdueQuestions(state, current.id, current.phase).length) slots -= 1
    if (['ready_for_discussion', 'ready_to_plan', 'ready', 'ready_for_review'].includes(current.effective))
      log('[prumo] ' + tr('When concrete context makes a stage unnecessary, explain what remains unverified and ask before skip-stages {0} --stages <selected-stages> --reason <reason> --confirmed-by-user; never infer consent from a failure or a request to continue', current.id))
  }
}

// Resolver a decisão externa e retomar uma tentativa são ações distintas; a mensagem mantém os gates visíveis.
function blockedTaskNotice(state, task) {
  if (task.state !== 'blocked') return ''
  if (!task.stateBeforeBlock && task.attempts.length)
    return tr('block return state unknown; inspect recorded history before resuming')
  const current = hasCurrentTaskScope(state, task)
  if (isExternalBlock(task)) return tr('external block; return state {0}; next: unblock {1}{2}{3}',
    task.stateBeforeBlock ?? 'pending', task.id, task.blockQuestion ? ' --answer <answer>' : '',
    task.planningRequired && !current ? tr('; current planning is also required before resuming the attempt') : '')
  return current
    ? needsReauthorization(task)
      ? tr('replanning pause; current plan recorded; return state {0}; next: authorize --scope tasks:{1} --confirmed-by-user, then unblock {1}', task.stateBeforeBlock, task.id)
      : tr('replanning pause; current plan recorded; return state {0}; next: unblock {1}', task.stateBeforeBlock, task.id)
    : tr('replanning pause; return state {0}; next: begin-discussion {1}, plan-task {1}, finish-planning {1}, then unblock {1}', task.stateBeforeBlock, task.id)
}

/** Registra que uma revisão ou conclusão abriu capacidade de execução para trabalho pronto autorizado. */
function announceFreedSlot(name, state, freedBy, cause, slotsBefore) {
  const slots = executionSlots(state)
  if (slots <= slotsBefore) return
  const next = []
  for (const task of Object.values(derive(state))) {
    if (next.length >= slots) break
    if (task.effective === 'ready' && taskAuthorization(task)?.mode === 'auto' &&
        !overdueQuestions(state, task.id, task.phase).length) next.push(task.id)
  }
  // Sem trabalho pronto autorizado, não há nada a sinalizar; as sugestões de despacho ainda explicam o motivo.
  if (!next.length) return
  emit(name, 'slot_freed', null, { freedBy, cause, slots, next })
  log('[prumo] ' + tr('execution slot freed by {0} ({1}); authorized next: {2}', freedBy, tr(cause),
    next.map(id => `start ${id} --agent <executor>`).join(', ')))
}

function suggestedActionsByTask(state) {
  const actions = new Map()
  let slots = executionSlots(state)
  for (const task of Object.values(derive(state))) {
    const action = actionForTask(state, task, slots)
    if (action) actions.set(task.id, action)
    if (task.effective === 'ready' && taskAuthorization(task)?.mode === 'auto' && slots > 0 &&
        !overdueQuestions(state, task.id, task.phase).length) slots -= 1
  }
  return actions
}

function assertPhasePlanningOrder(state, phaseId) {
  const blockers = phasePlanningBlockers(state, phaseId)
  if (blockers.length) die(`${phaseId} waits for external dependencies: ${blockers.join(', ')}. Keep the approved phases; complete their dependency tasks first.`)
}

function phaseRoundStatus(state, round, targets, current) {
  if (current) return tr('current')
  const snapshot = round?.contextSnapshot
  if (round?.endedAt && ['discussed', 'planned'].includes(round.result) && snapshot?.plan &&
      JSON.stringify(snapshot.plan) === JSON.stringify(contextPlanSnapshot(state)) && Array.isArray(snapshot.tasks)) {
    const saved = new Map(snapshot.tasks.map(task => [task.task, task.contextDigest]))
    const affected = targets.filter(task => saved.has(task.id) && saved.get(task.id) !== phasePlanningContext(state, task))
    if (affected.length) return tr('completed for earlier contracts; affected tasks: {0}; check each task readiness', affected.map(task => displayIdentifier(task.id)).join(', '))
  }
  return tr('stale')
}

function phaseContext(state, phaseId, targets = phaseTargets(state, phaseId)) {
  return JSON.stringify([state.plan.name, state.plan.description, state.plan.planningRevision ?? 0, phaseId,
    targets.map(task => [task.id, phasePlanningContext(state, task)]).sort()])
}

function digestValue(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function contextPlanSnapshot(state) {
  return { name: state.plan.name, description: state.plan.description ?? '',
    planningRevision: state.plan.planningRevision ?? 0 }
}

function contextTaskIds(state, targets) {
  const ids = new Set()
  const visit = id => {
    if (ids.has(id)) return
    ids.add(id)
    for (const dependency of state.tasks[id]?.deps ?? []) visit(dependency)
  }
  for (const task of targets) visit(task.id)
  return [...ids].sort()
}

function taskContextDigests(state, targets, { phasePlanning = false } = {}) {
  return contextTaskIds(state, targets).map(id => {
    const task = state.tasks[id]
    if (!task) return { task: id, contextDigest: digestValue(null), inputDigest: digestValue(null), outputDigest: digestValue(null) }
    const taskDigest = phasePlanning ? phasePlanningContext(state, task) : planningContext(state, task)
    const dependencyIds = [...task.deps].sort()
    const input = dependencyIds.map(dependency => {
      const value = state.tasks[dependency]
      return phasePlanning
        ? [dependency, value ? phasePlanningContext(state, value) : null]
        : [dependency, value ? [phasePlanningContext(state, value), value.state, attemptsForContext(value.attempts), value.validations, value.skipReason] : null]
    })
    const output = [task.id, task.phase ?? null, task.title, task.deps, task.validation ?? '',
      task.validationMode, task.inspectionReason, task.requireReview, task.maxAttempts, task.tags ?? [],
      task.touches ?? [], task.unavailable]
    return { task: id, contextDigest: taskDigest, inputDigest: digestValue(input), outputDigest: digestValue(output) }
  })
}

function phaseContextSnapshot(state, targets) {
  return { plan: contextPlanSnapshot(state), tasks: taskContextDigests(state, targets, { phasePlanning: true }) }
}

function taskContextSnapshot(state, task) {
  return { plan: contextPlanSnapshot(state), tasks: taskContextDigests(state, [task]) }
}

function phaseContractDigests(state, targets) {
  return targets.map(task => ({ task: task.id, digest: phasePlanningContext(state, task) }))
    .sort((left, right) => left.task.localeCompare(right.task))
}

// Reutilizar o conteúdo exige contrato, dependências e decisões iguais; somente o vínculo da rodada muda.
function rebindUnchangedPhasePlan(phase, round, task, plan, binding) {
  const previous = phase.planningAttempts.find(item => item.n === plan.phaseBinding?.plannerRound &&
    item.discussionRoundId === plan.phaseBinding?.discussionRoundId && plan.phaseBinding.phaseId === binding.phaseId)
  const oldSnapshot = previous?.contextSnapshot
  const currentSnapshot = round.contextSnapshot
  const oldTask = oldSnapshot?.tasks.find(item => item.task === task.id)
  const currentTask = currentSnapshot.tasks.find(item => item.task === task.id)
  const discovery = id => phase.discussionAttempts.find(item => item.roundId === id)?.discovery
  const material = value => value && JSON.stringify({ research: value.research, coverage: value.coverage,
    questions: value.questions.map(({ question, answer }) => ({ question, answer })),
    decisions: value.decisions, deferred: value.deferred, executionBoundary: value.executionBoundary, closure: value.closure })
  const oldDiscovery = material(discovery(previous?.discussionRoundId))
  if (!previous || !oldTask ||
      JSON.stringify(oldSnapshot.plan) !== JSON.stringify(currentSnapshot.plan) ||
      JSON.stringify(oldTask) !== JSON.stringify(currentTask) || !oldDiscovery ||
      oldDiscovery !== material(discovery(round.discussionRoundId)))
    throw new Error(tr('Cannot reuse plan for {0}: its contract, dependencies or phase discussion changed; provide a current artifact', task.id))
  return { ...plan, phaseBinding: binding }
}

function printPlanSyncHistory(name, state) {
  const source = state.plan.source
  if (source) {
    log('[prumo] ' + tr('Latest plan source: {0}', source))
    if (!inside(join(GRAPH_DIR, 'plans'), resolve(source)))
      log('[prumo] ' + tr('WARNING: plan source is outside .specs/graph/plans/: {0}', source))
  }
  let events
  try { events = readFileSync(eventsPath(name), 'utf8') }
  catch { return }
  for (const line of events.split(/\r?\n/).filter(line => line.trim())) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type !== 'plan_sync' || !event.at) continue
    const moves = new Map()
    for (const change of event.changes ?? []) {
      if (change.applied === false) continue
      const movement = change.fields?.find(field => field.field === 'phase')
      if (!movement || !movement.before || !movement.after || movement.before === movement.after) continue
      const rounds = state.phaseWorkflows?.[movement.before]?.discussionAttempts ?? []
      for (const [index, round] of rounds.entries()) {
        if (round.result !== 'discussed' || !round.endedAt || round.endedAt > event.at || !round.targets?.includes(change.task)) continue
        const key = JSON.stringify([movement.before, movement.after, index])
        if (!moves.has(key)) moves.set(key, { from: movement.before, to: movement.after, round: round.n ?? index + 1, tasks: [] })
        moves.get(key).tasks.push(change.task)
      }
    }
    for (const move of moves.values()) log('[prumo] ' + tr(
      '{0} moved from {1} to {2} at {3}; phase {1} round {4} refers to them',
      move.tasks.join(', '), move.from, move.to, event.at, move.round))
  }
}

function latestPlanSyncAuditAt(name) {
  try {
    const lines = readFileSync(eventsPath(name), 'utf8').trim().split(/\r?\n/)
    for (let index = lines.length - 1; index >= 0; index--) {
      const event = JSON.parse(lines[index])
      if (event.type === 'plan_sync_audit' && typeof event.at === 'string') return event.at
    }
  } catch { /* uma execução antiga ou incompleta ainda pode não ter log de eventos */ }
  return null
}

/** Campos do contrato que sync-plan alterou por tarefa desde a abertura de uma rodada, lidos do log de eventos. */
function syncChangedFieldsSince(name, since) {
  const fields = new Map()
  if (typeof since !== 'string') return fields
  try {
    for (const line of readFileSync(eventsPath(name), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      if (event.type !== 'plan_sync' || typeof event.at !== 'string' || event.at < since) continue
      for (const change of event.changes ?? []) {
        if (change?.applied === false || typeof change?.task !== 'string') continue
        const names = fields.get(change.task) ?? new Set()
        for (const item of change.fields ?? []) if (typeof item?.field === 'string') names.add(item.field)
        if (names.size) fields.set(change.task, names)
      }
    }
  } catch { /* uma execução antiga ou incompleta ainda pode não ter log de eventos */ }
  return fields
}

function staleReason(name, round, currentSnapshot, currentContext) {
  const saved = round?.contextSnapshot
  const changes = []
  if (saved?.plan && currentSnapshot?.plan) {
    for (const field of ['name', 'description', 'planningRevision']) {
      if (JSON.stringify(saved.plan[field]) !== JSON.stringify(currentSnapshot.plan[field]))
        changes.push(tr('plan {0} changed', field))
    }
    const previous = new Map((saved.tasks ?? []).map(task => [task.task, task]))
    const current = new Map(currentSnapshot.tasks.map(task => [task.task, task]))
    const synced = syncChangedFieldsSince(name, round?.startedAt ?? round?.at)
    for (const id of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
      const before = previous.get(id), after = current.get(id)
      if (!before || !after) {
        changes.push(tr('task {0} entered or left the current context', displayIdentifier(id)))
        continue
      }
      let changedDigest = false
      for (const field of ['contextDigest', 'inputDigest', 'outputDigest']) {
        if (before[field] !== after[field]) {
          changedDigest = true
          changes.push(tr('task {0} {1} digest changed ({2} → {3})', displayIdentifier(id), field,
            String(before[field] ?? 'missing').slice(0, 12), String(after[field]).slice(0, 12)))
        }
      }
      const fields = synced.get(displayIdentifier(id))
      if (changedDigest && fields?.size)
        changes.push(tr('task {0} contract fields changed by sync-plan: {1}', displayIdentifier(id), [...fields].join(', ')))
    }
  }
  if (!changes.length && round?.context !== currentContext)
    changes.push(tr('saved context digest {0} differs from current digest {1}',
      String(round?.context ?? 'missing').slice(0, 12), String(currentContext).slice(0, 12)))
  if (!changes.length && round?.context === currentContext)
    changes.push(tr('discussion decision or attempt binding changed'))
  const auditAt = latestPlanSyncAuditAt(name)
  if (auditAt) changes.push(tr('last plan_sync_audit: {0}', auditAt))
  return changes.join('; ')
}

function logSupersededRounds(owner, superseded) {
  for (const item of superseded)
    log('[prumo] ' + tr(item.workflow === 'planning' ? 'previous planning round {0} of {1} closed as superseded: {2}' :
      'previous discussion round {0} of {1} closed as superseded: {2}', item.roundId ?? item.round ?? '?', owner, item.cause))
}

function currentPhasePlanningSkip(state, phase) {
  const decision = phase?.planningSkips?.at(-1)
  if (decision?.decision !== 'skipped' || decision.confirmedByUser !== true) return null
  const targets = decision.targets?.map(id => state.tasks[id]).filter(Boolean)
  return targets?.length === decision.targets.length &&
    decision.context === phaseContext(state, phase.id, targets) ? decision : null
}

function invalidatedSyncWorkflows(name, before, after) {
  const result = []
  const record = (scope, workflow, id, round, contextSnapshot, currentSnapshot, currentContext, task) => {
    const cause = staleReason(name, { ...round, context: round?.context ?? round?.scope, contextSnapshot }, currentSnapshot, currentContext)
    result.push({ scope, workflow, id, ...(task ? { task } : {}),
      ...(round?.roundId ? { roundId: round.roundId } : {}),
      ...(round?.decisionId ? { decisionId: round.decisionId } : {}), cause })
  }

  for (const [phaseId, oldPhase] of Object.entries(before.phaseWorkflows ?? {})) {
    const phase = after.phaseWorkflows?.[phaseId]
    if (!phase) continue
    const discussion = oldPhase.discussionAttempts?.at(-1)
    const currentDiscussionTargets = phaseDiscussionTargets(after, phaseId, discussion)
    const currentDiscussionTargetIds = currentDiscussionTargets.map(task => task.id).sort()
    const openedDiscussionTargetIds = [...(discussion?.targets ?? [])].sort()
    if (discussion && !discussion.endedAt && (discussion.context !== phaseContext(after, phaseId,
        (discussion.targets ?? []).map(id => after.tasks[id]).filter(Boolean)) ||
        JSON.stringify(openedDiscussionTargetIds) !== JSON.stringify(currentDiscussionTargetIds))) {
      record('phase', 'discussion', phaseId, discussion, discussion.contextSnapshot,
        phaseContextSnapshot(after, currentDiscussionTargets),
        phaseContext(after, phaseId, currentDiscussionTargets))
    }
    const planning = oldPhase.planningAttempts?.at(-1)
    if (planning && !planning.endedAt && !currentPhasePlanning(after, phase, planning)) {
      const targets = (planning.contextTargets ?? planning.targets ?? []).map(id => after.tasks[id]).filter(Boolean)
      record('phase', 'planning', phaseId, planning, planning.contextSnapshot,
        phaseContextSnapshot(after, targets), phaseContext(after, phaseId, targets))
    }
    const completedDiscussion = currentPhaseDiscussionDecision(before, oldPhase)
    if (completedDiscussion?.kind === 'discussed' && !currentPhaseDiscussionDecision(after, phase)) {
      const targets = completedDiscussion.targets.map(id => after.tasks[id]).filter(Boolean)
      record('phase', 'discussion', phaseId, oldPhase.discussionAttempts?.find(round => round.roundId === completedDiscussion.id),
        oldPhase.discussionAttempts?.find(round => round.roundId === completedDiscussion.id)?.contextSnapshot,
        phaseContextSnapshot(after, targets), phaseContext(after, phaseId, targets))
    }
    const discussionSkip = currentPhaseDiscussionSkip(before, oldPhase)
    if (discussionSkip && !currentPhaseDiscussionSkip(after, phase)) {
      const targets = discussionSkip.targets.map(id => after.tasks[id]).filter(Boolean)
      record('phase', 'discussion skip', phaseId, discussionSkip, discussionSkip.contextSnapshot,
        phaseContextSnapshot(after, targets), phaseContext(after, phaseId, targets))
    }
    const planningSkip = currentPhasePlanningSkip(before, oldPhase)
    if (planningSkip && !currentPhasePlanningSkip(after, phase)) {
      const targets = planningSkip.targets.map(id => after.tasks[id]).filter(Boolean)
      record('phase', 'planning skip', phaseId, planningSkip, planningSkip.contextSnapshot,
        phaseContextSnapshot(after, targets), phaseContext(after, phaseId, targets))
    }
  }

  for (const [id, oldTask] of Object.entries(before.tasks)) {
    const task = after.tasks[id]
    if (!task) continue
    const discussion = oldTask.discussionAttempts?.at(-1)
    if (discussion && !discussion.endedAt && discussion.context !== planningContext(after, task))
      record('task', 'discussion', id, discussion, discussion.contextSnapshot,
        taskContextSnapshot(after, task), planningContext(after, task), id)
    const completedDiscussion = currentTaskDiscussionDecision(before, oldTask)
    if (completedDiscussion?.kind === 'discussed' && !currentTaskDiscussionDecision(after, task)) {
      const round = oldTask.discussionAttempts?.find(item => item.roundId === completedDiscussion.id)
      record('task', 'discussion', id, round, round?.contextSnapshot,
        taskContextSnapshot(after, task), planningContext(after, task), id)
    }
    const planning = oldTask.planningAttempts?.at(-1)
    if (planning && !planning.endedAt && planning.context !== planningContext(after, task))
      record('task', 'planning', id, planning, planning.contextSnapshot,
        taskContextSnapshot(after, task), planningContext(after, task), id)
    const discussionSkip = currentTaskDiscussionSkip(before, oldTask)
    if (discussionSkip && !currentTaskDiscussionSkip(after, task))
      record('task', 'discussion skip', id, discussionSkip, discussionSkip.contextSnapshot,
        taskContextSnapshot(after, task), planningContext(after, task), id)
    const planningSkip = currentPlanningSkip(before, oldTask)
    if (planningSkip && !currentPlanningSkip(after, task))
      record('task', 'planning skip', id, planningSkip, planningSkip.contextSnapshot,
        taskContextSnapshot(after, task), planningContext(after, task), id)
  }
  return result
}

// Pré-condições compartilhadas pelos comandos e pela orientação do sync-plan, para que a orientação não diverja do motor.
function retryCapReached(task) {
  return task.attempts.length >= (task.maxAttempts ?? MAX_ATTEMPTS_SOFT)
}

function openDependencies(state, task) {
  return task.deps.filter(dep => !['done', 'skipped'].includes(state.tasks[dep]?.state))
}

function needsReauthorization(task) {
  return !taskAuthorization(task) && Boolean(task.authorizationHistory?.length)
}

function unblockPrevious(task) {
  return task.stateBeforeBlock ?? (task.attempts.length === 0 ? 'pending' : null)
}

// Estado que unblock restaura: uma execução sem escopo atual continua pausada para replanejar.
function unblockTarget(state, task, handoff = false) {
  const previous = unblockPrevious(task)
  const needsReplanning = isExternalBlock(task) && task.planningRequired && ['running', 'reviewing'].includes(previous) && !hasCurrentTaskScope(state, task)
  const target = needsReplanning ? 'blocked' : handoff ? 'reviewing' : previous === 'discussing' ? 'pending' : previous
  return { previous, needsReplanning, target }
}

function discussionReadiness(state, task) {
  const stalePlanning = task.state === 'planning' && task.planningAttempts?.at(-1)?.context !== planningContext(state, task)
  const pausedExecution = task.planningRequired && task.state === 'blocked' && ['running', 'reviewing'].includes(task.stateBeforeBlock)
  const open = task.discussionAttempts?.at(-1)
  const openRound = task.state === 'discussing' && open && !open.endedAt
  const staleDiscussion = Boolean(openRound && (open.context !== planningContext(state, task) ||
    open.attempt !== task.attempts.length + (task.planningReturn ? 0 : 1)))
  return { stalePlanning, pausedExecution, staleDiscussion, openCurrentRound: Boolean(openRound && !staleDiscussion),
    accepted: ['pending', 'discussing'].includes(task.state) || stalePlanning || pausedExecution }
}

function runPaused(state) {
  return Boolean(state.runPause && !state.runPause.endedAt)
}

// Simula, com as mesmas pré-condições dos comandos, os passos que levam a tarefa à próxima discussão:
// a própria (begin-discussion) ou a da fase. A autorização revogada por este sync exige nova autorização,
// cujo modo ainda é desconhecido; por isso os despachos levam --confirmed-by-user, que o modo automático ignora.
// As linhas impressas são seguidas em ordem e disputam as mesmas vagas de agentes: a simulação compartilhada
// aplica cada passo já impresso (pausas liberam a vaga; discussões iniciadas a ocupam até terminar).
function simulateTask(sim, task) {
  sim.state = { ...sim.state, tasks: { ...sim.state.tasks, [task.id]: task } }
}

// Sem vaga, o passo seguinte espera; a discussão iniciada mais cedo nas linhas acima é a que a libera.
function slotWaitStep(sim, message) {
  const freed = sim.occupants.shift()
  // A causa vem da mesma mensagem de recusa do motor, traduzida como ela.
  if (!freed) return tr('wait until an agent slot is available ({0})', tr(message))
  freed.release()
  return tr('wait until the discussion of {0} ends and frees an agent slot ({1})', freed.label, tr(message))
}

function nextDiscussionSteps(state, task, revokesAuthorization, sim = { state, occupants: [] }) {
  state = sim.state
  task = state.tasks[task.id] ?? task
  const id = displayIdentifier(task.id), steps = []
  const reauthorize = needsReauthorization(task) || (revokesAuthorization && Boolean(taskAuthorization(task)))
  const confirm = reauthorize || taskAuthorization(task)?.mode === 'manual' ? ' --confirmed-by-user' : ''
  const authorize = tr('the user authorizes {0} again with authorize --scope tasks:{0} --confirmed-by-user', id)
  const individual = item => state.plan.planningMode === 'phase' && item.phase ? true : item.individualPlanning
  let current = task
  const finish = result => { simulateTask(sim, current); return result }
  if (current.state === 'blocked' && isExternalBlock(current)) {
    const { previous, needsReplanning, target } = unblockTarget(state, current)
    if (!['pending', 'discussing', 'planning', 'running', 'reviewing', 'failed'].includes(previous)) return finish({ own: Boolean(current.individualPlanning), steps, accepted: false })
    const dispatch = ['running', 'reviewing'].includes(target)
    if (dispatch || target === 'planning') {
      // Retomar trabalho ativo ocupa o agente original: as mesmas condições de unblock definem a espera. O agente
      // e o escopo de escrita já foram exigidos no início, e as entradas de uma execução com escopo atual só mudam
      // junto com esse escopo, que então volta a exigir planejamento; resta esperar dependências ou uma vaga.
      const problem = availabilityProblem(state, current, target, target === 'planning' ? current.planner : current.agent)
      if (problem?.waiting) steps.push(tr('wait until {0} are done or skipped', problem.waiting.map(displayIdentifier).join(', ')))
      else if (problem?.kind === 'slot') steps.push(slotWaitStep(sim, problem.message))
      if (dispatch && reauthorize) steps.push(authorize)
    }
    // Um bloqueio com pergunta só termina com a resposta do usuário.
    steps.push(current.blockQuestion ? tr('unblock {0} --answer <answer from the user>', id) + (dispatch ? confirm : '') : `unblock ${id}${dispatch ? confirm : ''}`)
    const restored = current.phaseDeferred ? current.phaseDeferred.individualPlanning : current.individualPlanning
    current = needsReplanning
      ? { ...current, blockKind: 'replan', stateBeforeBlock: previous, individualPlanning: individual(current) }
      : { ...current, state: target, blockKind: undefined, stateBeforeBlock: undefined, individualPlanning: restored }
  }
  if (['running', 'reviewing'].includes(current.state)) {
    steps.push(tr('pause-replanning {0} --reason <reason>', id))
    current = { ...current, state: 'blocked', blockKind: 'replan', stateBeforeBlock: current.state, individualPlanning: individual(current) }
  }
  if (!current.individualPlanning) return finish({ own: false, steps, accepted: true })
  if (current.state === 'failed') {
    if (reauthorize && !steps.includes(authorize)) steps.push(authorize)
    // O retry confere a fonte aprovada do plano; uma divergência precisa ser resolvida pela pessoa antes.
    const source = retrySourceProblem(state, current.id)
    if (source) steps.push(tr('resolve before retry: {0}', source))
    steps.push(retryCapReached(current)
      ? tr('{0} only if the user decides on another attempt beyond the cap of {1}', `retry ${id} --force${confirm}`, current.maxAttempts ?? MAX_ATTEMPTS_SOFT)
      : `retry ${id}${confirm}`)
    current = { ...current, state: 'pending' }
  }
  const waiting = openDependencies(state, current)
  const wait = waiting.length && tr('wait until {0} are done or skipped', waiting.map(displayIdentifier).join(', '))
  if (wait && !steps.includes(wait)) steps.push(wait)
  const readiness = discussionReadiness(state, current)
  if (!current.discussionRequired || !readiness.accepted || readiness.openCurrentRound) return finish({ own: true, steps, accepted: false })
  const discussionAgent = `orchestrator:${current.id}`
  const slot = availabilityProblem(sim.state, current, 'discussing', discussionAgent)
  if (slot?.kind === 'slot') steps.push(slotWaitStep(sim, slot.message))
  steps.push(`begin-discussion ${id}`)
  current = { ...current, state: 'discussing', discussionAttempts: [...current.discussionAttempts ?? [], { agent: discussionAgent }] }
  const begun = current
  sim.occupants.push({ label: id, release: () => simulateTask(sim, { ...sim.state.tasks[begun.id], state: 'pending' }) })
  return finish({ own: true, steps, accepted: true })
}

const joinSteps = steps => steps.reduce((left, right) => tr('{0}; then {1}', left, right))

// Invalidar a discussão concluída de uma fase não reabre trabalho concluído nem muda estados persistidos;
// a pessoa precisa ver, por tarefa, o que fica intacto e o que volta a exigir discussão antes de confirmar.
function printPhaseInvalidationEffects(state, phaseIds, added = [], revokesAuthorization = false) {
  // Com a execução pausada, o motor recusa unblock, retry e begin-* até a retomada explícita, que vale para todas as linhas.
  if (phaseIds.length && runPaused(state)) log('[prumo] ' + tr('sync-plan effect: run resume-run once before the steps below'))
  const sim = { state, occupants: [] }
  for (const phaseId of phaseIds) {
    const phase = displayIdentifier(phaseId)
    // O motor recusa a discussão da fase enquanto uma tarefa alvo estiver em execução ou revisão; pausadas, elas
    // passam ao planejamento individual. Os alvos restantes e a ordem das fases vêm das mesmas regras de begin-phase-discussion.
    const active = phaseTargets(state, phaseId).filter(task => ['running', 'reviewing'].includes(task.state))
    const paused = { ...state, tasks: { ...state.tasks, ...Object.fromEntries(active.map(task => [task.id,
      { ...task, state: 'blocked', blockKind: 'replan', stateBeforeBlock: task.state, individualPlanning: true }])) } }
    const remaining = phaseDiscussionTargets(paused, phaseId, { targetsFallback: true })
    const blockers = phasePlanningBlockers(paused, phaseId)
    for (const task of Object.values(state.tasks).filter(item => item.phase === phaseId)) {
      const id = displayIdentifier(task.id)
      if (['done', 'skipped'].includes(task.state))
        log('[prumo] ' + tr('sync-plan effect: {0} stays {1}; completed work is not reopened', id, task.state))
      // Uma tarefa no ciclo de vida legado não tem plano de tarefa e não entra na rodada da fase.
      else if (!usesCurrentPlanning(state, task))
        log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; its legacy lifecycle does not depend on the phase discussion', id, task.state))
      else if (hasCurrentTaskPlan(state, task))
        log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; its current task plan remains valid', id, task.state))
      else {
        const { own, steps, accepted } = nextDiscussionSteps(state, task, revokesAuthorization, sim)
        if (own && accepted)
          log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; it plans on its own, not in phase {2}; next: {3}', id, task.state, phase, joinSteps(steps)))
        else if (own)
          log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; it plans on its own, not in phase {2}; begin-discussion {0} is not accepted in this state', id, task.state, phase))
        // Desbloqueada, a tarefa volta à rodada da fase.
        else if (steps.length)
          log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; once unblocked, needs a new discussion of phase {2} before planning', id, task.state, phase))
        // Uma tarefa incluída por este sync ainda não tinha estado anterior a preservar.
        else if (added.includes(task.id))
          log('[prumo] ' + tr('sync-plan effect: {0} is added in state {1}; needs a discussion of phase {2} before planning', id, task.state, phase))
        else
          log('[prumo] ' + tr('sync-plan effect: {0} keeps state {1}; needs a new discussion of phase {2} before planning', id, task.state, phase))
      }
    }
    if (!remaining.length) continue
    // A linha da fase vem depois das linhas das tarefas: a pausa de cada tarefa ativa já está na linha dela e não se repete.
    // begin-phase-discussion também recusa com todas as vagas ocupadas, inclusive pelas discussões iniciadas acima.
    const occ = occupancy(sim.state)
    const slot = occ.busy.length >= occ.cap ? slotWaitStep(sim, `${occ.busy.length} agents busy (cap ${occ.cap})`) : null
    if (active.length || blockers.length || slot)
      log('[prumo] ' + tr('sync-plan effect: phase {0} needs a new discussion; next: {1}', phase, joinSteps([
        ...(active.length ? [tr('once {0} are paused as their lines above say', active.map(task => displayIdentifier(task.id)).join(', '))] : []),
        ...(blockers.length ? [tr('wait until the dependencies of phase {0} in {1} are done or skipped', phase, blockers.map(displayIdentifier).join(', '))] : []),
        ...(slot ? [slot] : []),
        `begin-phase-discussion ${phase}`])))
    // A rodada da fase ocupa uma vaga por alvo enquanto houver vagas, como em begin-phase-discussion.
    const free = Math.max(0, occupancy(sim.state).cap - occupancy(sim.state).busy.length)
    const workers = Object.fromEntries(remaining.slice(0, free).map(task => [task.id, { agent: `orchestrator:${task.id}` }]))
    const workflow = sim.state.phaseWorkflows?.[phaseId] ?? { id: phaseId }
    sim.state = { ...sim.state, phaseWorkflows: { ...sim.state.phaseWorkflows, [phaseId]: { ...workflow, state: 'discussing',
      discussionAttempts: [...workflow.discussionAttempts ?? [], { workers }] } } }
    if (Object.keys(workers).length) sim.occupants.push({ label: tr('phase {0}', phase), release: () => {
      sim.state = { ...sim.state, phaseWorkflows: { ...sim.state.phaseWorkflows, [phaseId]: workflow } }
    } })
  }
}

// Alterar a descrição invalida decisões concluídas; a pessoa deve conhecer o alcance antes de confirmar.
function completedDescriptionInvalidations(before, after, invalidated) {
  if ((before.plan.description ?? '') === after.plan.description) return []
  const result = invalidated.filter(item => item.workflow === 'discussion' &&
    (item.scope === 'phase' ? before.phaseWorkflows[item.id] : before.tasks[item.task])
      .discussionAttempts.some(round => round.roundId === item.roundId && round.endedAt && round.result === 'discussed'))
    .map(item => item.scope === 'phase' ? { ...item, tasks: before.phaseWorkflows[item.id].discussionAttempts
      .find(round => round.roundId === item.roundId).targets } : item)
  for (const [id, phase] of Object.entries(before.phaseWorkflows ?? {})) {
    const round = phase.planningAttempts?.at(-1)
    if (round?.endedAt && round.result === 'planned' &&
        round.context === phaseContext(before, id, (round.contextTargets ?? round.targets).map(task => before.tasks[task])) &&
        round.context !== phaseContext(after, id, (round.contextTargets ?? round.targets).map(task => after.tasks[task]).filter(Boolean)))
      result.push({ scope: 'phase', id, workflow: 'planning', tasks: round.targets })
  }
  for (const [id, task] of Object.entries(before.tasks)) {
    // Uma tarefa removida neste sync não tem plano a invalidar; o histórico de remoção a preserva.
    if (task.taskPlan && after.tasks[id] && hasCurrentTaskPlan(before, task) && !hasCurrentTaskPlan(after, after.tasks[id]))
      result.push({ scope: 'task', id, task: id, workflow: 'planning' })
  }
  return result
}

function currentPhaseDiscussion(state, phase) {
  const round = phase?.discussionAttempts?.at(-1)
  const targets = round?.targets?.map(id => state.tasks[id]).filter(Boolean)
  const covered = new Set(round?.targets ?? [])
  return round?.result === 'discussed' && targets?.length === round.targets.length &&
    phaseTargets(state, phase.id).every(task => covered.has(task.id)) &&
    round.context === phaseContext(state, phase.id, targets) && phase.discovery?.context === round.context &&
    phase.discovery?.roundId === round.roundId &&
    phase.discovery?.nonce === round.nonce && phase.discovery?.digest === round.discoveryDigest &&
    phase.discovery.digest === discoveryDigest(phase.discovery)
}

function currentPhaseDiscussionSkip(state, phase) {
  const decision = phase?.discussionSkips?.at(-1)
  if (decision?.decision !== 'skipped' || decision.confirmedByUser !== true) return null
  const targets = decision.targets?.map(id => state.tasks[id]).filter(Boolean)
  const covered = new Set(decision.targets ?? [])
  return targets?.length === decision.targets.length &&
    phaseTargets(state, phase.id).every(task => covered.has(task.id)) &&
    decision.context === phaseContext(state, phase.id, targets) ? decision : null
}

function currentPhaseDiscussionDecision(state, phase) {
  const round = currentPhaseDiscussion(state, phase) ? phase.discussionAttempts.at(-1) : null
  const skipped = currentPhaseDiscussionSkip(state, phase)
  const discussionAt = round?.endedAt ?? ''
  if (round && (!skipped || discussionAt > skipped.at)) return {
    kind: 'discussed', id: round.roundId, digest: phase.discovery.digest, targets: round.targets,
  }
  if (skipped) return {
    kind: 'skipped', id: skipped.decisionId, digest: skipped.digest, targets: skipped.targets,
  }
  return null
}

function logPhasePlanningInputs(phaseId, round) {
  const binding = { phaseId, discussionRoundId: round.discussionRoundId, plannerRound: round.n }
  for (const id of round.activeTargets ?? round.targets) {
    log(tr('Copy these fields into task-plan-{0}.json:', id))
    log('```json')
    log(JSON.stringify({ phaseBinding: binding, unresolvedInputs: round.requiredInputs?.[id] ?? [] }, null, 2))
    log('```')
  }
}

function phaseAssignments(targets, specification, role) {
  const values = Array.isArray(specification) ? specification : [specification ?? role]
  let entries
  if (values.length === 1 && !values[0].includes('=')) {
    if (!values[0].trim()) die('phase agents require a nonempty name')
    entries = targets.map(task => [task.id, `${values[0]}:${task.id}`])
  }
  else entries = values.map(value => {
    const separator = value.indexOf('=')
    const id = value.slice(0, separator), agent = value.slice(separator + 1).trim()
    if (separator < 1 || !agent) die('phase agent assignments must use a target task=agent')
    // Uma tarefa adiada ou bloqueada depois da discussão não recebe agente: ela volta ao planejamento após o unblock.
    if (!targets.some(task => task.id === id))
      die(tr('phase agent assignment {0} does not name a target of this round; round targets: {1}. A task deferred or blocked after the discussion stays out of the round until unblock',
        value, targets.map(task => task.id).join(', ')))
    return [id, agent]
  })
  if (new Set(entries.map(([id]) => id)).size !== targets.length || entries.length !== targets.length) {
    const covered = new Set(entries.map(([id]) => id))
    const missing = targets.filter(task => !covered.has(task.id)).map(task => task.id)
    die(tr('phase agent assignments must cover every target exactly once; round targets: {0}; not covered: {1}. If a task should not be planned now, run defer <task> --reason <reason> and repeat the command',
      targets.map(task => task.id).join(', '), missing.join(', ') || '—'))
  }
  if (new Set(entries.map(([, agent]) => agent)).size !== entries.length) die('phase agents must have distinct names')
  return Object.fromEntries(entries)
}

function activatePhaseWorkers(state, round, role) {
  round.workers ??= {}
  let slots = Math.max(0, occupancy(state).cap - occupancy(state).busy.length)
  round.activeTargets = Object.entries(round.workers).filter(([, worker]) => !worker.endedAt).map(([id]) => id)
  while (slots > 0 && round.queuedTargets.length) {
    const id = round.queuedTargets[0], agent = round.assignments[id]
    if (agentBusy(state, agent)) die(`agent "${agent}" is already busy`)
    round.queuedTargets.shift()
    Object.defineProperty(round.workers, id, { value: { agent, role, startedAt: new Date().toISOString(), activityTiming: 'explicit', activityIntervals: [] }, enumerable: true, writable: true, configurable: true })
    round.activeTargets.push(id)
    slots--
  }
}

function finishPhaseWorkers(round, at) {
  for (const id of round.activeTargets ?? []) {
    const worker = round.workers[id]
    stopOpenActivity(worker, at)
    worker.endedAt = at
  }
  round.activeTargets = []
}

function phaseActivityWorker(state, id, scope, role, agent, allowEnded = false) {
  if (!['discussion', 'planning'].includes(role)) return null
  if (scope === 'task' && state.tasks[id]?.individualPlanning) return null
  const phase = scope === 'phase' ? state.phaseWorkflows?.[id] : state.phaseWorkflows?.[state.tasks[id]?.phase]
  const round = phase?.[`${role}Attempts`]?.at(-1)
  if (!round?.workers) return null
  const worker = scope === 'phase' ? Object.values(round.workers).find(value => value.agent === agent && (allowEnded || !value.endedAt)) : Object.hasOwn(round.workers, id) ? round.workers[id] : null
  if (!worker || (!(allowEnded && worker.endedAt) && (worker.endedAt || phase.state !== (role === 'discussion' ? 'discussing' : 'planning'))))
    die('activity requires a currently assigned phase worker')
  return worker
}

function logClosedPlanningActivities(activities) {
  for (const [id, interval] of activities)
    log('[prumo] ' + tr('{0} planning activity by {1} ended at {2}', id, interval.agent, interval.endedAt))
}

function logPhaseWorkers(phaseId, round) {
  log('[prumo] ' + tr('{0} of {1} targets active; waiting for a slot: {2}',
    round.activeTargets?.length ?? 0, round.targets.length, round.queuedTargets?.join(', ') || '—'))
  for (const id of round.activeTargets ?? []) log(`[prumo] ${phaseId} ${id}: ${round.workers[id].agent}`)
}

function currentTaskDiscussionSkip(state, task) {
  const decision = task.discussionSkips?.at(-1)
  return decision?.decision === 'skipped' && decision.confirmedByUser === true &&
    decision.scope === phasePlanningContext(state, task) ? decision : null
}

function currentTaskDiscussionDecision(state, task) {
  const round = currentDiscussion(state, task) ? task.discussionAttempts.at(-1) : null
  const skipped = currentTaskDiscussionSkip(state, task)
  if (round && (!skipped || (round.endedAt ?? '') > skipped.at)) return {
    kind: 'discussed', id: round.roundId, digest: task.discovery.digest,
  }
  return skipped ? { kind: 'skipped', id: skipped.decisionId, digest: skipped.digest } : null
}

// Uma mudança de contrato restrita às dependências não altera o que a tarefa entrega; com o aceite explícito do usuário
// para o contrato exato, o plano anterior continua válido. Qualquer outro campo alterado exige a discussão normal.
function dependencyOnlyContractChange(state, task) {
  const phase = state.phaseWorkflows?.[task.phase]
  const phaseConfirmation = phase?.contractConfirmationRequired
  const pending = phaseConfirmation && (!phaseConfirmation.tasks || phaseConfirmation.tasks.includes(task.id))
  if (!task.contractConfirmationRequired && !pending) return null
  const skip = task.planningSkips?.at(-1)
  const previous = skip?.decision === 'skipped' && skip.confirmedByUser === true &&
    (!task.taskPlan?.completedAt || skip.at >= task.taskPlan.completedAt)
    ? { at: skip.at, reusedPlanningSkip: skip.decisionId }
    : typeof task.taskPlan?.completedAt === 'string' && task.taskPlan.completedAt ? { at: task.taskPlan.completedAt, reusedPlanDigest: task.taskPlan.digest } : null
  if (!previous) return null
  const since = item => item.at > previous.at
  const history = task.contractHistory ?? []
  const changes = history.filter(since)
  // O histórico guarda no máximo 20 alterações; sem o registro completo desde o plano, a mudança não é presumida.
  if (!changes.length || changes.length === history.length && history.length >= 20) return null
  if (changes.some(item => !item.fields?.length || item.fields.some(field => field !== 'deps'))) return null
  const dependencies = new Set()
  const visit = id => { if (dependencies.has(id)) return; dependencies.add(id); for (const dep of state.tasks[id]?.deps ?? []) visit(dep) }
  task.deps.forEach(visit)
  if ([...dependencies].some(id => !state.tasks[id] || (state.tasks[id].contractHistory ?? []).some(since))) return null
  return { ...previous, digest: phasePlanningContext(state, task), phase: pending ? phase : null }
}

function pausedDependencyOnlyChange(state, task) {
  const paused = task.planningRequired && task.state === 'blocked' &&
    ['running', 'reviewing'].includes(task.stateBeforeBlock) && !task.blockQuestion
  return paused && usesCurrentPlanning(state, task) ? dependencyOnlyContractChange(state, task) : null
}

// Uma mudança de contrato revoga a autorização da tarefa; a retomada indica a nova autorização antes do unblock.
function resumeAfterReplanningNotice(task, authorized, reauthorize) {
  return tr(needsReauthorization(task) ? reauthorize : authorized, task.id)
}

function acceptDependencyOnlyContract(name, state, task, change) {
  const id = task.id
  if (args.contract === undefined)
    die(tr('{0} changed only its dependencies; show the user show-contract {0} --diff and, after the user accepts this exact contract, run skip-planning {0} --reason <reason> --contract {1} --confirmed-by-user to keep the previous plan and resume the paused attempt', id, change.digest))
  if (args.contract !== change.digest)
    die(tr('{0} contract acceptance {1} does not match the current contract {2}; show show-contract {0} --diff and ask the user again', id, args.contract, change.digest))
  // A tentativa pausada começou com as dependências anteriores; o aceite registra qual tentativa pode retomar com as novas.
  let receipt
  try { receipt = executionInputReceipt(state, task) } catch (error) {
    die(tr('{0} must wait for its new dependencies before the user accepts the changed contract: {1}', id, tr(error.message)))
  }
  const acceptance = { digest: change.digest, fields: ['deps'], confirmedByUser: true,
    attempt: task.attempts.length, attemptInputDigest: task.attempts.at(-1)?.inputDigest ?? null, inputDigest: receipt.digest }
  const decision = { ...explicitSkipDecision('skip-planning'), task: id,
    scope: phasePlanningContext(state, task), context: planningContext(state, task),
    contextSnapshot: taskContextSnapshot(state, task), contractAcceptance: acceptance,
    ...(change.reusedPlanningSkip ? { reusedPlanningSkip: change.reusedPlanningSkip } : { reusedPlanDigest: change.reusedPlanDigest }) }
  task.planningSkips ??= []
  task.planningSkips.push(decision)
  if (task.contractConfirmationRequired) {
    task.contractConfirmations ??= []
    task.contractConfirmations.push({ decisionId: decision.decisionId, at: decision.at, contracts: [{ task: id, digest: change.digest }], result: 'accepted-dependencies' })
    task.contractConfirmationRequired = null
  }
  if (change.phase) {
    const confirmation = change.phase.contractConfirmationRequired
    change.phase.contractConfirmationHistory ??= []
    change.phase.contractConfirmationHistory.push({ confirmation: structuredClone(confirmation), at: decision.at, task: id,
      decisionId: decision.decisionId, contracts: [{ task: id, digest: change.digest }], result: 'accepted-dependencies' })
    const tasks = (confirmation.tasks ?? phaseMembers(state, change.phase.id).map(item => item.id)).filter(item => item !== id)
    change.phase.contractConfirmationRequired = tasks.length ? { ...confirmation, tasks } : null
  }
  if (state.plan.planningMode === 'phase') task.individualPlanning = true
  saveState(name, state)
  emit(name, 'task_planning_skipped', id, { decisionId: decision.decisionId, reason: decision.reason, confirmedByUser: true,
    contractAcceptance: acceptance })
  log('[prumo] ' + resumeAfterReplanningNotice(task,
    '{0} contract with changed dependencies accepted by the user; the previous plan is kept and the paused attempt stays blocked; next: unblock {0}',
    '{0} contract with changed dependencies accepted by the user; the previous plan is kept and the paused attempt stays blocked; next: authorize --scope tasks:{0} --confirmed-by-user, then unblock {0}'))
}

function assertIndividualSkipAllowed(state, task) {
  if (state.plan.planningMode !== 'phase') return
  const phase = state.phaseWorkflows?.[task.phase]
  if (phase?.contractConfirmationRequired && (!phase.contractConfirmationRequired.tasks || phase.contractConfirmationRequired.tasks.includes(task.id)))
    die(tr('{0} requires the pending contract confirmation before an individual skip', task.id))
  if (task.individualPlanning) return
  if ([phase?.discussionAttempts?.at(-1), phase?.planningAttempts?.at(-1)].some(round => round && !round.endedAt && round.targets.includes(task.id)))
    die(tr('{0} belongs to an active phase round; finish or block its assigned work before choosing an individual skip', task.id))
}

function explicitSkipDecision(scope) {
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() :
    die(`${scope} needs --reason <text>`)
  if (args['confirmed-by-user'] !== true)
    die(`${scope} needs --confirmed-by-user after the user explicitly chooses to skip`)
  const decisionId = randomUUID(), at = new Date().toISOString()
  return { decision: 'skipped', decisionId, digest: decisionId, reason, confirmedByUser: true, at }
}

function stageDiscussionReady(state, task) {
  if (!task.discussionRequired || currentTaskDiscussionDecision(state, task)) return true
  const phase = state.phaseWorkflows?.[task.phase]
  return Boolean(phase && currentPhaseDiscussionDecision(state, phase)?.targets.includes(task.id))
}

function advanceStageSkips(state) {
  const completed = []
  if (state.runPause && !state.runPause.endedAt) return completed
  let changed
  do {
    changed = false
    for (const task of Object.values(state.tasks ?? {})) {
      if (!['pending', 'running', 'reviewing'].includes(task.state) || !(task.stageSkips?.length)) continue
      const decisions = currentStageSkips(state, task)
      const phase = state.phaseWorkflows?.[task.phase]
      const confirmation = phase?.contractConfirmationRequired
      if (!decisions.length || task.deps.some(id => !['done', 'skipped'].includes(state.tasks[id]?.state)) ||
          task.contractConfirmationRequired || confirmation && (!confirmation.tasks || confirmation.tasks.includes(task.id)) ||
          overdueQuestions(state, task.id, task.phase).length) continue
      const assigned = !task.individualPlanning && ['discussing', 'planning'].includes(phase?.state) &&
        phase[phase.state === 'discussing' ? 'discussionAttempts' : 'planningAttempts']?.at(-1)?.targets.includes(task.id)
      if (task.state === 'pending' && !hasCurrentTaskPlan(state, task) && !assigned) {
        for (const stage of ['discussion', 'planning']) {
          const decision = decisions.findLast(item => item.stages.includes(stage))
          if (!decision || stage === 'planning' && !stageDiscussionReady(state, task)) continue
          if (state.plan.planningMode === 'phase') task.individualPlanning = true
          const history = stage === 'discussion' ? 'discussionSkips' : 'planningSkips'
          const current = stage === 'discussion' ? currentTaskDiscussionSkip(state, task) : currentPlanningSkip(state, task)
          if (!current) {
            task[history] ??= []
            task[history].push({ ...decision, task: task.id, stageSkipId: decision.decisionId,
              scope: phasePlanningContext(state, task), context: planningContext(state, task), contextSnapshot: taskContextSnapshot(state, task) })
          }
        }
      }
      if (!hasCurrentTaskPlan(state, task) || !currentStageSkip(state, task, 'review')) continue
      const executionSkipped = currentStageSkip(state, task, 'execution')
      const executionStopped = isReadyForReview({ ...task, requireReview: true }, { ...state.plan, requireReview: true })
      if (!executionSkipped && task.state !== 'reviewing' && !executionStopped) continue
      assertCurrentExecutionInputs(state, task)
      const attempt = task.attempts.at(-1)
      // Uma dispensa não autoriza alterações observadas fora do escopo aprovado.
      if (attempt?.scopeBaseline?.method === 'git') {
        try { verifyTaskScope(task, attempt.scopeBaseline, undefined, attempt.concurrentScopes) }
        catch (error) { die(error.message) }
      }
      const at = new Date().toISOString()
      task.completionDecision = { by: 'user', at, attempt: stageSkipAttempt(task),
        stages: TASK_STAGES.filter(stage => decisions.some(item => item.stages.includes(stage)) ||
          stage === 'discussion' && currentTaskDiscussionSkip(state, task) || stage === 'planning' && currentPlanningSkip(state, task)),
        decisions: decisions.map(item => item.decisionId), reason: decisions.at(-1).reason }
      task.state = 'done'
      if (attempt && !attempt.endedAt) Object.assign(attempt, { endedAt: at, result: 'done', completionBy: 'user' })
      completed.push(task)
      changed = true
    }
  } while (changed)
  if (completed.length) markAuditDecisionIfClosed(state)
  return completed
}

function explicitRedoDecision(stage, task) {
  if (typeof args.reason !== 'string' || !args.reason.trim()) die(tr('{0} needs a nonempty --reason', cmd))
  if (args['confirmed-by-user'] !== true) die(tr('{0} needs --confirmed-by-user after the user explicitly requests another round', cmd))
  return { decisionId: randomUUID(), stage, task: args._[0], attempt: task.attempts.length,
    confirmedByUser: true, reason: args.reason.trim(), at: new Date().toISOString() }
}

function retrySourceProblem(state, id) {
  if (!state.plan.source || !existsSync(state.plan.source)) return null
  const { plan } = readPlan(state.plan.source, state)
  if (!plan.tasks.some(candidate => candidate.id === id)) return `approved plan no longer contains ${id} — inspect it before retry`
  const drift = contractDrift(state, { plan })
  const changed = drift.tasks.find(item => item.task === id)?.fields ?? []
  if (changed.length) return `${id} contract differs from the approved plan (${changed.join(', ')}) — run sync-plan and inspect the persisted contract before retry`
  if (drift.planFields.length) return `${id} global plan decisions differ from the approved plan (${drift.planFields.join(', ')}) — run sync-plan and inspect the persisted plan before retry`
  return null
}

function assertApprovedRetrySource(state, id) {
  const problem = retrySourceProblem(state, id)
  if (problem) die(problem)
}

function currentPhasePlanning(state, phase, round = phase?.planningAttempts?.at(-1)) {
  if (!round || round.endedAt || !Array.isArray(round.targets)) return false
  const discussion = currentPhaseDiscussionDecision(state, phase)
  const targets = round.targets.map(id => state.tasks[id]).filter(Boolean)
  const liveTargets = phaseTargets(state, phase.id).map(task => task.id).sort()
  return discussion?.id === round.discussionRoundId && discussion.digest === (round.discussionDigest ?? round.discoveryDigest) &&
    targets.length === round.targets.length &&
    JSON.stringify([...round.targets].sort()) === JSON.stringify(liveTargets) &&
    round.context === phaseContext(state, phase.id, discussion.targets.map(id => state.tasks[id]))
}

function assertCurrentTaskScope(state, task) {
  if (hasCurrentTaskScope(state, task)) return
  // Em fase, plan-task só vale depois que pause-replanning habilita o planejamento individual da tarefa.
  if (state.plan.planningMode === 'phase' && !task.individualPlanning)
    die(tr('{0} execution scope needs current planning — this run uses phase planning: run pause-replanning {0} --reason <reason>, then begin-discussion, finish-discussion, plan-task and finish-planning for {0}; ask the user to accept the changed contract (authorize --scope tasks:{0} --confirmed-by-user) and unblock {0} explicitly', task.id))
  die(task.id + ' execution scope needs current planning — keep work blocked, run plan-task and finish-planning, then unblock explicitly')
}

function assertCurrentExecutionInputs(state, task) {
  if (!task.attempts?.length) return
  const blockedBy = (task.deps ?? []).filter(id => !['done', 'skipped'].includes(state.tasks[id]?.state))
  if (blockedBy.length) die(task.id + ' still waiting on: ' + blockedBy.join(', '))
  if (!task.taskPlan?.phaseId && !currentPlanningSkip(state, task)) return
  let receipt
  try { receipt = executionInputReceipt(state, task) } catch (error) { die(error.message) }
  const skip = currentPlanningSkip(state, task), attempt = task.attempts.at(-1)
  // O aceite cobre apenas o recibo de entradas apresentado ao usuário; qualquer mudança posterior volta a ser recusada.
  // Ele vale até o fim da tentativa, mesmo que uma nova pausa seja dispensada depois sem repetir o aceite.
  const acceptances = (task.planningSkips ?? []).map(item => item.contractAcceptance).filter(item => item?.attempt === task.attempts.length)
  const acceptedDependencies = acceptances.some(item => item.attemptInputDigest === (attempt.inputDigest ?? null) && item.inputDigest === receipt.digest)
  if (acceptedDependencies || attempt.inputDigest === receipt.digest) return
  // Tentativa gravada sem recibo (plano individual) não tem com o que comparar: vale o que o estado prova sobre o início.
  if (attempt.inputDigest === undefined && skip && !acceptances.length && !inputsChangedSince(state, task, attempt.startedAt)) return
  die(task.id + ' dependency input receipt changed after execution started')
}

// Há mudança quando a lista de dependências mudou ou alguma dependência foi refeita ou encerrada depois do instante dado.
function inputsChangedSince(state, task, since) {
  const history = task.contractHistory ?? []
  if (history.some(item => item.at > since && item.fields?.includes('deps')) || history.length >= 20 && history[0].at > since) return true
  return (task.deps ?? []).some(id => {
    const dep = state.tasks[id]
    return [dep?.validations?.at(-1)?.at, dep?.completionDecision?.at, dep?.attempts?.at(-1)?.endedAt].some(at => at > since)
  })
}

/** Visão derivada: estado efetivo por tarefa (ready é calculado, nunca armazenado). */
// A derivação só lê o estado, então os hashes de contexto calculados para uma tarefa valem para as demais nesta mesma
// chamada; a próxima derivação começa um escopo novo e enxerga qualquer alteração feita depois.
export function derive(state) {
  return withPlanningSnapshot(state, () => deriveSnapshot(state))
}

function deriveSnapshot(state) {
  const out = {}
  const migrationPending = !['phase', 'task'].includes(state.plan?.planningMode)
  for (const [id, t] of Object.entries(state.tasks)) {
    let effective = isReadyForReview(t, state.plan) ? 'ready_for_review' : t.state
    let blockedBy = []
    let planningBlockedBy = []
    const phase = state.phaseWorkflows?.[t.phase]
    if (t.state === 'pending') {
      blockedBy = t.deps.filter((d) => {
        const dep = state.tasks[d]
        return !dep || (dep.state !== 'done' && dep.state !== 'skipped')
      })
      const phaseAdopted = !(state.legacyPhaseAdoption && !state.phaseWorkflows?.[t.phase]?.adoptedLegacy)
      if (!usesCurrentPlanning(state, t)) {
        effective = blockedBy.length ? 'waiting' : 'ready'
      } else if (state.plan.planningMode === 'phase' && !t.individualPlanning) {
        planningBlockedBy = phasePlanningBlockers(state, t.phase)
        const discussionRound = phase?.discussionAttempts?.at(-1)
        const phaseDiscussing = phase?.state === 'discussing' && !discussionRound?.endedAt &&
          (discussionRound?.activeTargets ?? discussionRound?.targets)?.includes(t.id)
        const planningRound = phase?.planningAttempts?.at(-1)
        const phasePlanning = phase?.state === 'planning' && currentPhasePlanning(state, phase, planningRound) &&
          (planningRound.activeTargets ?? planningRound.targets).includes(t.id)
        effective = !phaseAdopted ? 'pending' : phaseDiscussing ? 'discussing' : hasCurrentTaskPlan(state, t) ?
          (blockedBy.length ? 'waiting' : 'ready') : phasePlanning ? 'planning' : planningBlockedBy.length ? 'waiting' :
            (currentPhaseDiscussionDecision(state, phase) ? 'ready_to_plan' : 'ready_for_discussion')
      } else {
        effective = blockedBy.length ? 'waiting' : !phaseAdopted ? 'pending' :
          hasCurrentTaskPlan(state, t) ? 'ready' :
            t.discussionRequired && !currentTaskDiscussionDecision(state, t) ? 'ready_for_discussion' : 'ready_to_plan'
      }
    }
    if (['pending', 'running'].includes(t.state) && currentStageSkip(state, t, 'execution') &&
        ['ready', 'running'].includes(effective)) effective = 'ready_for_review'
    const planningStatus = !usesCurrentPlanning(state, t) ? 'legacy_lifecycle' :
      state.legacyPhaseAdoption && !phase?.adoptedLegacy ? 'awaiting_phase_adoption' : currentPlanningSkip(state, t) ? 'planning_skipped' :
      hasCurrentTaskPlan(state, t) ? 'planned' :
      phase?.state === 'discussing' ? 'phase_discussing' : phase?.state === 'planning' ? 'phase_planning' : 'awaiting_phase_plan'
    let inputStatus
    if (t.taskPlan?.phaseId && t.taskPlan.unresolvedInputs?.length) {
      const entries = t.taskPlan.unresolvedInputs.map(input => ({ input, task: state.tasks[input.task] }))
      const unresolved = entries.filter(({ task }) => !task || !['done', 'skipped'].includes(task.state))
      const inputs = entries.map(({ task }) => task)
      inputStatus = unresolved.length ?
        (unresolved.every(({ task }) => task && task.phase !== t.phase) ? 'unresolved_later_phase_input' : 'unresolved_input') :
        inputs.some(dep => dep.completionDecision?.by === 'user') ? 'user_accepted_input' :
          inputs.some(dep => dep.state === 'skipped') ? 'waived_input' : 'validated_input'
    }
    const showPlanningStatus = state.plan.planningMode === 'phase' && usesCurrentPlanning(state, t) && !['done', 'skipped'].includes(t.state)
    out[id] = { ...t, effective, blockedBy, currentStageSkips: currentStageSkips(state, t), ...(manualInspectionPending(state, t) ? { manualInspectionPending: true } : {}), ...(showPlanningStatus ?
      { planningStatus, ...(planningBlockedBy.length ? { planningBlockedBy } : {}), ...(inputStatus ? { inputStatus } : {}) } : {}) }
    const agentRound = phase?.[phase.state === 'discussing' ? 'discussionAttempts' : 'planningAttempts']?.at(-1)
    const worker = Object.hasOwn(agentRound?.workers ?? {}, id) ? agentRound.workers[id] : null
    if (worker && !worker.endedAt && ['planning', 'discussing'].includes(effective)) out[id].activeAgent = worker.agent
    if (t.state === 'discussing' && t.discussionAttempts?.at(-1)?.agent) out[id].activeAgent = t.discussionAttempts.at(-1).agent
    if (t.state === 'pending' && agentRound?.queuedTargets?.includes(id)) Object.assign(out[id], { effective: 'waiting', agentQueued: true })
    if (t.state === 'pending' && !t.individualPlanning && worker?.endedAt && !agentRound.endedAt && agentRound.targets.includes(id) && ['planning', 'discussing'].includes(phase.state))
      Object.assign(out[id], { effective: 'waiting', phaseBatchPending: true })
    if (migrationPending && t.state === 'pending' && usesCurrentPlanning(state, t))
      Object.assign(out[id], { effective: 'pending', planningStatus: 'awaiting_migration' })
  }
  for (const task of Object.values(out)) task.executionReadiness = executionReadiness(state, task, task)
  return out
}

/** Quem está ocupado agora, separado por papel — o limite é imposto por papel, não em bloco. */


/** Um nome de agente pode manter somente uma tarefa por vez, qualquer que seja o papel. */
function recordConcurrentScopes(state, task, resume = false) {
  const scopes = resume ? [...(task.attempts.at(-1)?.concurrentScopes ?? [])] : []
  if (state.plan.scopePolicy === 'explicit') for (const other of Object.values(state.tasks).filter(other => other.id !== task.id && ['running', 'reviewing'].includes(other.state) && sameProject(task, other, state.plan.cwd))) {
    scopes.push(other.touches)
    other.attempts.at(-1).concurrentScopes ??= []
    other.attempts.at(-1).concurrentScopes.push(task.touches)
  }
  return scopes
}

function agentBusy(state, agent) {
  return occupancy(state).busy.find((t) => (t.state === 'reviewing' ? t.reviewer : t.state === 'planning' ? t.planner : t.agent) === agent)
}

// Iniciar e retomar adquirem uma vaga; uma tarefa pausada não possui mais uma.
// Condições para ocupar um agente: kind diz se a recusa espera dependências (waiting), uma vaga ou o
// agente livres (slot) ou uma decisão (decision).
function availabilityProblem(state, task, role, agent) {
  if (typeof agent !== 'string' || !agent.trim()) return { kind: 'decision', message: 'active work needs a recorded agent' }
  const blockedBy = task.deps.filter((id) => !['done', 'skipped'].includes(state.tasks[id]?.state))
  if (blockedBy.length) return { kind: 'waiting', waiting: blockedBy, message: task.id + ' still waiting on: ' + blockedBy.join(', ') }
  const occ = occupancy(state)
  if (role === 'running' && state.plan.scopePolicy === 'explicit') {
    if (!task.writeScope || task.writeScope === 'unknown') return { kind: 'decision', message: 'Write scope must be resolved before execution' }
    for (const other of occ.busy.filter(other => other.id !== task.id && other.touches)) {
      const conflict = scopeConflicts(task, other, state.plan.cwd)
      if (conflict.paths.length || conflict.resources.length) return { kind: 'slot', message: `Execution scope conflicts with ${other.id}: ${[...conflict.paths, ...conflict.resources].join(', ')}` }
    }
  }
  if (role === 'running' && occ.executors.length >= occ.maxExec)
    return { kind: 'slot', message: occ.executors.length + ' executors already running (max ' + occ.maxExec + ')' }
  // A revisão substitui o executor na vaga atual, mesmo após reduzir o limite.
  const reviewHandoff = role === 'reviewing' && task.state === 'running'
  if (occ.busy.filter(t => t.id !== task.id).length >= occ.cap && !reviewHandoff)
    return { kind: 'slot', message: occ.busy.length + ' agents busy (cap ' + occ.cap + ')' }
  const busy = agentBusy(state, agent)
  if (busy && busy.id !== task.id)
    return { kind: 'slot', message: 'agent "' + agent + '" is already on ' + busy.id + ' — one agent per task' }
  return null
}

function assertAvailable(state, task, role, agent) {
  const problem = availabilityProblem(state, task, role, agent)
  if (problem) die(problem.message)
}

function progress(state) {
  const total = Object.keys(state.tasks).length
  const by = {}
  for (const t of Object.values(derive(state))) by[t.effective] = (by[t.effective] ?? 0) + 1
  return { total, done: by.done ?? 0, by }
}

// ---------- comandos ----------
const commands = {
  init() {
    const planPath = args.plan ?? die('init needs --plan <plan.json>')
    const name = args.run ?? process.env.PRUMO_RUN ?? (existsSync(CURRENT_FILE) ? readFileSync(CURRENT_FILE, 'utf8').trim() : undefined)
    const { plan, source } = readPlan(planPath)
    const cwd = projectCwd()
    warnPlanTouchPaths(plan, cwd)
    const dir = runDir(name)
    if (existsSync(join(dir, 'state.json')) && !args.force)
      die(`run "${name}" already exists (use --force to overwrite)`)
    writingPath(dir, () => mkdirSync(dir, { recursive: true }))
    const state = {
      schemaVersion: STATE_SCHEMA_VERSION,
      run: name,
      plan: {
        name: plan.name,
        description: plan.description ?? '',
        phases: plan.phases ?? [],
        maxParallel: plan.maxParallel ?? DEFAULT_MAX_PARALLEL,
        maxExecutors: plan.maxExecutors ?? DEFAULT_MAX_EXECUTORS,
        maxAgents: plan.maxAgents ?? personalAgentLimit(),
        requireReview: plan.requireReview !== false,
        planningMode: plan.planningMode ?? ((plan.phases?.length ?? 0) ? 'phase' : 'task'),
        ...(plan.scopePolicy === undefined ? {} : { scopePolicy: plan.scopePolicy }),
        ...(plan.rolePreferences === undefined ? {} : { rolePreferences: structuredClone(plan.rolePreferences) }),
        source,
        ...(cwd ? { cwd } : {}),
      },
      createdAt: new Date().toISOString(),
      authorizations: [],
      tasks: {},
    }
    for (const t of plan.tasks) state.tasks[t.id] = taskFromPlan(t)
    if (state.plan.planningMode === 'phase') state.phaseWorkflows = Object.fromEntries(
      state.plan.phases.map(phase => [phase.id, { id: phase.id, title: phase.title, state: 'pending',
        discussionAttempts: [], planningAttempts: [], planningHistory: [] }]),
    )
    writingPath(join(dir, 'events.ndjson'), () => writeFileSync(join(dir, 'events.ndjson'), ''))
    saveState(name, state)
    // A execução já foi criada; sem espaço para selecioná-la, a orientação diz como retomá-la sem perder a criação.
    try { writeAtomicState(CURRENT_FILE, name) } catch (error) {
      error.prumoCurrentRun = name
      throw error
    }
    // A execução já foi criada e selecionada; sem espaço para o evento de criação, repetir init falharia.
    try { emit(name, 'run_init', null, { plan: plan.name, tasks: plan.tasks.length }) } catch (error) {
      error.prumoInitRun = name
      throw error
    }
    log(
      `[prumo] run "${name}" initialised: ${plan.tasks.length} tasks, ` +
        `${state.plan.maxAgents} agents shared by all roles` +
        `${state.plan.requireReview ? ', review REQUIRED before done' : ''} — set as CURRENT`,
    )
  },

  migrate() {
    return migrateState(runName(), { check: args.check === true })
  },

  'renumber-tasks'() {
    try {
    const phases = cmd === 'reorder-phases'
    const name = runName(), state = loadState(name)
    if (migrationStatus(state).schemaNeeded) die('Migrate the legacy state with migrate before renumbering; the preview does not change the state')
    if (!args['dry-run'] && args['confirmed-by-user'] !== true) die(`${cmd} requires --confirmed-by-user`)
    const receiptPath = join(runDir(name), phases ? 'phase-order-preparation.json' : 'task-id-preparation.json')
    const otherReceipt = join(runDir(name), phases ? 'task-id-preparation.json' : 'phase-order-preparation.json')
    if (existsSync(otherReceipt) || lstatSync(otherReceipt, { throwIfNoEntry: false })?.isSymbolicLink())
      die(tr('Another renumbering is pending; recover it before changing identifiers'))
    if (lstatSync(receiptPath, { throwIfNoEntry: false })?.isSymbolicLink()) die('Renumbering does not accept linked directories')
    const pending = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null
    if (pending && (!/^[a-f0-9-]{36}$/.test(pending.backupId) || typeof pending.beforeDigest !== 'string' ||
        !pending.mapping || typeof pending.mapping !== 'object' || Array.isArray(pending.mapping) ||
        phases && (!Array.isArray(pending.order) || pending.order.some(id => typeof id !== 'string'))))
      die(tr('Invalid renumbering preparation; inspect {0} before retrying', receiptPath))
    const migrations = phases ? state.phaseIdMigrations : state.taskIdMigrations
    const activatedRecord = pending && migrations?.find(item => typeof item?.backup === 'string' && basename(item.backup) === pending.backupId)
    const alreadyActivated = Boolean(activatedRecord)
    if (phases && pending) {
      const requestedOrder = typeof args.order === 'string' ? args.order.split(',').map(id => id.trim()) : []
      if (JSON.stringify(requestedOrder) !== JSON.stringify(pending.order))
        die(tr('A phase reordering is pending; repeat its original order before starting another'))
      if (alreadyActivated) {
        if (!activatedRecord.mapping || typeof activatedRecord.mapping !== 'object' || Array.isArray(activatedRecord.mapping) ||
            JSON.stringify(activatedRecord.order) !== JSON.stringify(pending.order) ||
            JSON.stringify(Object.entries(activatedRecord.mapping).sort()) !== JSON.stringify(Object.entries(pending.mapping).sort()))
          die(tr('Invalid renumbering preparation; inspect {0} before retrying', receiptPath))
        const interrupted = { backup: join(runDir(name), 'task-id-backups', pending.backupId), activated: true, resumable: false }
        const result = { dryRun: args['dry-run'] === true, applied: false, alreadyApplied: true, mapping: pending.mapping,
          order: pending.order, interrupted, backup: interrupted.backup, source: state.plan.source,
          message: tr('The interrupted renumbering was already activated; the mapping was not applied again') }
        reportRenumber(result)
        if (!args['dry-run']) try { rmSync(receiptPath) } catch { /* O recibo mantém a confirmação recuperável. */ }
        return
      }
    }
    const phaseSelection = phases ? parsePhaseOrder(args.order, state.plan.phases ?? []) : null
    const mapping = phases ? phaseSelection.mapping : parseTaskMapping(args.map)
    const { plan } = readPlan(state.plan.source, state)
    const drift = contractDrift(state, { plan, preserveCompleted: true })
    const blockers = renumberBlockers(state).map(blocker => {
      if (blocker.kind === 'active-state') return tr('{0} is {1}; finish the active work before renumbering', blocker.owner, tr(blocker.state))
      if (blocker.kind === 'attempt') return tr('{0} attempt {1} has no ending; finish the current attempt before renumbering', blocker.owner, blocker.attempt)
      return tr('{0} has an open {1} round {2}; finish the round before renumbering', blocker.owner, tr(blocker.kind), blocker.round)
    })
    if (drift.planFields.length || drift.tasks.length) {
      const differences = [
        ...(drift.planFields.length ? ['plan: ' + drift.planFields.join(', ')] : []),
        ...drift.tasks.map(item => `${item.task}: ${item.fields.join(', ')}`),
      ]
      blockers.push(tr('Synchronize the source plan before renumbering tasks: {0}; inspect sync-plan --dry-run; restore missing tasks or explicitly approve eligible removals', differences.join('; ')))
    }
    if (phases) {
      const order = phaseSelection.order.map(id => (plan.phases ?? []).find(phase => phase.id === id)).filter(Boolean)
      const tasks = plan.tasks.map(task => state.tasks[task.id] ? { ...task,
        phase: state.tasks[task.id].phase, deps: state.tasks[task.id].deps } : task)
      const change = phaseOrderChange(state, { ...plan, phases: order, tasks })
      if (change?.conflicts.length) blockers.push(tr('Phase order conflicts with dependencies: {0}; adjust deps explicitly in the candidate plan and repeat sync-plan --dry-run; no dependencies were inferred', change.conflicts.join('; ')))
    }
    const preview = renumberOutcome = { dryRun: args['dry-run'] === true, applied: false,
      message: tr('Preview; no changes were written'), mapping, tasks: Object.keys(state.tasks).length,
      ...(phases ? { order: phaseSelection.order } : {}),
      changes: ['state.json', 'plano de origem versionado', 'referências, vínculos e histórico de IDs'],
      blockers,
      ...(phases ? { phaseChanges: Object.entries(mapping).map(([from, to]) => ({ from, to, title: state.plan.phases.find(phase => phase.id === from)?.title })) } :
        { taskChanges: Object.entries(mapping).map(([from, to]) => ({ from, to, title: state.tasks[from]?.title })) }),
      external: 'Atualize os títulos das tarefas espelhadas nos serviços externos, quando aplicável.' }
    if (phases && !pending && phaseSelection.order.every((id, index) => state.plan.phases[index]?.id === id && mapping[id] === id))
      return reportRenumber({ ...preview, blockers: [], alreadyApplied: true,
        message: tr('The phases already use the requested order and numbering; no changes were written') })
    if (blockers.length) die(tr('Renumbering blocked: {0}', blockers.join('; ')))
    const beforeDigest = createHash('sha256').update(readFileSync(join(runDir(name), 'state.json')))
      .update(readFileSync(state.plan.source)).update(readFileSync(eventsPath(name))).digest('hex')
    const sameMapping = pending && JSON.stringify(Object.entries(pending.mapping).sort()) === JSON.stringify(Object.entries(mapping).sort())
    if (pending) preview.interrupted = {
      backup: join(runDir(name), 'task-id-backups', pending.backupId),
      activated: !!alreadyActivated, resumable: !alreadyActivated && sameMapping && pending.beforeDigest === beforeDigest,
    }
    if (phases && pending && !preview.interrupted.resumable)
      die(tr('Phase reordering cannot resume because the plan, state or event history changed; inspect the recorded backup'))
    const migrate = () => renumberTasks(state, plan, phases ? {} : mapping, { contextDigests: taskContextDigests,
      ...(phases ? { phaseMapping: mapping, phaseOrder: phaseSelection.order } : {}) })
    if (args['dry-run']) {
      migrate()
      if (pending) preview.message = tr('Preview; no changes were written. Previous preparation: {0}. Inspect the mapping; repeat with --confirmed-by-user to resume against the current state', preview.interrupted.backup)
      return reportRenumber(preview)
    }
    if (alreadyActivated && sameMapping) {
      reportRenumber({ ...preview, alreadyApplied: true, message: tr('The interrupted renumbering was already activated; the mapping was not applied again'), backup: preview.interrupted.backup, source: state.plan.source })
      try { rmSync(receiptPath) } catch { /* Preserve o reconhecimento da ativação se o recibo continuar ocupado. */ }
      return
    }
    const migrated = migrate()
    // A fonte nova só fica ativa na troca atômica do estado; uma falha anterior conserva o plano antigo.
    const backupRoot = join(runDir(name), 'task-id-backups'), plans = join(GRAPH_DIR, 'plans')
    for (const directory of [backupRoot, plans]) {
      if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) die('Renumbering does not accept linked directories')
      writingPath(directory, () => mkdirSync(directory, { recursive: true }))
    }
    const backup = join(backupRoot, preview.interrupted?.resumable ? pending.backupId : randomUUID())
    if (lstatSync(backup, { throwIfNoEntry: false })?.isSymbolicLink()) die('Renumbering does not accept linked directories')
    writingPath(backup, () => mkdirSync(backup, { recursive: true }))
    for (const file of ['mapping.json', 'state.json', 'original-events.ndjson', 'events.ndjson', 'original-plan.json'])
      if (lstatSync(join(backup, file), { throwIfNoEntry: false })?.isSymbolicLink()) die('Renumbering does not accept linked directories')
    writeAtomicState(receiptPath, JSON.stringify({ backupId: basename(backup), beforeDigest, mapping, ...(phases ? { order: phaseSelection.order } : {}) }))
    preview.preparedBackup = backup
    writingPath(join(backup, 'mapping.json'), () => writeFileSync(join(backup, 'mapping.json'), JSON.stringify(mapping, null, 2)))
    writingPath(join(backup, 'state.json'), () => copyFileSync(join(runDir(name), 'state.json'), join(backup, 'state.json')))
    const events = readFileSync(eventsPath(name), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
    writingPath(join(backup, 'original-events.ndjson'), () =>
      writeFileSync(join(backup, 'original-events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n'))
    writingPath(join(backup, 'events.ndjson'), () => writeFileSync(join(backup, 'events.ndjson'),
      renumberEventHistory(events, phases ? {} : mapping, phases ? mapping : {}).map(event => JSON.stringify(event)).join('\n') + '\n'))
    writingPath(join(backup, 'original-plan.json'), () => copyFileSync(state.plan.source, join(backup, 'original-plan.json')))
    const source = join(plans, `${safeRun(name)}-renumbered-${randomUUID()}.plan.json`)
    writeAtomicState(source, JSON.stringify(migrated.plan, null, 2), { validateJson: true })
    migrated.state.plan.source = source
    migrated.state.eventLog = `task-id-backups/${basename(backup)}/events.ndjson`
    const migrationKey = phases ? 'phaseIdMigrations' : 'taskIdMigrations'
    migrated.state[migrationKey] ??= []
    migrated.state[migrationKey].push({ mapping, backup, at: new Date().toISOString(), confirmedByUser: true, ...(phases ? { order: phaseSelection.order } : {}) })
    // A ativação e seu evento ficam no mesmo log preparado, sem uma janela de sucesso sem auditoria.
    writingPath(join(backup, 'events.ndjson'), () => appendFileSync(join(backup, 'events.ndjson'), JSON.stringify({ at: new Date().toISOString(), type: phases ? 'phase_reordered' : 'task_renumbered', task: null, mapping, backup }) + '\n'))
    saveState(name, migrated.state)
    reportRenumber({ ...preview, applied: true, message: tr('Renumbering applied; state, source plan and event history were activated'), backup, source })
    try { rmSync(receiptPath) } catch { /* O recibo só é removido depois de emitir a confirmação da ativação. */ }
    } catch (error) {
      if (error instanceof RenumberError) die(tr(error.message, ...error.params))
      if (error instanceof SyntaxError)
        die(tr('Invalid JSON in renumbering evidence; inspect state.json, the source plan and the event log, then restore the original backup before retrying'))
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EISDIR', 'EIO', 'EBUSY'].includes(error.code))
        die(tr('Cannot access renumbering evidence: {0}; restore the source files and permissions before retrying', error.message))
      throw error
    }
  },

  'reorder-phases'() { return commands['renumber-tasks']() },

  'sync-plan'() {
    const name = runName()
    const state = loadState(name)
    const storedSource = state.plan.source
    let planPath = args.plan
    if (planPath == null) {
      const centralSource = storedSource ? join(GRAPH_DIR, 'plans', basename(storedSource)) :
        join(GRAPH_DIR, 'plans', `${safeId(state.plan.name, 'plan')}.plan.json`)
      planPath = storedSource && existsSync(storedSource) ? storedSource :
        existsSync(centralSource) ? centralSource : die('sync-plan needs --plan <plan.json> once')
    }
    const { plan, source } = readPlan(planPath, state)
    printOriginalPlansAfterRenumber(state, source)
    const qa = auditAction(() => verifyQaCorrectionPlan(state, plan, args['complete-qa'], {
      proposed: args.propose === true, confirmed: args['confirmed-by-user'] === true, dryRun: args['dry-run'] === true,
      languages: ['en', 'pt-BR'].map(lang => createTranslator(messages, lang)),
    }))
    const phaseOrder = phaseOrderChange(state, plan)
    if (phaseOrder) {
      if (phaseOrder.started.length) die(tr('Cannot reorder phases with execution history: {0}; sync-plan and renumber-tasks do not renumber phases; preserve completed work and preview reorder-phases --order <phases> --dry-run', phaseOrder.started.join(', ')))
      if (phaseOrder.conflicts.length) die(tr('Phase order conflicts with dependencies: {0}; adjust deps explicitly in the candidate plan and repeat sync-plan --dry-run; no dependencies were inferred', phaseOrder.conflicts.join('; ')))
      log('[prumo] ' + tr('Phase order: {0}; dependencies remain explicit; execution readiness follows deps, not array position', phaseOrder.order.join(' -> ')))
    }
    const cwd = projectCwd(state.plan.cwd)
    warnPlanTouchPaths(plan, cwd, state)
    const removed = approvedTaskRemovals(state, plan)
    const missingSummaries = plan.tasks.filter(task => !Object.hasOwn(state.tasks, task.id) && task.summary === undefined)
    if (missingSummaries.length) die(tr(
      'new tasks require summary before sync-plan: {0}; fill the expected result and its purpose from the approved scope, then run sync-plan again',
      missingSummaries.map(task => displayIdentifier(task.id)).join(', ')))

    const contractFields = TASK_CONTRACT_FIELDS
    const beforeState = hydrateDiscoveries(structuredClone(state), runDir(name))
    const persistedTasks = hydrateDiscoveries({ tasks: structuredClone(state.tasks) }, runDir(name)).tasks
    for (const id of removed) delete state.tasks[id]
    const added = []
    const updated = []
    const metadataUpdated = []
    const preserved = []
    const changes = []
    for (const planTask of plan.tasks) {
      const current = state.tasks[planTask.id]
      if (!current) {
        state.tasks[planTask.id] = taskFromPlan(planTask)
        added.push(planTask.id)
        continue
      }
      const next = taskFromPlan(planTask)
      const metadataChanges = ['label', 'summary', 'validationSummary', 'timeCondition', 'manualEstimate'].filter(
        field => JSON.stringify(current[field]) !== JSON.stringify(next[field]))
      for (const field of metadataChanges) {
        if (next[field] === undefined) delete current[field]
        else current[field] = next[field]
      }
      if (metadataChanges.length) metadataUpdated.push(planTask.id)
      // Estados gravados com separador duplicado no cwd são equivalentes: a forma guardada é mantida.
      const changed = contractFields.filter(
        (field) => JSON.stringify(field === 'validation' ? normalizedValidation(current[field]) : current[field]) !== JSON.stringify(next[field]),
      )
      if (!changed.length) continue
      const fields = contractChanges(current, next, changed)
      if (preservesCompletedContract(current)) {
        preserved.push(planTask.id)
        changes.push({ task: planTask.id, applied: false, preserved: true, fields })
        continue
      }
      for (const field of changed) current[field] = next[field]
      if (current.executionAuthorization) {
        current.authorizationHistory ??= []
        current.authorizationHistory.push({ ...current.executionAuthorization, revokedAt: new Date().toISOString(),
          revokeReason: 'sync-plan changed this task contract' })
        delete current.executionAuthorization
      }
      if (current.planningRequired) current.planningRevision = (current.planningRevision ?? 0) + 1
      if (changed.some(field => !['validation', 'validationMode', 'inspectionReason'].includes(field)))
        current.scopeRevision = (current.scopeRevision ?? 0) + 1
      if (changed.some((field) => ['validation', 'validationMode', 'inspectionReason'].includes(field)))
        current.contractRevision = (current.contractRevision ?? 0) + 1
      updated.push(planTask.id)
      changes.push({ task: planTask.id, applied: true, preserved: false, fields })
    }

    const effectiveTasks = derive({ ...state, tasks: persistedTasks })
    const diagnostics = auditSyncPlan({ stateTasks: persistedTasks, planTasks: plan.tasks, added, effectiveTasks })

    // O modo existente governa a sincronização; o arquivo não pode enfraquecer suas regras de fase.
    const effectivePlan = { ...plan, scopePolicy: plan.scopePolicy ?? state.plan.scopePolicy, planningMode: state.plan.planningMode ?? 'task', tasks: Object.values(state.tasks).map(planTaskFromState) }
    validatePlan(effectivePlan, args['allow-overlap'] === true, historicalTasks(state), cwd)
    const nextPlan = {
      name: plan.name,
      description: plan.description ?? '',
      phases: plan.phases ?? [],
      maxParallel: plan.maxParallel ?? DEFAULT_MAX_PARALLEL,
      maxExecutors: plan.maxExecutors ?? DEFAULT_MAX_EXECUTORS,
      maxAgents: state.plan.maxAgents ?? personalAgentLimit(),
      requireReview: plan.requireReview !== false,
      ...(state.plan.planningMode ? { planningMode: state.plan.planningMode } : {}),
      ...((plan.scopePolicy ?? state.plan.scopePolicy) === undefined ? {} : { scopePolicy: plan.scopePolicy ?? state.plan.scopePolicy }),
      ...((plan.rolePreferences ?? state.plan.rolePreferences) === undefined ? {} : { rolePreferences: structuredClone(plan.rolePreferences ?? state.plan.rolePreferences) }),
      source,
      ...(cwd ? { cwd } : {}),
    }
    const planningChanged = ['name', 'description', 'requireReview', 'scopePolicy'].some(field => state.plan[field] !== nextPlan[field])
    const changedPlanFields = GLOBAL_PLAN_FIELDS.filter(field =>
      JSON.stringify(globalPlanValues(state.plan)[field]) !== JSON.stringify(globalPlanValues(nextPlan)[field]))
    if (state.plan.planningRevision || planningChanged)
      nextPlan.planningRevision = (state.plan.planningRevision ?? 0) + (planningChanged ? 1 : 0)
    const planChanged = JSON.stringify(state.plan) !== JSON.stringify(nextPlan)
    const preview = { ...state, plan: nextPlan }
    printPlanningRecoveryWarnings(preview)
    const invalidatedWorkflows = invalidatedSyncWorkflows(name, beforeState, preview)
    diagnostics.invalidatedWorkflows = invalidatedWorkflows
    const completed = completedDescriptionInvalidations(beforeState, preview, invalidatedWorkflows)
    for (const item of completed)
      log('[prumo] ' + tr(item.workflow === 'discussion'
        ? 'sync-plan description change invalidates completed discussion for {0} {1}; tasks: {2}'
        : 'sync-plan description change invalidates completed planning for {0} {1}; tasks: {2}',
        tr(item.scope), displayIdentifier(item.id),
        (item.tasks ?? [item.id]).map(displayIdentifier).join(', ')))
    const completedPhases = invalidatedWorkflows.filter(item => item.scope === 'phase' && item.workflow === 'discussion' &&
      beforeState.phaseWorkflows[item.id].discussionAttempts.some(round =>
        round.roundId === item.roundId && round.endedAt && round.result === 'discussed'))
    if (args['dry-run']) {
      printSyncPlanAudit(changes, diagnostics)
      printPhaseInvalidationEffects(preview, completedPhases.map(item => item.id), added, changedPlanFields.length > 0)
      if (preserved.length) printPreservedPlanDifferences(changes, storedSource, source)
      if (removed.length) log('[prumo] ' + tr('Removal preview: {0}; no tasks or history were changed', removed.join(', ')))
      log('[prumo] ' + tr('sync-plan dry-run: no changes written; added {0}, updated {1}, metadata {2}',
        added.length, updated.length, metadataUpdated.length))
      return
    }
    // New tasks reopen a closed graph; the running auditor must finish against the delivery it was started for.
    // Quality corrections are the exception: the audit keeps covering the delivery it was started for.
    if (added.some(id => !state.tasks[id].tags?.some(tag => QA_FINDING_TAG.test(tag))) && openAuditAttempt(beforeState) && graphClosed(beforeState)) die(tr('security audit is running; finish it with audit-finish (or record its report) before adding tasks with sync-plan'))
    // Fix tasks for audit findings enter only as a proposal; the existing proposal gate keeps them unexecuted until the user accepts the contract.
    const unproposed = added.filter(id => state.tasks[id].tags?.some(tag => SECURITY_FINDING_TAG.test(tag)))
    if (unproposed.length && !args.propose) die(tr('security fix tasks ({0}) are added only as a proposal for user acceptance; run sync-plan --plan <file.json> --propose', unproposed.map(displayIdentifier).join(', ')))
    if (completedPhases.length && !args['confirm-invalidation']) {
      printSyncPlanAudit(changes, diagnostics)
      printPhaseInvalidationEffects(preview, completedPhases.map(item => item.id), added, changedPlanFields.length > 0)
      die(tr('sync-plan requires --confirm-invalidation to invalidate completed phase discussions: {0}; inspect --dry-run first',
        completedPhases.map(item => item.id).join(', ')))
    }
    if (completed.length && !args['confirm-invalidation'])
      die(tr('sync-plan requires --confirm-invalidation to invalidate completed rounds after a description change; inspect --dry-run first'))
    // Migração só persiste após a confirmação; a nova leitura preserva o comportamento dos contratos históricos.
    const migration = migrationStatus(beforeState)
    if (migration.needed && (beforeState.schemaVersion !== STATE_SCHEMA_VERSION || migration.structural) && migration.blockers.length) {
      errorLog('[prumo] Migration deferred: resolve unsafe in-flight planning before starting new work')
      errorLog('[prumo] Migration blockers: ' + migration.blockers.join('; '))
    }
    if (migration.needed && (beforeState.schemaVersion !== STATE_SCHEMA_VERSION || migration.structural) && !migration.blockers.length) {
      migrateState(name, { quiet: true })
      return commands['sync-plan']()
    }
    if (!added.length && !updated.length && !metadataUpdated.length && !removed.length && !planChanged) {
      const hasDiagnostics = diagnostics.blockReasonContradictions.length || diagnostics.newLeaves.length ||
        diagnostics.preDiscussionFunctionalContracts.length
      if (hasDiagnostics || changes.length) {
        emit(name, 'plan_sync_audit', null, {
          added: sanitizeTaskIds(added),
          updated: sanitizeTaskIds(updated),
          metadataUpdated: sanitizeTaskIds(metadataUpdated),
          preserved: sanitizeTaskIds(preserved),
          changes: sanitizeChanges(changes),
          diagnostics: sanitizeDiagnostics(diagnostics),
          tasks: Object.keys(state.tasks).length,
        })
        printSyncPlanAudit(changes, diagnostics)
      }
      if (preserved.length) {
        log('[prumo] ' + tr('no state changes; plan differs for preserved tasks: {0}. Create a follow-up task; do not rewrite completed history.', preserved.map(displayIdentifier).join(', ')))
        printPreservedPlanDifferences(changes, storedSource, source)
      } else log(`[prumo] run "${name}" already matches plan (${Object.keys(state.tasks).length} tasks)`)
      return
    }

    if (args.propose) {
      const legacyTasks = Object.values(state.tasks).filter(task =>
        !['done', 'skipped'].includes(task.state) && (updated.includes(task.id) || added.includes(task.id) || changedPlanFields.length) &&
        !usesCurrentPlanning({ ...state, plan: nextPlan }, task))
      if (legacyTasks.length) die(tr(
        'Contract proposals require current discussion and planning gates; affected legacy tasks: {0}. Run sync-plan --plan <candidate.json> without --propose, then use status or ready to follow the task or phase discussion and planning steps. Existing blocks, authorization and independent review requirements remain in effect.',
        legacyTasks.map(task => displayIdentifier(task.id)).join(', ')))
    }
    // A cópia de segurança é gravada por inteiro ou não é gravada: sem espaço em disco, a cópia anterior e o estado
    // continuam intactos e o aviso traduzido orienta liberar espaço e repetir.
    writeAtomicState(join(runDir(name), 'state.pre-sync.json'), readFileSync(join(runDir(name), 'state.json'), 'utf8'))
    if (removed.length) {
      state.removedTasks ??= Object.create(null)
      for (const id of removed) state.removedTasks[id] = {
        task: beforeState.tasks[id], reason: args.reason.trim(), removedAt: new Date().toISOString(), source,
      }
      for (const id of removed) {
        const phase = beforeState.plan.phases?.find(phase => phase.id === beforeState.tasks[id].phase)
        if (phase && !nextPlan.phases?.some(current => current.id === phase.id)) {
          Object.assign(state.removedTasks[id], { phase, phaseWorkflow: beforeState.phaseWorkflows?.[phase.id] })
          delete state.phaseWorkflows?.[phase.id]
        }
      }
    }
    state.plan = nextPlan
    if (state.plan.planningMode === 'phase') {
      state.phaseWorkflows ??= {}
      for (const phase of state.plan.phases) state.phaseWorkflows[phase.id] ??=
        { id: phase.id, title: phase.title, state: 'pending', discussionAttempts: [], planningAttempts: [], planningHistory: [] }
    }

    const historyTaskIds = new Set([...updated, ...added])
    if (changedPlanFields.length)
      for (const task of Object.values(state.tasks))
        if (!['done', 'skipped'].includes(task.state)) historyTaskIds.add(task.id)
    const historyAt = new Date().toISOString()
    for (const id of historyTaskIds) {
      const task = state.tasks[id]
      const previous = beforeState.tasks[id]
      const taskFields = changes.find(change => change.task === id && change.applied)?.fields.map(change => change.field) ??
        (added.includes(id) ? ['task'] : [])
      task.contractHistory ??= []
      task.contractHistory.push({ at: historyAt, source,
        fields: [...new Set([...taskFields, ...changedPlanFields.map(field => `plan.${field}`)])],
        before: previous ? businessContract(beforeState.plan, previous) : null,
        after: businessContract(state.plan, task) })
      if (task.contractHistory.length > 20) task.contractHistory.splice(0, task.contractHistory.length - 20)
      if (changedPlanFields.length && task.executionAuthorization) {
        task.authorizationHistory ??= []
        task.authorizationHistory.push({ ...task.executionAuthorization, revokedAt: historyAt,
          revokeReason: 'sync-plan changed global plan decisions' })
        delete task.executionAuthorization
      }
    }

    if (state.plan.planningMode === 'phase') {
      const confirmationPhases = new Set()
      if (args.propose) for (const id of historyTaskIds) {
        const task = state.tasks[id]
        confirmationPhases.add(task.phase)
      }
      for (const item of invalidatedWorkflows) {
        if (item.scope === 'phase') confirmationPhases.add(item.id)
        if (item.scope === 'task') {
          const phaseId = state.tasks[item.task].phase
          if (phaseId && state.phaseWorkflows?.[phaseId]) confirmationPhases.add(phaseId)
        }
      }
      for (const phaseId of confirmationPhases) {
        const phase = state.phaseWorkflows[phaseId]
        let targets = phaseTargets(state, phaseId)
        if (!targets.length) targets = phaseMembers(state, phaseId).filter(task =>
          usesCurrentPlanning(state, task) && !['done', 'skipped'].includes(task.state))
        // Uma tarefa individual alterada também precisa de aceite, embora não participe da rodada coletiva.
        for (const task of phaseMembers(state, phaseId)) {
          if (!task.individualPlanning || targets.includes(task) || ['done', 'skipped'].includes(task.state) ||
              !usesCurrentPlanning(state, task)) continue
          if (beforeState.phaseWorkflows?.[phaseId]?.contractConfirmationRequired?.tasks?.includes(task.id) ||
              !beforeState.tasks[task.id] || phasePlanningContext(beforeState, beforeState.tasks[task.id]) !== phasePlanningContext(state, task))
            targets.push(task)
        }
        if (!targets.length) continue
        const pendingConfirmation = beforeState.phaseWorkflows?.[phaseId]?.contractConfirmationRequired
        const outstanding = new Set(pendingConfirmation ? (pendingConfirmation.tasks ?? targets.map(task => task.id)) : [])
        const changedTargets = targets.filter(task => outstanding.has(task.id) || !beforeState.tasks[task.id] ||
          phasePlanningContext(beforeState, beforeState.tasks[task.id]) !== phasePlanningContext(state, task))
        if (!changedTargets.length) continue
        phase.contractConfirmationRequired = { at: historyAt, source,
          ...(args.propose ? { proposed: true } : {}),
          tasks: changedTargets.map(task => task.id),
          invalidated: invalidatedWorkflows.filter(item => item.id === phaseId || item.task &&
            state.tasks[item.task].phase === phaseId) }
      }
    } else {
      const confirmationTasks = new Set(invalidatedWorkflows
        .filter(item => item.scope === 'task' && item.task)
        .map(item => item.task))
      if (args.propose) for (const id of historyTaskIds) confirmationTasks.add(id)
      for (const id of confirmationTasks) {
        const task = state.tasks[id]
        if (!task || ['done', 'skipped'].includes(task.state) || !usesCurrentPlanning(state, task)) continue
        task.contractConfirmationRequired = { at: historyAt, source, task: id,
          ...(args.propose ? { proposed: true } : {}),
          invalidated: invalidatedWorkflows.filter(item => item.scope === 'task' && item.task === id) }
      }
    }
    if (args['complete-audit']) {
      if (!args.propose) die(tr('Audit corrections must be proposed for the normal planning and independent review flow'))
      auditAction(() => completeAuditCorrections(state, beforeState, added, { attempt: args['complete-audit'], confirmedByUser: args['confirmed-by-user'] === true }))
    } else if (unproposed.length && beforeState.securityAudit?.advisory) die(tr('Creating audit corrections requires --complete-audit <attempt> --confirmed-by-user'))
    if (qa) state.qaReview.attempts.at(-1).corrections = { findings: qa.findings.split(','), at: new Date().toISOString(), confirmedByUser: true }
    const previouslyEligible = eligibleDiscussionPhases(beforeState)
    // Removing the last open task closes the graph; a graph that was already closed is not asked retroactively.
    if (!graphClosed(beforeState)) markAuditDecisionIfClosed(state)
    saveState(name, state)
    for (const id of removed) emit(name, 'task_removed', id, { reason: args.reason.trim(), source })
    emit(name, 'plan_sync', null, {
      ...(phaseOrder ? { phaseOrder } : {}),
      ...(qa ? { qaCorrections: { attempt: qa.attempt, findings: qa.findings.split(',') } } : {}),
      added: sanitizeTaskIds(added),
      removed: sanitizeTaskIds(removed),
      updated: sanitizeTaskIds(updated),
      metadataUpdated: sanitizeTaskIds(metadataUpdated),
      preserved: sanitizeTaskIds(preserved),
      changes: sanitizeChanges(changes),
      ...(args.propose ? { proposed: true } : {}),
      diagnostics: sanitizeDiagnostics(diagnostics),
      tasks: Object.keys(state.tasks).length,
      revokedAuthorizationTasks: sanitizeTaskIds(Object.keys(state.tasks).filter(id => beforeState.tasks[id]?.executionAuthorization &&
        !state.tasks[id]?.executionAuthorization)),
    })
    printSyncPlanAudit(changes, diagnostics)
    if (preserved.length) printPreservedPlanDifferences(changes, state.plan.source, source)
    if (removed.length) log('[prumo] ' + tr('Removed tasks: {0}; complete records and identifiers remain preserved in removal history', removed.join(', ')))
    log(
      `[prumo] run "${name}" synced: +${added.length}, updated ${updated.length}, metadata ${metadataUpdated.length}, ` +
        `preserved ${preserved.length}, total ${Object.keys(state.tasks).length}`,
    )
    announceNewlyEligiblePhases(name, previouslyEligible, state, 'sync-plan')
    printDispatchSuggestions(state)
    printSecurityAuditNotice(state)
  },

  brief() {
    const state = loadState(runName())
    const brief = tokens => shellCommand([process.execPath, fileURLToPath(import.meta.url), ...tokens, '--run', state.run])
    if (args.role === 'security') return console.log(JSON.stringify(securityBrief(state, brief), null, 2))
    if (args.role === 'qa') return console.log(JSON.stringify(auditAction(() => qaReviewBrief(state)), null, 2))
    const task = getTask(state, args._[0])
    const proven = provenFinding(state, task), weakness = proven?.finding.cwe && weaknessCard(proven.finding.cwe)
    console.log(JSON.stringify({ ...taskBrief(state, task, args.role, brief, reviewDenominator(task)), ...(proven ? { provenFinding: { ...proven, ...(weakness ? { weakness } : {}) } } : {}) }, null, 2))
  },
  'set-role'() {
    const name = runName(), state = loadState(name)
    const supplied = Object.fromEntries(['model', 'effort'].filter(key => args[key] !== undefined).map(key => [key, args[key]]))
    assertRolePreferences({ [args.role]: supplied })
    const preference = { ...(state.plan.rolePreferences?.[args.role] ?? {}), ...supplied }
    ;(state.rolePreferenceHistory ??= []).push({ role: args.role, before: state.plan.rolePreferences?.[args.role] ?? null, after: preference, at: new Date().toISOString() })
    state.plan.rolePreferences ??= {}
    state.plan.rolePreferences[args.role] = preference
    saveState(name, state)
    emit(name, 'role_preference', null, { role: args.role, preference, requested: true })
  },
  'pause-run'() {
    const name = runName(), state = loadState(name)
    pauseRun(state, args.reason, args.until, new Date().toISOString())
    saveState(name, state); emit(name, 'run_pause', null, state.runPause)
    log('[prumo] Run paused; external harness processes are not interrupted; --until never resumes automatically')
  },
  'resume-run'() {
    const name = runName(), state = loadState(name)
    resumeRun(state, new Date().toISOString())
    saveState(name, state); emit(name, 'run_resume', null, { at: state.runPause.endedAt })
    log('[prumo] Run resumed explicitly; new dispatches use current limits')
    printDispatchSuggestions(state)
  },
  'report-usage'() {
    if (args.role === 'security') die(tr('security usage is run-level and not supported by report-usage'))
    const name = runName(), state = loadState(name), task = getTask(state, args._[0])
    if (!agentRoles.includes(args.role) || !args.receipt?.trim() || args.receipt.length > 128) die('report-usage requires role and a bounded receipt id')
    const attemptNumber = args.attempt === undefined ? (args.role === 'execution' || args.role === 'review' ? task.attempts.length : task[`${args.role}Attempts`]?.length ?? 0) : positiveIndex(args.attempt, 'report-usage --attempt')
    const owner = args.role === 'execution' || args.role === 'review' ? task.attempts[attemptNumber - 1] : task[`${args.role}Attempts`]?.[attemptNumber - 1]
    const phaseId = args.phase ?? task.phase
    const workers = Object.entries(state.phaseWorkflows ?? {}).filter(([id]) => !phaseId || id === phaseId).flatMap(([id, phase]) => (phase[`${args.role}Attempts`] ?? []).filter(round => round.n === attemptNumber && (Object.hasOwn(round.workers ?? {}, task.id) || !round.workers && round.targets?.includes(task.id))).map(round => ({ phase: id, worker: round.workers?.[task.id] ?? round })))
    if (!owner && workers.length > 1) die('More than one recorded phase worker matches; select --phase explicitly')
    const target = args.phase === undefined ? owner ?? workers[0]?.worker : workers[0]?.worker
    if (!target || args.role === 'review' && !target.reviewStartedAt || args.role === 'execution' && target.kind === 'review-only') die('No recorded attempt/worker for the selected role')
    const counts = {}
    for (const key of ['tokens', 'tools']) if (args[key] !== undefined) {
      const value = Number(args[key])
      if (!/^\d+$/.test(args[key]) || !Number.isSafeInteger(value)) die('Reported usage must be nonnegative safe integers')
      counts[key] = value
    }
    if (!Object.keys(counts).length) die('report-usage requires tokens or tools')
    const value = { task: task.id, role: args.role, attempt: attemptNumber, receipt: args.receipt, ...counts, selfReported: true }
    const previous = (target.usageReports ?? []).find(item => item.receipt === args.receipt && item.role === args.role)
    if (previous) { if (JSON.stringify(previous) !== JSON.stringify(value)) die('Receipt already recorded with different values'); return log('[prumo] Usage receipt already recorded; totals unchanged') }
    ;(target.usageReports ??= []).push(value)
    const totals = reportedUsageTotals(state)
    saveState(name, state); emit(name, 'reported_usage', task.id, value)
    log('[prumo] Reported tokens/tools (not measured): ' + JSON.stringify(totals))
  },
  'verify-provenance'() {
    const state = loadState(runName()), task = getTask(state, args._[0])
    if (!task.numericProvenance) die('No numeric provenance contract is recorded; approve the manifest and sources before explicitly verifying a numeric summary')
    console.log(JSON.stringify(verifyNumericProvenance(task, state.plan.cwd)))
  },

  'show-contract'() {
    const id = args._[0] ?? die('show-contract <task> [--diff]')
    const name = runName(), state = loadState(name)
    const task = getTask(state, id)
    const history = task.contractHistory?.at(-1)
    const drift = contractDrift(state)
    let before, after, fields = [], source = state.plan.source ?? null, changedAt
    let approvedPlan = null
    if (state.plan.source && existsSync(state.plan.source)) {
      try { approvedPlan = JSON.parse(readFileSync(state.plan.source, 'utf8')) } catch { /* exibe o último contrato persistido abaixo */ }
    }
    const liveTaskDrift = drift.tasks.find(item => item.task === id)
    const hasLiveDrift = drift.available && (liveTaskDrift || drift.planFields.length)
    if (hasLiveDrift && approvedPlan) {
      const approvedTask = approvedPlan.tasks?.find(item => item.id === id)
      before = businessContract(state.plan, task)
      after = approvedTask ? businessContract(approvedPlan, approvedTask) : null
      fields = [...(liveTaskDrift?.fields ?? []), ...drift.planFields.map(field => `plan.${field}`)]
    } else if (history) {
      ({ before, after, fields, source, at: changedAt } = history)
    } else {
      before = businessContract(state.plan, task)
      after = before
    }
    const select = value => {
      if (!args.diff || !fields.length || !value) return value
      if (fields.includes('task')) return value
      const planFields = new Set(fields.filter(field => field.startsWith('plan.')).map(field => field.slice(5)))
      const taskFields = new Set(fields.filter(field => !field.startsWith('plan.')))
      return {
        plan: Object.fromEntries(Object.entries(value.plan ?? {}).filter(([field]) => planFields.has(field))),
        task: Object.fromEntries(Object.entries(value.task ?? {}).filter(([field]) => taskFields.has(field))),
      }
    }
    const display = Object.fromEntries(['label', 'summary', 'validationSummary', 'timeCondition'].filter(field => task[field] !== undefined).map(field => [field, task[field]]))
    const phase = Object.hasOwn(state.phaseWorkflows ?? {}, task.phase) ? state.phaseWorkflows[task.phase] : null
    console.log(JSON.stringify({ task: id, run: name, statePath: join(runDir(name), 'state.json'),
      phaseContext: phase ? { phase: task.phase, discovery: phase.discovery ?? null } : null,
      source, ...(changedAt ? { changedAt } : {}),
      ...(args.full ? { validationChecks: validationContract(task).steps.map((step, index) => ({
        check: index + 1, kind: step.kind ?? 'static', run: step.run, timeoutMs: step.timeoutMs ?? 600000,
      })) } : {}),
      display, displayNote: tr(Object.values(display).some(value => typeof value === 'string' && value.trim())
        ? 'Display metadata is separate from the contract and does not change its digest'
        : 'No display metadata recorded; this does not mean the contract is empty'),
      reviewCriteria: numberedReviewCriteria(task), diff: args.diff === true, fields, before: select(before), after: select(after),
      notes: task.notes ?? [],
      decisions: task.taskPlan?.decisions ?? [],
      questionResolutions: (state.questionResolutions ?? []).filter(item => item.byTask === id || item.questionRef?.startsWith(`${id}:plan:`)),
      contextNote: tr('Notes and later decisions may differ from this contract; inspect them before replanning. They do not amend or approve the contract automatically'),
      ...(args.full ? { contractDigest: phasePlanningContext(state, task), contract: planTaskFromState(task) } : {}) }, null, 2))
  },

  'show-check'() {
    const id = args._[0] ?? die('show-check <task> --check <index> --attempt <number>')
    const name = runName()
    const task = getTask(loadState(name), id)
    const latest = task.attempts?.at(-1)?.n ?? task.attempts?.length ?? 0
    const receipts = [...new Map((task.validations ?? []).map(item => [item.attempt, item])).values()]
    const options = receipts.map(item => ({ attempt: item.attempt, checks: (item.checks ?? []).map((check, index) => ({ index: index + 1, run: check.run, command: shellCommand([process.execPath, fileURLToPath(import.meta.url), 'show-check', id, '--attempt', item.attempt, '--check', index + 1, '--run', name]) })) }))
    if (args.check === undefined) {
      const selected = args.attempt === undefined ? null : positiveIndex(args.attempt, 'show-check --attempt', options)
      console.log(JSON.stringify({ task: id, latestAttempt: latest, attempts: selected === null ? options : options.filter(item => item.attempt === selected), note: 'No receipt for the current attempt means no stored check; older validation is never selected implicitly.' }, null, 2))
      if (selected !== null && !options.some(item => item.attempt === selected)) die('No stored checks for this attempt; available: ' + options.map(item => item.attempt).join(', '))
      return
    }
    const checkNumber = positiveIndex(args.check, 'show-check --check', options)
    const attemptNumber = args.attempt === undefined ? latest : positiveIndex(args.attempt, 'show-check --attempt', options)
    const receipt = receipts.find(item => item.attempt === attemptNumber)
    if (!receipt?.checks?.[checkNumber - 1]) die(`${id} has no stored check ${checkNumber} for attempt ${attemptNumber}; available: ` + JSON.stringify(options))
    const check = receipt.checks[checkNumber - 1]
    const reused = Boolean(check.reusedAt)
    log(`[prumo] ${id} check ${checkNumber}/${receipt.checks.length} from attempt ${attemptNumber} (${receipt.by ?? 'unknown'}; reused ${tr(reused ? 'yes' : 'no')})`)
    console.log(tr('run: {0}', check.run ?? '(not recorded)'))
    console.log(tr('cwd: {0}', check.cwd ?? '(not recorded)'))
    console.log(tr('exit code: {0}', check.exitCode ?? '(not recorded)'))
    if (check.error) console.log(tr('error: {0}', check.error))
    if (check.signal) console.log(tr('signal: {0}', check.signal))
    const stdout = typeof check.stdout === 'string' ? check.stdout : ''
    const stderr = typeof check.stderr === 'string' ? check.stderr : ''
    log('--- stdout ---')
    if (stdout) { process.stdout.write(stdout); if (!stdout.endsWith('\n')) process.stdout.write('\n') }
    else log('(empty)')
    log('--- stderr ---')
    if (stderr) { process.stdout.write(stderr); if (!stderr.endsWith('\n')) process.stdout.write('\n') }
    else log('(empty)')
  },

  runs() {
    if (!existsSync(GRAPH_DIR)) return log('(no runs)')
    for (const entry of readdirSync(GRAPH_DIR, { withFileTypes: true })) {
      const d = entry.name
      if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(d)) continue
      /* Verificado, não capturado: `loadState` responde a um state.json ausente com `die()`, que
         encerra o processo — portanto um `try/catch` ao redor dele nunca pode ser executado. `plans/` fica
         neste diretório e não é uma execução; o mesmo vale para qualquer outra coisa que uma pessoa deixe aqui. */
      if (!existsSync(join(GRAPH_DIR, d, 'state.json'))) continue
      try {
        const s = loadState(d)
        if (Number(s?.schemaVersion) > STATE_SCHEMA_VERSION) throw new Error('newer schema; update Prumo before opening it')
        const p = progress(s)
        const migration = migrationStatus(s)
        log(migration.schemaNeeded ? `${d}  ${p.done}/${p.total} done  (updated ${s.updatedAt})  [migration required]` : `${d}  ${p.done}/${p.total} done  (updated ${s.updatedAt})`)
      } catch (error) {
        errorLog(`[prumo] WARNING: could not inspect run ${d}: ${error.message}`)
      }
    }
  },

  authorize() {
    const name = runName()
    if (args['confirmed-by-user'] !== true)
      die('authorize requires --confirmed-by-user after the user accepts this execution scope')
    const state = loadState(name)
    const scope = args.scope ?? die('authorize needs --scope run|phase:<phase>|tasks:<task,...>')
    const mode = args.mode ?? 'auto'
    if (!['auto', 'manual'].includes(mode)) die('authorize --mode must be auto or manual')
    const channel = args.channel ?? 'cli'
    if (typeof channel !== 'string' || !channel.trim()) die('authorize --channel must be nonempty')
    const taskIds = authorizeScope(state, scope)
    if (!taskIds.length) die(`authorization scope "${scope}" contains no tasks`)
    const authorization = { authorizationId: randomUUID(), scope, taskIds, mode, confirmedByUser: true,
      at: new Date().toISOString(), channel: channel.trim() }
    state.authorizations ??= []
    state.authorizations.push(authorization)
    for (const id of taskIds) state.tasks[id].executionAuthorization = {
      authorizationId: authorization.authorizationId, scope, mode, confirmedByUser: true,
      at: authorization.at, channel: authorization.channel,
    }
    saveState(name, state)
    emit(name, 'run_authorized', null, { scope, mode, confirmedByUser: true, at: authorization.at,
      channel: authorization.channel, tasks: taskIds })
    log('[prumo] ' + tr('authorized {0} task(s) for {1} mode ({2}) via {3}', taskIds.length, mode, scope, authorization.channel))
    printSharedValidationWarnings(state, derive(state))
    printDispatchSuggestions(state)
  },

  'answer-question'() {
    const name = runName()
    const ref = args._[0]
    if (!ref || typeof args.answer !== 'string' || !args.answer.trim())
      die(tr('answer-question needs a question reference and a nonempty --answer'))
    if (args['confirmed-by-user'] !== true)
      die(tr('answer-question requires --confirmed-by-user to record the user answer'))
    const state = loadState(name)
    const item = openQuestionRecords(state).find(question => question.ref === ref)
    if (!item) die(tr('decision references unknown open question {0}', ref))
    if (item.question.answer || questionResolutionMap(state).has(ref))
      die(tr('open question {0} was already resolved', ref))
    if (item.decideBy !== 'user-now')
      die(tr('open question {0} is not a user-now question; resolve it in discussion or planning decisions', ref))
    recordQuestionResolutions(state, [ref], [{ resolvesQuestion: ref, question: item.question.question, answer: args.answer }])
    const resolution = state.questionResolutions.at(-1)
    resolution.confirmedByUser = true
    saveState(name, state)
    emit(name, 'question_answered', item.sourceTask, resolution)
    log('[prumo] ' + tr('User answer recorded for question {0}', ref))
  },

  'set-agent-limit'() {
    const { max, actor } = agentLimitChange()
    const name = runName(), state = loadState(name), previous = state.plan.maxAgents ?? null
    state.plan.maxAgents = max
    const change = { previous, maxAgents: max, actor: actor.trim(), at: new Date().toISOString() }
    state.agentLimitHistory ??= []
    state.agentLimitHistory.push(change)
    saveState(name, state)
    emit(name, 'agent_limit_changed', null, change)
    if (args.default) savePersonalAgentLimit(max)
    log('[prumo] ' + tr('Agent limit updated: {0}; {1} in use', max, occupancy(state).busy.length))
  },

  async status() {
    const name = runName()
    const state = loadState(name)
    printPlanningRecoveryWarnings(state)
    await printEngineIdentity()
    const d = derive(state)
    log(tr('Tasks (id | phase | state | summary)'))
    for (const task of Object.values(d)) {
      const summary = typeof task.summary === 'string' ? task.summary.replace(/\s+/gu, ' ').trim() : ''
      const characters = Array.from(summary)
      const short = (characters.length > 160 ? characters.slice(0, 160).join('') + '…' : summary).replace(/\|/g, '\\|')
      console.log(`  | ${displayIdentifier(task.id)} | ${displayIdentifier(task.phase ?? '-')} | ${taskStateLabel(task.effective)} | ${short || '-'}`)
    }
    log(tr('Use show-contract <task> --full for notes, graph for validation records, and show-check <task> for stored checks'))
    if (state.runPause && !state.runPause.endedAt) log('[prumo] RUN PAUSED: ' + JSON.stringify(state.runPause))
    log('[prumo] model preferences (requested; not verified): ' + JSON.stringify(state.plan.rolePreferences ?? {}))
    log('[prumo] reported tokens/tools (not measured): ' + JSON.stringify(reportedUsageTotals(state)))
    if (args.verbose) for (const item of dispatchOwners(state)) if (item.owner.modelDispatches?.length && item.role !== 'review') log('[prumo] ' + item.key + ' dispatches (reported): ' + JSON.stringify(item.owner.modelDispatches))
    printContractDriftWarnings(state)
    printPendingContractConfirmations(state)
    printPlanningRoundProgress(state)
    printQuestionStatus(state)
    printSecurityAuditNotice(state)
    printSecurityAuditGate(state)
    const p = progress(state)
    const actions = suggestedActionsByTask(state)
    const scoped = runHasAuthorizationScope(state)
    log(`run: ${name}  plan: ${state.plan.name}  ${p.done}/${p.total} done`)
    log(`states: ${JSON.stringify(p.by)}`)
    printPlanSyncHistory(name, state)
    const countGateSkips = field => new Set([
      ...Object.values(state.phaseWorkflows ?? {}).flatMap(phase => phase[field] ?? []),
      ...Object.values(state.tasks).flatMap(task => task[field] ?? []),
    ].map(decision => decision.decisionId).filter(Boolean)).size
    log(`${tr('Discussion skipped')}: ${countGateSkips('discussionSkips')}  ${tr('Planning skipped')}: ${countGateSkips('planningSkips')}`)
    const width = Math.max(...Object.values(d).map((t) => t.id.length))
    const row = (t) => {
      const phasePlanner = t.effective === 'planning' && t.state !== 'planning' ? t.activeAgent : null
      const agent = t.effective === 'discussing' ? `  @${t.activeAgent ?? t.agent ?? tr('orchestrator')} (${tr('discussing')})` :
        t.state === 'planning' ? `  @${t.planner} (${tr('planning')})` :
        phasePlanner ? `  @${phasePlanner} (${tr('planning')})` :
        t.state === 'reviewing' ? `  @${t.reviewer} (review)` : t.agent ? `  @${t.agent}` : ''
      const attempts = t.attempts.length > 1 ? `  (attempt ${t.attempts.length})` : ''
      const wait = t.effective === 'waiting' ? `  ← ${(t.planningBlockedBy ?? t.blockedBy).join(',')}` : ''
      const manual = t.manualInspectionPending ? `  [${tr('Manual inspection pending')}]` : ''
      const digest = t.taskPlan?.digest ?? t.attempts.at(-1)?.planDigest
      const plan = digest ? `  ${tr('Plan {0}', digest.slice(0, 4))}` : ''
      const auth = t.executionAuthorization ? `  [${tr('authorized')} ${t.executionAuthorization.mode}]` :
        ['done', 'skipped'].includes(t.state) ? '' : `  [${tr(scoped ? 'authorization required' : 'no authorization scope recorded')}]`
      const review = t.attempts.at(-1)?.reviewProgress
      let reviewLabel = ''
      if (t.state === 'reviewing') {
        const denominator = reviewDenominator(t)
        if (denominator) {
          let stale = !review || review.agent !== t.reviewer || review.total !== denominator.total ||
            review.basis !== denominator.basis || review.contractRevision !== (t.contractRevision ?? 0) ||
            review.scopeRevision !== (t.scopeRevision ?? 0)
          try { stale ||= !reviewDeliveryMatches(review, checkDelivery(state, t, state.plan.cwd)) } catch { stale = true }
          reviewLabel = '  [' + tr('review criteria reported: {0}/{1}; {2}', review?.traversed ?? 0, denominator.total,
            tr(stale ? 'stale; report the current delivery again' : 'not proof of inspection')) + ']'
        } else reviewLabel = '  [' + tr('review criteria reported: unknown; no structured criteria') + ']'
      }
      const action = actions.get(t.id) ?? ''
      const block = blockedTaskNotice(state, t)
      const rejected = isReviewRejected(t) ? `  [${reviewRejectionNotice(t)}]` : ''
      const timing = t.timeCondition && !['done', 'skipped'].includes(t.state) ? `  [${tr('time condition')}: ${t.timeCondition}]` : ''
      if (t.currentStageSkips.length) log('[prumo] ' + tr('Stages dispensed by user: {0}',
        [...new Set(t.currentStageSkips.flatMap(choice => choice.stages))].map(stage => tr(stage + ' stage')).join(', ')))
      if (t.completionDecision?.by === 'user') log('[prumo] ' + tr('{0} completed by user decision; dispensed stages are not validation evidence', t.id))
      console.log(`  ${t.id.padEnd(width)}${t.previousTaskId ? ` (${t.previousTaskId} → ${t.id})` : ''}  ${taskStateLabel(t.effective).padEnd(8)}${agent}${attempts}${wait}${manual}${plan}${auth}${reviewLabel}${rejected}${timing}${block ? `  [${block}]` : ''}${action ? `  → ${action}` : ''}`)
    }
    for (const phase of state.plan.phases) {
      console.log(`\n${phase.id} — ${phase.title}`)
      const workflow = state.phaseWorkflows?.[phase.id]
      const discussion = workflow?.discussionAttempts?.at(-1)
      const planning = workflow?.planningAttempts?.at(-1)
      const decision = workflow && currentPhaseDiscussionDecision(state, workflow)
      if (decision?.kind === 'skipped') log('[prumo] ' + tr('phase {0} discussion {1}: {2}', phase.id, decision.id, tr('current')))
      if (discussion) {
        const targets = (discussion.contextTargets ?? discussion.targets ?? []).map(id => state.tasks[id]).filter(Boolean)
        const current = !workflow.contractConfirmationRequired && discussion.context === phaseContext(state, phase.id, targets) &&
          (!discussion.endedAt || decision?.id === discussion.roundId)
        log('[prumo] ' + tr('phase {0} discussion {1}: {2}', phase.id, discussion.roundId, phaseRoundStatus(state, discussion, targets, current)))
      }
      if (planning) {
        const targets = (planning.contextTargets ?? planning.targets ?? []).map(id => state.tasks[id]).filter(Boolean)
        const current = Boolean(currentPhasePlanning(state, workflow, planning) || (decision && planning.result === 'planned' &&
          decision.id === planning.discussionRoundId && decision.digest === (planning.discussionDigest ?? planning.discoveryDigest) &&
          planning.context === phaseContext(state, phase.id, decision.targets.map(id => state.tasks[id]))))
        log('[prumo] ' + tr('phase {0} planning round {1}: {2}', phase.id, planning.n, phaseRoundStatus(state, planning, targets, current)))
      }
      Object.values(d).filter((t) => t.phase === phase.id).forEach(row)
    }
    /* phases é OPCIONAL em um plano — tarefas sem fase (ou com uma entrada que não nomeia fase)
       ainda precisam ser listadas, ou status ocultará silenciosamente parte da execução. */
    const known = new Set(state.plan.phases.map((p) => p.id))
    const orphans = Object.values(d).filter((t) => !known.has(t.phase))
    if (orphans.length) {
      log(`\n(no phase)`)
      orphans.forEach(row)
    }
    log('[prumo] ' + tr('{0} execution slot(s) available', executionSlots(state)))
  },

  ready() {
    const state = loadState(runName())
    printPlanningRecoveryWarnings(state)
    if (state.runPause && !state.runPause.endedAt) return log('[prumo] RUN PAUSED: ' + JSON.stringify(state.runPause) + '; resume-run explicitly')
    printContractDriftWarnings(state)
    printPendingContractConfirmations(state)
    printPlanningRoundProgress(state)
    printQuestionStatus(state)
    printSecurityAuditNotice(state)
    const d = derive(state)
    printSharedValidationWarnings(state, d)
    const occ = occupancy(state)
    const list = Object.values(d).filter((t) => ['ready_for_discussion', 'ready_to_plan', 'ready', 'ready_for_review'].includes(t.effective))
    const slots = executionSlots(state)
    const actions = suggestedActionsByTask(state)
    const scoped = runHasAuthorizationScope(state)
    for (const t of list) {
      const auth = t.executionAuthorization ? tr('authorized {0}', t.executionAuthorization.mode) :
        tr(scoped ? 'authorization required' : 'no authorization scope recorded')
      const action = actions.get(t.id)
      const timing = t.timeCondition ? `  [${tr('time condition')}: ${t.timeCondition}]` : ''
      console.log(`${t.id}  ${t.title}  [${tr(t.effective)} · ${auth}]${timing}  → ${action}`)
      if (action?.startsWith(`start ${t.id} `))
        log('[prumo] ' + tr('run before dispatch: node "{0}" {1} --run "{2}"', fileURLToPath(import.meta.url), action, state.run))
    }
    // Uma pausa interna com plano atual só aguarda o unblock; sem esta linha a tarefa some da lista de próximas ações.
    for (const task of Object.values(state.tasks))
      if (task.state === 'blocked' && !isExternalBlock(task) && task.planningRequired && hasCurrentTaskScope(state, task))
        log(`[prumo] ${task.id}: ${blockedTaskNotice(state, task)}`)
    log(
      `\n[prumo] ${occ.executors.length}/${occ.maxExec} executors, ${occ.reviewers.length} in review ` +
        `(cap ${occ.cap}) — dispatch at most ${slots} now`,
    )
    log(`[prumo] ${occ.planners.length} in planning — ${Math.max(0, occ.cap - occ.busy.length)} agent slots available for planning`)
    if (occ.reviewers.length) log(`[prumo] awaiting review: ${occ.reviewers.map((t) => `${t.id} @${t.reviewer}`).join(', ')}`)
    for (const task of occ.reviewers.filter(isReviewRejected)) log('[prumo] ' + reviewRejectionNotice(task))
    if (list.some(task => task.effective === 'ready'))
      log('[prumo] ' + tr('Register start successfully before dispatching an executor. If start fails, do not dispatch. Mark activity-start when work begins and activity-stop before waiting or finishing.'))
  },

  graph() {
    const state = loadState(runName())
    console.log(JSON.stringify({ ...state, derived: derive(state), progress: progress(state), qaReviewView: qaReviewView(state) }, null, 2))
  },

  'begin-phase-discussion'() {
    const name = runName()
    const phaseId = args._[0] ?? die('begin-phase-discussion <phase> [--adopt-legacy]')
    const state = loadState(name)
    if (!(state.plan.phases ?? []).some(phase => phase.id === phaseId)) die(`unknown phase "${phaseId}"`)
    assertPhasePlanningOrder(state, phaseId)
    printQuestionsForTarget(state, null, phaseId)
    const members = phaseMembers(state, phaseId)
    const needsLegacyAdoption = state.plan.planningMode !== 'phase' ||
      (state.legacyPhaseAdoption && !state.phaseWorkflows?.[phaseId]?.adoptedLegacy)
    if (needsLegacyAdoption) {
      if (args['adopt-legacy'] !== true)
        die(state.plan.planningMode === 'phase' ? `${phaseId} is not adopted yet; use --adopt-legacy to opt in this phase` :
          'legacy run uses task planning; use --adopt-legacy to opt in this phase')
      const legacyMembers = members.filter(task => !['done', 'skipped'].includes(task.state))
      const openTaskFlows = Object.values(state.tasks).filter(task =>
        task.discussionAttempts?.some(round => !round.endedAt) || task.planningAttempts?.some(round => !round.endedAt))
      if (openTaskFlows.length)
        die('phase legacy adoption is unsafe with open task discussion or planning for: ' + openTaskFlows.map(task => task.id).join(', '))
      const unsafe = legacyMembers.filter(task =>
        (!['pending', 'failed'].includes(task.state) || task.attempts?.length ||
          task.discussionAttempts?.some(round => !round.endedAt) || task.planningAttempts?.some(round => !round.endedAt)))
      if (unsafe.length) die('phase legacy adoption is unsafe for: ' + unsafe.map(task => task.id).join(', '))
      if (state.plan.planningMode !== 'phase') {
        state.plan.planningMode = 'phase'
        state.legacyPhaseAdoption = true
        state.phaseWorkflows = Object.fromEntries(state.plan.phases.map(phase => [phase.id,
          { id: phase.id, title: phase.title, state: 'pending', discussionAttempts: [], planningAttempts: [], planningHistory: [] }]))
      }
      for (const task of legacyMembers) {
        task.discussionRequired = true
        task.discoveryRequired = true
        task.planningRequired = true
        task.planningHistory ??= []
      }
      state.phaseWorkflows[phaseId].adoptedLegacy = true
    }
    const phase = getPhase(state, phaseId)
    if (!phaseMembers(state, phaseId).length) die(`phase "${phaseId}" has no tasks`)
    const discussion = phase.discussionAttempts.at(-1)
    const discussionTargets = discussion?.targets?.map(id => state.tasks[id]).filter(Boolean) ?? []
    const currentDiscussionTargets = phaseDiscussionTargets(state, phaseId, discussion)
    const discussionTargetIds = [...(discussion?.targets ?? [])].sort()
    const currentDiscussionTargetIds = currentDiscussionTargets.map(task => task.id).sort()
    const staleDiscussion = phase.state === 'discussing' && discussion && !discussion.endedAt &&
      (discussionTargets.length !== discussion.targets.length ||
        JSON.stringify(discussionTargetIds) !== JSON.stringify(currentDiscussionTargetIds) ||
        discussion.context !== phaseContext(state, phaseId, discussionTargets))
    if (phase.state === 'discussing' && discussion && !discussion.endedAt && !staleDiscussion) {
      log('[prumo] ' + tr('{0} already has an open discussion round; showing its recorded context without changes', phaseId))
      log(JSON.stringify({ phaseId, roundId: discussion.roundId, nonce: discussion.nonce,
        confirmsContract: discussion.confirmsContract ?? [] }, null, 2))
      logPhaseWorkers(phaseId, discussion)
      return
    }
    const superseded = []
    if (staleDiscussion) {
      const cause = staleReason(name, discussion, phaseContextSnapshot(state, currentDiscussionTargets),
        phaseContext(state, phaseId, currentDiscussionTargets))
      Object.assign(discussion, { endedAt: new Date().toISOString(), result: 'superseded', cause })
      superseded.push({ workflow: 'discussion', roundId: discussion.roundId, cause })
    }
    const planning = phase.planningAttempts.at(-1)
    const stalePlanning = phase.state === 'planning' && planning && !currentPhasePlanning(state, phase, planning)
    if (phase.state === 'planning' && !stalePlanning) die(`${phaseId} is currently planning`)
    if (stalePlanning) {
      const planningTargets = (planning.contextTargets ?? planning.targets ?? []).map(id => state.tasks[id]).filter(Boolean)
      const cause = staleReason(name, planning, phaseContextSnapshot(state, planningTargets),
        phaseContext(state, phaseId, planningTargets))
      Object.assign(planning, { endedAt: new Date().toISOString(), result: 'superseded', cause })
      superseded.push({ workflow: 'planning', round: planning.n, cause })
      phase.planner = null
    }
    logExcludedTasks(state, phaseId)
    let targets = phaseTargets(state, phaseId)
    const targetsFallback = targets.length === 0
    if (targetsFallback) targets = phaseMembers(state, phaseId).filter(task =>
      usesCurrentPlanning(state, task) && !['done', 'skipped'].includes(task.state) && !isExternalBlock(task) && !task.individualPlanning)
    if (!targets.length) die(`${phaseId} has no nonterminal tasks to discuss`)
    assertPhaseTargetsPaused(targets)
    if (occupancy(state).busy.length >= occupancy(state).cap) die(`${occupancy(state).busy.length} agents busy (cap ${occupancy(state).cap})`)
    const requiresContractConfirmation = Boolean(phase.contractConfirmationRequired)
    const round = { roundId: randomUUID(), nonce: randomUUID(), startedAt: new Date().toISOString(),
      activityTiming: 'explicit', activityIntervals: [],
      targets: targets.map(task => task.id), context: phaseContext(state, phaseId, targets),
      contextSnapshot: phaseContextSnapshot(state, targets),
      assignments: phaseAssignments(targets, args.agent, 'orchestrator'), queuedTargets: targets.map(task => task.id), workers: {},
      ...(targetsFallback ? { targetsFallback: true } : {}),
      ...(requiresContractConfirmation ? { requiresContractConfirmation: true,
        confirmsContract: phaseContractDigests(state, targets.filter(task =>
          !phase.contractConfirmationRequired.tasks || phase.contractConfirmationRequired.tasks.includes(task.id))) } : {}) }
    activatePhaseWorkers(state, round, 'discussion')
    phase.discussionAttempts.push(round)
    phase.state = 'discussing'
    saveState(name, state)
    emit(name, 'phase_discussion', null, { phase: phaseId, roundId: round.roundId, members: round.targets,
      ...(superseded.length ? { superseded } : {}),
      ...(requiresContractConfirmation ? { requiresContractConfirmation: true,
        confirmsContract: round.confirmsContract } : {}),
      ...(args['adopt-legacy'] === true ? { adoptedLegacy: true } : {}) })
    log(`[prumo] ${phaseId} discussing ${round.targets.length} task(s) (round ${round.roundId}, nonce ${round.nonce})`)
    log('[prumo] ' + tr('discussion targets: {0}', round.targets.join(', ')))
    logPhaseWorkers(phaseId, round)
    logSupersededRounds(phaseId, superseded)
    if (requiresContractConfirmation) {
      log('[prumo] ' + tr('contract confirmation required: inspect each task with show-contract, then ask the user to confirm the displayed contracts'))
      log('[prumo] ' + tr('include this exact current task digest list in an answered discovery question:'))
      log(JSON.stringify({ confirmsContract: round.confirmsContract }, null, 2))
    }
    log('[prumo] discussion guard: inspect local context and resolve decisions only; planner researches how, executor delivers every task')
  },

  'skip-phase-discussion'() {
    const name = runName()
    const phaseId = args._[0] ?? die('skip-phase-discussion <phase> --reason <text> --confirmed-by-user')
    const state = loadState(name)
    if (state.plan.planningMode !== 'phase') die('this run uses task planning; use skip-discussion')
    assertPhasePlanningOrder(state, phaseId)
    const phase = getPhase(state, phaseId)
    if (phase.contractConfirmationRequired)
      die(`${phaseId} requires a fresh answered contract confirmation; begin-phase-discussion and ask the user before skipping discussion`)
    if (['discussing', 'planning'].includes(phase.state))
      die(`${phaseId} has active ${phase.state}; finish or block it before changing the gate decision`)
    const targets = phaseTargets(state, phaseId)
    if (!targets.length) die(`${phaseId} has no task requiring a discussion decision`)
    const decision = { ...explicitSkipDecision('skip-phase-discussion'), targets: targets.map(task => task.id),
      context: phaseContext(state, phaseId, targets), contextSnapshot: phaseContextSnapshot(state, targets) }
    phase.discussionSkips ??= []
    phase.discussionSkips.push(decision)
    phase.state = 'pending'
    saveState(name, state)
    emit(name, 'phase_discussion_skipped', null, { phase: phaseId, decisionId: decision.decisionId,
      reason: decision.reason, confirmedByUser: true, members: decision.targets })
    log(`[prumo] ${phaseId} discussion skipped by explicit user choice; ready for the planning decision (${targets.length} task(s): ${targets.map(task => task.id).join(", ")})`)
  },

  'finish-phase-discussion'() {
    const name = runName()
    const phaseId = args._[0] ?? die('finish-phase-discussion <phase> --context <discovery.json>')
    if (typeof args.context !== 'string' || !args.context.trim()) die('finish-phase-discussion needs --context <discovery.json>')
    const state = loadState(name), phase = getPhase(state, phaseId), round = phase.discussionAttempts.at(-1)
    if (phase.state !== 'discussing' || !round || round.endedAt) die(`${phaseId} has no open discussion round`)
    const currentTargets = phaseDiscussionTargets(state, phaseId, round)
    const currentContext = phaseContext(state, phaseId, currentTargets)
    const targetCoverageCurrent = JSON.stringify([...round.targets].sort()) ===
      JSON.stringify(currentTargets.map(task => task.id).sort())
    if (round.context !== currentContext || !targetCoverageCurrent)
      die(tr('{0} discussion is stale: {1} — begin a fresh phase discussion', phaseId,
        staleReason(name, round, phaseContextSnapshot(state, currentTargets), currentContext)))
    let discovery, digest
    try {
      discovery = JSON.parse(readFileSync(resolve(args.context), 'utf8'))
      assertDiscovery(discovery)
      assertDiscussionBoundary(discovery, round.activeTargets ?? round.targets, { queuedTargets: round.queuedTargets ?? [], acceptPremature: args['accept-premature-work'] === true })
      if (discovery.roundId !== round.roundId || discovery.nonce !== round.nonce)
        throw new Error('discovery roundId and nonce must match the current phase discussion')
      if (!discovery.questions.some(question => question.roundId === round.roundId))
        throw new Error('discovery needs a fresh answered question bound to the current phase discussion roundId')
      if (round.requiresContractConfirmation) {
        const expected = round.confirmsContract ?? []
        const confirmed = discovery.questions.some(question => {
          if (question.roundId !== round.roundId || !Array.isArray(question.confirmsContract)) return false
          const actual = question.confirmsContract.map(item => ({ task: item?.task, digest: item?.digest }))
            .sort((left, right) => String(left.task).localeCompare(String(right.task)))
          return JSON.stringify(actual) === JSON.stringify(expected)
        })
        if (!confirmed)
          throw new Error(tr('discovery needs an answered question with confirmsContract matching every current task and digest'))
      }
      round.questionRefs = validateQuestionResolutions(state, discovery.decisions)
      digest = discoveryDigest(discovery)
    } catch (error) { die(error.message) }
    if (round.workers) {
      round.discoveries ??= []
      round.discoveries.push(discovery)
      finishPhaseWorkers(round, new Date().toISOString())
      if (round.queuedTargets.length) {
        activatePhaseWorkers(state, round, 'discussion')
        saveState(name, state)
        emit(name, 'phase_discussion_batch', null, { phase: phaseId, active: round.activeTargets, queued: round.queuedTargets })
        logPhaseWorkers(phaseId, round)
        return
      }
      const pieces = round.discoveries
      discovery = { ...discovery, research: pieces.flatMap(piece => piece.research), questions: pieces.flatMap(piece => piece.questions),
        decisions: pieces.flatMap(piece => piece.decisions), deferred: pieces.flatMap(piece => piece.deferred),
        executionBoundary: { deferredToExecutor: [...new Set(pieces.flatMap(piece => piece.executionBoundary.deferredToExecutor))].filter(id => round.targets.includes(id)),
          prematureTaskWork: pieces.flatMap(piece => piece.executionBoundary.prematureTaskWork) } }
      round.questionRefs = validateQuestionResolutions(state, discovery.decisions)
      digest = discoveryDigest(discovery)
    }
    assertPhaseQuestionResolutions(state, phaseId, discovery.decisions)
    const fields = ['research', 'questions', 'coverage', 'decisions', 'deferred', 'executionBoundary', 'closure', 'roundId', 'nonce']
    phase.discovery = { ...Object.fromEntries(fields.map(field => [field, discovery[field]])),
      recordedAt: new Date().toISOString(), context: round.context, digest }
    Object.assign(round, { endedAt: new Date().toISOString(), result: 'discussed', discoveryDigest: digest,
      discovery: phase.discovery })
    if (round.requiresContractConfirmation) {
      phase.contractConfirmations ??= []
      phase.contractConfirmations.push({ roundId: round.roundId, at: new Date().toISOString(),
        contracts: round.confirmsContract, discoveryDigest: digest })
      const remaining = phase.contractConfirmationRequired?.tasks?.filter(id =>
        !round.confirmsContract.some(item => item.task === id)) ?? []
      phase.contractConfirmationRequired = remaining.length ? { ...phase.contractConfirmationRequired, tasks: remaining } : null
    }
    phase.state = 'pending'
    recordQuestionResolutions(state, round.questionRefs, discovery.decisions, { phase: phaseId })
    saveState(name, state)
    emit(name, 'phase_discussed', null, { phase: phaseId, roundId: round.roundId, questions: discovery.questions.length,
      members: round.targets, prematureTaskWork: discovery.executionBoundary.prematureTaskWork.length })
    log(`[prumo] ${phaseId} ready to plan (${round.targets.length} task(s))`)
  },

  'plan-phase'() {
    const name = runName()
    const phaseId = args._[0] ?? die('plan-phase <phase> --agent <name>')
    const specification = args.agent ?? die('plan-phase needs --agent <name>')
    const agent = Array.isArray(specification) ? JSON.stringify(specification) : specification
    const state = loadState(name), phase = getPhase(state, phaseId)
    logExcludedTasks(state, phaseId)
    assertPhasePlanningOrder(state, phaseId)
    printQuestionsForTarget(state, null, phaseId)
    const discussion = currentPhaseDiscussionDecision(state, phase)
    // A conversa da fase anda em lotes; a recusa cita quem ainda falta para o próximo passo ficar claro.
    const batch = phase.state === 'discussing' ? phase.discussionAttempts?.at(-1) : null, waiting = batch?.activeTargets ?? batch?.targets ?? []
    if (!discussion && waiting.length) die(`${phaseId} needs a completed current phase discussion or an explicit user-confirmed discussion skip; still open: ${waiting.join(', ')}. Record the answers with finish-phase-discussion ${phaseId}`)
    if (!discussion) die(`${phaseId} needs a completed current phase discussion or an explicit user-confirmed discussion skip`)
    // Uma tarefa adiada ou bloqueada depois da discussão aguarda entrada externa: fica fora desta rodada, mas o
    // contexto discutido continua o mesmo (contextTargets), como acontece quando o bloqueio chega durante o planejamento.
    const targets = discussion.targets.map(id => getTask(state, id))
      .filter(task => !hasCurrentTaskPlan(state, task) && !isExternalBlock(task) && !task.individualPlanning)
    if (!targets.length) die(`${phaseId} has no task requiring a phase plan`)
    assertPhaseTargetsPaused(targets)
    const context = phaseContext(state, phaseId, discussion.targets.map(id => getTask(state, id)))
    const open = phase.planningAttempts.at(-1)
    if (phase.state === 'planning' && !open?.endedAt && open.context === context && open.discussionDigest === discussion.digest) {
      if (agent !== phase.planner) die(`${phaseId} already has planner "${phase.planner}" for the current round`)
      log(`[prumo] ${tr('{0} already in planning with the same discovery; no new round recorded', phaseId)}`)
      logPhasePlanningInputs(phaseId, open)
      if (open.workers) {
        if (open.queuedTargets.length && occupancy(state).busy.length < occupancy(state).cap) {
          activatePhaseWorkers(state, open, 'planning')
          saveState(name, state)
        }
        logPhaseWorkers(phaseId, open)
      }
      return
    }
    if (phase.state === 'planning') {
      const reason = staleReason(name, open, phaseContextSnapshot(state,
        (open?.contextTargets ?? open?.targets ?? []).map(id => state.tasks[id]).filter(Boolean)), context)
      die(tr('{0} has a stale open planning round: {1} — begin a fresh phase discussion', phaseId, reason))
    }
    const occ = occupancy(state)
    if (occ.busy.length >= occ.cap) die(`${occ.busy.length} agents busy (cap ${occ.cap})`)
    const busy = agentBusy(state, agent)
    if (busy) die(`agent "${agent}" is already on ${busy.id} — one agent per task or phase`)
    const planDir = args['plan-dir'] === undefined ? undefined :
      typeof args['plan-dir'] === 'string' && args['plan-dir'].trim() ? resolve(args['plan-dir']) : die('plan-phase --plan-dir must name a directory')
    const round = { n: phase.planningAttempts.length + 1, agent, startedAt: new Date().toISOString(), context,
      activityTiming: 'explicit', activityIntervals: [],
      ...(planDir ? { planDir } : {}),
      contextSnapshot: phaseContextSnapshot(state, discussion.targets.map(id => getTask(state, id))),
      discussionDecision: discussion.kind, discussionDigest: discussion.digest, discussionRoundId: discussion.id,
      ...(discussion.kind === 'discussed' ? { discoveryDigest: discussion.digest } : {}),
      targets: targets.map(task => task.id), contextTargets: discussion.targets,
      requiredInputs: Object.fromEntries(targets.map(task => [task.id, phaseRequiredInputs(state, task)])),
      assignments: phaseAssignments(targets, specification, 'planner'), queuedTargets: targets.map(task => task.id), workers: {} }
    activatePhaseWorkers(state, round, 'planning')
    phase.planner = agent
    phase.planningAttempts.push(round)
    phase.state = 'planning'
    saveState(name, state)
    emit(name, 'phase_planning', null, { phase: phaseId, planner: agent, round: round.n, members: round.targets })
    log(`[prumo] ${phaseId} in planning (planner ${agent}, ${round.targets.length} task(s))`)
    logPhasePlanningInputs(phaseId, round)
    logPhaseWorkers(phaseId, round)
    log('[prumo] planner guard: read-only research may determine how to execute; task results and acceptance evidence belong to the executor')
    log('[prumo] ' + tr(CODE_CLAIM_VERIFICATION_MODEL))
    log('[prumo] If the planner cannot write, return complete task-plan-<task>.json JSON on stdout. The orchestrator saves that exact artifact, then runs finish-phase-planning --plan-dir. Empty output is not a plan; all artifact gates still apply.')
  },

  'skip-phase-planning'() {
    const name = runName()
    const phaseId = args._[0] ?? die('skip-phase-planning <phase> --reason <text> --confirmed-by-user')
    const state = loadState(name)
    if (state.plan.planningMode !== 'phase') die('this run uses task planning; use skip-planning')
    assertPhasePlanningOrder(state, phaseId)
    const phase = getPhase(state, phaseId)
    if (phase.contractConfirmationRequired)
      die(`${phaseId} requires a fresh answered contract confirmation; finish the discussion before skipping planning`)
    if (['discussing', 'planning'].includes(phase.state))
      die(`${phaseId} has active ${phase.state}; finish or block it before changing the gate decision`)
    const discussion = currentPhaseDiscussionDecision(state, phase)
    if (!discussion) die(`${phaseId} needs a completed current phase discussion or an explicit user-confirmed discussion skip`)
    const targets = discussion.targets.map(id => getTask(state, id)).filter(task => !hasCurrentTaskPlan(state, task))
    if (!targets.length) die(`${phaseId} has no task requiring a planning decision`)
    assertPhaseTargetsPaused(targets)
    const decision = { ...explicitSkipDecision('skip-phase-planning'), phaseId,
      targets: targets.map(task => task.id), context: phaseContext(state, phaseId, targets),
      contextSnapshot: phaseContextSnapshot(state, targets),
      discussionDecision: discussion.kind, discussionDecisionId: discussion.id }
    phase.planningSkips ??= []
    phase.planningSkips.push(decision)
    for (const task of targets) {
      task.planningSkips ??= []
      task.planningSkips.push({ ...decision, scope: phasePlanningContext(state, task), task: task.id,
        context: planningContext(state, task), contextSnapshot: taskContextSnapshot(state, task) })
      delete task.retryPlan
    }
    phase.state = 'planned'
    saveState(name, state)
    emit(name, 'phase_planning_skipped', null, { phase: phaseId, decisionId: decision.decisionId,
      reason: decision.reason, confirmedByUser: true, members: decision.targets })
    log(`[prumo] ${phaseId} planning skipped by explicit user choice; ${targets.length} task(s) ready when dependencies allow: ${targets.map(task => task.id).join(", ")}`)
  },

  'finish-phase-planning'() {
    const name = runName()
    const phaseId = args._[0] ?? die('finish-phase-planning <phase> --plan-dir <directory>')
    if (typeof args['plan-dir'] !== 'string' || !args['plan-dir'].trim())
      die('finish-phase-planning needs --plan-dir <directory>')
    const state = loadState(name), phase = getPhase(state, phaseId), round = phase.planningAttempts.at(-1)
    if (phase.state !== 'planning' || !round || round.endedAt || round.agent !== phase.planner)
      die(`${phaseId} has no open planning round and recorded planner`)
    if (!currentPhasePlanning(state, phase, round)) {
      const targets = (round.contextTargets ?? round.targets ?? []).map(id => state.tasks[id]).filter(Boolean)
      const currentContext = phaseContext(state, phaseId, targets)
      die(tr('{0} planning is stale: {1} — discuss and plan the current phase contract', phaseId,
        staleReason(name, round, phaseContextSnapshot(state, targets), currentContext)))
    }
    const tasks = (round.activeTargets ?? round.targets).map(id => getTask(state, id)).filter(task => !isExternalBlock(task))
    assertPhaseTargetsPaused(tasks)
    const binding = { phaseId, discussionRoundId: round.discussionRoundId, plannerRound: round.n }
    let plans = []
    const errors = [], plannedQuestionRefs = new Set((round.stagedPlans ?? []).flatMap(item => item.questionRefs)), planDir = resolve(args['plan-dir'])
    for (const task of tasks) {
      const filename = `task-plan-${task.id}.json`
      try {
        safeId(task.id)
        const path = resolve(planDir, filename)
        let plan = readPlanningArtifact(path)
        let reusedFrom
        if (args['reuse-unchanged-plans'] && (plan.phaseBinding?.phaseId !== binding.phaseId ||
            plan.phaseBinding.discussionRoundId !== binding.discussionRoundId || plan.phaseBinding.plannerRound !== binding.plannerRound)) {
          reusedFrom = plan.phaseBinding
          plan = rebindUnchangedPhasePlan(phase, round, task, plan, binding)
        }
        assertPhaseTaskPlan(state, task, plan, binding, round.requiredInputs?.[task.id] ?? [])
        validateQuestionDeadlines(state, task.id, plan.openQuestions)
        const questionRefs = validateQuestionResolutions(state, plan.decisions, { planning: true })
        for (const ref of questionRefs) {
          if (plannedQuestionRefs.has(ref))
            throw new Error(tr('phase planning cannot resolve the same open question more than once'))
          plannedQuestionRefs.add(ref)
        }
        plans.push([task, plan, questionRefs, path, reusedFrom])
      } catch (error) { errors.push(planningArtifactError(filename, error) + '\n' + tr('artifact path: {0}', resolve(planDir, filename))) }
    }
    if (errors.length) die(tr('finish-phase-planning {0} rejected {1} task-plan artifact(s); nothing was recorded:\n{2}',
      phaseId, errors.length, errors.join('\n')))
    if (!round.workers || !round.queuedTargets?.length) assertPhaseQuestionResolutions(state, phaseId, [
      ...(round.stagedPlans ?? []).flatMap(item => item.plan.decisions), ...plans.flatMap(([, plan]) => plan.decisions),
    ])
    for (const [task, plan] of plans) warnTaskPlan(task, plan, state)
    const activities = (round.workers ? Object.entries(round.workers) : [[phaseId, round]])
      .flatMap(([id, owner]) => (owner.activityIntervals ?? []).filter(interval => !interval.endedAt).map(interval => [id, interval]))
    const completedAt = new Date().toISOString()
    if (round.workers) {
      round.stagedPlans ??= []
      round.stagedPlans.push(...plans.map(([task, plan, questionRefs, sourcePath, reusedFrom]) => ({ task: task.id, plan, questionRefs, sourcePath, reusedFrom })))
      finishPhaseWorkers(round, completedAt)
      if (round.queuedTargets.length) {
        activatePhaseWorkers(state, round, 'planning')
        saveState(name, state)
        logClosedPlanningActivities(activities)
        emit(name, 'phase_planning_batch', null, { phase: phaseId, completed: tasks.map(task => task.id), active: round.activeTargets, queued: round.queuedTargets })
        logPhaseWorkers(phaseId, round)
        logPhasePlanningInputs(phaseId, round)
        return
      }
      plans = round.stagedPlans.filter(item => !isExternalBlock(state.tasks[item.task])).map(item => [getTask(state, item.task), item.plan, item.questionRefs, item.sourcePath, item.reusedFrom])
    }
    assertPhaseTargetsPaused(plans.map(([task]) => task))
    const allResolutions = []
    for (const [task, plan, questionRefs, sourcePath, reusedFrom] of plans) {
      const fields = ['summary', 'research', 'decisions', 'steps', 'verification', 'openQuestions', 'phaseBinding', 'unresolvedInputs', 'writes', 'externalDeliverables']
      const artifact = Object.fromEntries(fields.map(field => [field, plan[field]]))
      artifact.openQuestions = annotatePlanQuestions(task, artifact.openQuestions, round.startedAt)
      allResolutions.push(...questionRefs.map(questionRef => ({
        task: task.id, questionRef, decisions: plan.decisions,
      })))
      task.planner = round.assignments?.[task.id] ?? phase.planner
      task.taskPlan = { ...artifact, ...(sourcePath ? { sourcePath } : {}), ...(reusedFrom ? { reusedFrom } : {}), digest: taskPlanDigest(artifact), planner: task.planner, startedAt: round.workers?.[task.id]?.startedAt ?? round.startedAt, completedAt,
        context: round.context, scope: phasePlanningContext(state, task), phaseId,
        phaseDecision: round.discussionDecision ?? 'discussed', phaseDecisionDigest: round.discussionDigest ?? round.discoveryDigest,
        ...(round.discoveryDigest ? { phaseDiscoveryDigest: round.discoveryDigest } : {}), attempt: task.attempts.length + 1,
        userNowAnswerRule: USER_VERIFIED_ANSWERS }
      task.planningHistory ??= []
      task.planningHistory.push(task.taskPlan)
      delete task.phasePlanDefect
      delete task.retryPlan
    }
    Object.assign(round, { endedAt: completedAt, result: 'planned', artifactCount: plans.length })
    phase.planningHistory.push({ round: round.n, planner: phase.planner, completedAt, members: round.targets,
      discoveryDigest: round.discoveryDigest })
    phase.state = 'planned'
    for (const item of allResolutions)
      recordQuestionResolutions(state, [item.questionRef], item.decisions, { task: item.task, phase: phaseId })
    saveState(name, state)
    logClosedPlanningActivities(activities)
    emit(name, 'phase_planned', null, { phase: phaseId, planner: phase.planner, round: round.n, members: round.targets })
    log(`[prumo] ${phaseId} planned atomically (${round.targets.length} task artifact(s))`)
    const reused = plans.filter(item => item[4]).map(item => item[0].id)
    if (reused.length) log('[prumo] ' + tr('Reused unchanged phase plans: {0}', reused.join(', ')))
    printPlannedQuestionSummary(tasks, state)
  },

  'begin-discussion'() {
    const name = runName()
    const id = args._[0] ?? die('begin-discussion <task>')
    const state = loadState(name)
    if (state.plan.planningMode === 'phase' && !state.tasks[id]?.individualPlanning) die('this run uses phase planning; use begin-phase-discussion')
    const t = getTask(state, id)
    printQuestionsForTarget(state, id, t.phase)
    const blockedBy = openDependencies(state, t)
    if (blockedBy.length) die(id + ' still waiting on: ' + blockedBy.join(', '))
    const adoptLegacy = !t.discussionRequired && args['adopt-legacy'] === true
    if (!t.discussionRequired && !adoptLegacy)
      die(id + ' is a legacy task without the discussion gate (use --adopt-legacy to opt in this task)')
    if (adoptLegacy) {
      const openDiscussion = t.discussionAttempts?.at(-1)
      const openPlanning = t.planningAttempts?.at(-1)
      if (!['pending', 'failed'].includes(t.state))
        die(id + ' can adopt legacy discussion only while pending or failed')
      if ((t.attempts?.length ?? 0) > 0)
        die(id + ' cannot adopt legacy discussion after execution started')
      if ((openDiscussion && !openDiscussion.endedAt) || (openPlanning && !openPlanning.endedAt))
        die(id + ' cannot adopt legacy discussion with an open discussion or planning round')
    }
    const { stalePlanning, pausedExecution, accepted } = discussionReadiness(state, t)
    if (!accepted && !(adoptLegacy && t.state === 'failed'))
      die(id + ' must be ready for discussion or require fresh planning')
    const open = t.discussionAttempts?.at(-1)
    const { staleDiscussion, openCurrentRound } = discussionReadiness(state, t)
    if (openCurrentRound)
      die(id + ' already has an open discussion round')
    const superseded = []
    if (staleDiscussion) {
      const cause = staleReason(name, open, taskContextSnapshot(state, t), planningContext(state, t))
      closeDiscussion(t, 'superseded', cause)
      superseded.push({ workflow: 'discussion', roundId: open.roundId, cause })
    }
    if (stalePlanning) {
      const staleRound = t.planningAttempts.at(-1)
      const cause = staleReason(name, staleRound, taskContextSnapshot(state, t), planningContext(state, t))
      closePlanning(t, 'superseded', cause)
      superseded.push({ workflow: 'planning', round: staleRound.n, cause })
    }
    if (pausedExecution) t.planningReturn = { stateBeforeBlock: t.stateBeforeBlock, blockReason: t.blockReason, blockKind: 'replan' }
    const requiresContractConfirmation = Boolean(t.contractConfirmationRequired || individualPhaseConfirmation(state, t))
    const round = {
      roundId: randomUUID(), nonce: randomUUID(), startedAt: new Date().toISOString(),
      activityTiming: 'explicit', activityIntervals: [],
      context: planningContext(state, t), attempt: t.attempts.length + (t.planningReturn ? 0 : 1),
      contextSnapshot: taskContextSnapshot(state, t),
      ...(requiresContractConfirmation ? { requiresContractConfirmation: true,
        confirmsContract: [{ task: id, digest: phasePlanningContext(state, t) }] } : {}),
    }
    if (adoptLegacy) {
      t.discussionRequired = true
      t.discoveryRequired = true
      t.planningRequired = true
      t.planningAttempts ??= []
      t.planningHistory ??= []
    }
    t.discussionAttempts ??= []
    const discussionAgent = args.agent ?? `orchestrator:${id}`
    assertAvailable(state, t, 'discussing', discussionAgent)
    round.agent = discussionAgent
    t.discussionAttempts.push(round)
    t.state = 'discussing'
    saveState(name, state)
    emit(name, 'task_discussion', id, { roundId: round.roundId, attempt: round.attempt,
      ...(superseded.length ? { superseded } : {}),
      ...(requiresContractConfirmation ? { requiresContractConfirmation: true,
        confirmsContract: round.confirmsContract } : {}),
      ...(adoptLegacy ? { adoptedLegacy: true } : {}) })
    log(`[prumo] ${id} discussing (round ${round.roundId}, nonce ${round.nonce})`)
    logSupersededRounds(id, superseded)
    if (requiresContractConfirmation) {
      log('[prumo] ' + tr('contract confirmation required: inspect each task with show-contract, then ask the user to confirm the displayed contracts'))
      log('[prumo] ' + tr('include this exact current task digest list in an answered discovery question:'))
      log(JSON.stringify({ confirmsContract: round.confirmsContract }, null, 2))
    }
    log('[prumo] discussion guard: inspect local context and resolve decisions only; planner researches how, executor delivers the task')
  },

  'skip-discussion'() {
    const name = runName()
    const id = args._[0] ?? die('skip-discussion <task> --reason <text> --confirmed-by-user')
    const state = loadState(name)
    const task = getTask(state, id)
    assertIndividualSkipAllowed(state, task)
    const blockedBy = task.deps.filter(dep => !['done', 'skipped'].includes(state.tasks[dep]?.state))
    if (blockedBy.length) die(id + ' still waiting on: ' + blockedBy.join(', '))
    if (task.contractConfirmationRequired || individualPhaseConfirmation(state, task))
      die(tr('{0} requires a fresh answered contract confirmation; begin-discussion and ask the user before skipping discussion', id))
    const pausedExecution = task.planningRequired && task.state === 'blocked' &&
      ['running', 'reviewing'].includes(task.stateBeforeBlock) && !task.blockQuestion
    if (!['pending', 'failed'].includes(task.state) && !pausedExecution)
      die(`${id} must be pending, failed, or internally paused for replanning without an external question to skip discussion`)
    if (!usesCurrentPlanning(state, task)) die(`${id} is a legacy task without current planning gates`)
    const decision = { ...explicitSkipDecision('skip-discussion'), scope: phasePlanningContext(state, task),
      context: planningContext(state, task), contextSnapshot: taskContextSnapshot(state, task) }
    task.discussionSkips ??= []
    task.discussionSkips.push(decision)
    if (state.plan.planningMode === 'phase') task.individualPlanning = true
    saveState(name, state)
    emit(name, 'task_discussion_skipped', id, { decisionId: decision.decisionId,
      reason: decision.reason, confirmedByUser: true })
    log('[prumo] ' + tr('{0} discussion skipped by explicit user choice; ready for the planning decision', id))
  },

  'finish-discussion'() {
    const name = runName()
    const id = args._[0] ?? die('finish-discussion <task> --context <discovery.json>')
    if (typeof args.context !== 'string' || !args.context.trim())
      die('finish-discussion needs --context <discovery.json>')
    const state = loadState(name)
    if (state.plan.planningMode === 'phase' && !state.tasks[id]?.individualPlanning) die('this run uses phase planning; use finish-phase-discussion')
    const t = getTask(state, id)
    const round = t.discussionAttempts?.at(-1)
    // O plano concluído substitui o marcador temporário, mas mantém o vínculo com a mesma tentativa pausada.
    const plannedPause = t.state === 'blocked' && t.blockKind === 'replan' &&
      ['running', 'reviewing'].includes(t.stateBeforeBlock) && hasCurrentTaskScope(state, t) &&
      t.taskPlan?.discoveryDigest === round?.discoveryDigest
    const attempt = plannedPause ? t.attempts.length : t.attempts.length + (t.planningReturn ? 0 : 1)
    const replay = t.individualPlanning && ['pending', 'blocked'].includes(t.state) &&
      round?.endedAt && currentDiscussion(state, t, attempt)
    if (!replay && (t.state !== 'discussing' || !round || round.endedAt))
      die(id + ' has no open discussion round')
    const currentContext = planningContext(state, t, { attempt })
    if (round.context !== currentContext || round.attempt !== attempt)
      die(tr('{0} discussion is stale: {1} — begin a fresh discussion', id,
        staleReason(name, round, taskContextSnapshot(state, t), currentContext)))
    const phaseConfirmation = individualPhaseConfirmation(state, t)?.contractConfirmationRequired
    if (phaseConfirmation && Date.parse(round.startedAt) < Date.parse(phaseConfirmation.at))
      die(tr('{0} discussion is stale: {1} — begin a fresh discussion', id, tr('contract confirmation changed after this round began')))
    let discovery, digest
    try {
      discovery = JSON.parse(readFileSync(resolve(args.context), 'utf8'))
      assertDiscovery(discovery)
      assertDiscussionBoundary(discovery, [id], { acceptPremature: args['accept-premature-work'] === true })
      if (discovery.roundId !== round.roundId || discovery.nonce !== round.nonce)
        throw new Error('discovery roundId and nonce must match the current discussion')
      if (!discovery.questions.some(question => question.roundId === round.roundId))
        throw new Error('discovery needs a fresh answered question bound to the current discussion roundId')
      if (round.requiresContractConfirmation || individualPhaseConfirmation(state, t)) {
        const expected = [{ task: id, digest: phasePlanningContext(state, t) }]
        const confirmed = discovery.questions.some(question => {
          if (question.roundId !== round.roundId || !Array.isArray(question.confirmsContract)) return false
          const actual = question.confirmsContract.map(item => ({ task: item?.task, digest: item?.digest }))
          return JSON.stringify(actual) === JSON.stringify(expected)
        })
        if (!confirmed)
          throw new Error(tr('discovery needs an answered question with confirmsContract matching every current task and digest'))
      }
      const questionRefs = validateQuestionResolutions(state, discovery.decisions)
      if (!replay) round.questionRefs = questionRefs
      digest = discoveryDigest(discovery)
    } catch (error) { die(error.message) }
    if (replay) {
      if (digest !== round.discoveryDigest) die(tr('discovery must match the recorded discussion'))
      if (phaseConfirmation) {
        reconcileIndividualConfirmation(state, t, round, digest)
        saveState(name, state)
        emit(name, 'phase_contract_confirmed', id, { phase: t.phase, roundId: round.roundId,
          contracts: [{ task: id, digest: phasePlanningContext(state, t) }], discoveryDigest: digest })
      }
      log('[prumo] ' + tr('{0} discussion {1} already closed; execution pauses and authorization are preserved', id, round.roundId))
      return
    }
    const fields = ['research', 'questions', 'coverage', 'decisions', 'deferred', 'executionBoundary', 'closure', 'roundId', 'nonce']
    t.discovery = { ...Object.fromEntries(fields.map(field => [field, discovery[field]])),
      recordedAt: new Date().toISOString(), context: round.context, attempt: round.attempt, digest }
    Object.assign(round, { endedAt: new Date().toISOString(), result: 'discussed', discoveryDigest: digest, discovery: t.discovery })
    if (round.requiresContractConfirmation || individualPhaseConfirmation(state, t)) {
      t.contractConfirmations ??= []
      t.contractConfirmations.push({ roundId: round.roundId, at: new Date().toISOString(),
        contracts: [{ task: id, digest: phasePlanningContext(state, t) }], discoveryDigest: digest })
      t.contractConfirmationRequired = null
      reconcileIndividualConfirmation(state, t, round, digest)
    }
    t.state = t.planningReturn ? 'blocked' : 'pending'
    // Keep the original execution pause resumable after discussion, even when
    // an answered external block interrupted the intermediate planning round.
    if (t.planningReturn) Object.assign(t, t.planningReturn)
    recordQuestionResolutions(state, round.questionRefs, discovery.decisions, { task: id })
    saveState(name, state)
    emit(name, 'task_discussed', id, { roundId: round.roundId, questions: discovery.questions.length, state: t.state,
      prematureTaskWork: discovery.executionBoundary.prematureTaskWork.length })
    log(`[prumo] ${id} ready to plan (discussion ${round.roundId} closed)`)
  },

  'plan-task'() {
    const name = runName()
    const id = args._[0] ?? die('plan-task <task> --agent <name> --context <discovery.json>')
    const agent = args.agent ?? die('plan-task needs --agent <name>')
    const state = loadState(name)
    if (state.plan.planningMode === 'phase' && !state.tasks[id]?.individualPlanning) die('this run uses phase planning; use plan-phase')
    const t = getTask(state, id)
    printQuestionsForTarget(state, id, t.phase)
    const pausedExecution = t.planningRequired && t.state === 'blocked' && ['running', 'reviewing'].includes(t.stateBeforeBlock)
    if (pausedExecution && t.blockKind === 'replan') t.planningReturn = { stateBeforeBlock: t.stateBeforeBlock, blockReason: t.blockReason, blockKind: 'replan' }
    const stale = t.state === 'planning' && t.planningAttempts?.at(-1)?.context !== planningContext(state, t)
    let discovery, digest
    if (t.discussionRequired) {
      const discussion = currentTaskDiscussionDecision(state, t)
      if (!discussion)
        die(id + ' needs a completed current discussion or an explicit user-confirmed discussion skip before the planner is dispatched')
      if (discussion.kind === 'discussed') discovery = t.discovery
      digest = discussion.digest
    } else if (t.discoveryRequired) {
      if (typeof args.context !== 'string' || !args.context.trim())
        die('plan-task needs --context <discovery.json> before the planner is dispatched')
      try {
        discovery = JSON.parse(readFileSync(resolve(args.context), 'utf8'))
        assertDiscovery(discovery)
        digest = discoveryDigest(discovery)
      } catch (error) { die(error.message) }
    }
    const roundDigest = t.planningAttempts?.at(-1)?.discoveryDigest
    const skippedDiscussion = currentTaskDiscussionSkip(state, t)
    const storedDiscoveryCurrent = digest && (skippedDiscussion?.digest === digest ||
      (digest === t.discovery?.digest && digest === discoveryDigest(t.discovery)))
    const changedDiscovery = t.state === 'planning' && digest && (!storedDiscoveryCurrent || digest !== roundDigest)
    if (t.state === 'planning' && !stale && storedDiscoveryCurrent && digest === roundDigest) {
      log(`[prumo] ${id} already in planning with the same discovery; no new round recorded`)
      return
    }
    if (t.state !== 'pending' && !stale && !pausedExecution && !changedDiscovery)
      die(id + ' must be pending, have stale planning, or have paused execution before plan-task')
    if (pausedExecution) {
      const attempt = t.attempts.at(-1)
      if (!attempt || attempt.endedAt || attempt.result || !t.agent || attempt.agent !== t.agent)
        die('cannot replan without an open attempt and its original executor')
    }
    try { validationContract(t) } catch (error) { die(error.message) }
    assertAvailable(state, t, 'planning', agent)
    if (pausedExecution) t.planningReturn = { stateBeforeBlock: t.stateBeforeBlock, blockReason: t.blockReason, blockKind: 'replan' }
    const superseded = []
    if (stale || changedDiscovery) {
      const oldRound = t.planningAttempts?.at(-1)
      const cause = staleReason(name, oldRound, taskContextSnapshot(state, t), planningContext(state, t))
      closePlanning(t, 'superseded', cause)
      superseded.push({ workflow: 'planning', round: oldRound?.n, cause })
    }
    if (discovery && !t.discussionRequired) {
      assertDiscussionBoundary(discovery, [id], { acceptPremature: args['accept-premature-work'] === true })
      const fields = ['research', 'questions', 'coverage', 'decisions', 'deferred', 'executionBoundary', 'closure']
      t.discovery = { ...Object.fromEntries(fields.map(field => [field, discovery[field]])),
        recordedAt: new Date().toISOString(), context: planningContext(state, t),
        attempt: t.attempts.length + (t.planningReturn ? 0 : 1), digest }
    }
    beginPlanning(state, t, agent, planningContext(state, t), digest)
    saveState(name, state)
    emit(name, 'task_planning', id, { planner: agent, round: t.planningAttempts.length,
      ...(discovery ? { discoveryQuestions: discovery.questions.length } : {}) })
    log(`[prumo] ${id} in planning (planner ${agent}, round ${t.planningAttempts.length})`)
    logSupersededRounds(id, superseded)
    log('[prumo] planner guard: read-only research may determine how to execute; task results and acceptance evidence belong to the executor')
    log('[prumo] ' + tr(CODE_CLAIM_VERIFICATION_MODEL))
  },

  'skip-planning'() {
    const name = runName()
    const id = args._[0] ?? die('skip-planning <task> --reason <text> --confirmed-by-user')
    const state = loadState(name)
    const task = getTask(state, id)
    // Como em skip-discussion, a pausa interna para replanejamento mantém a tentativa original para o unblock retomar.
    const pausedExecution = task.planningRequired && task.state === 'blocked' &&
      ['running', 'reviewing'].includes(task.stateBeforeBlock) && !task.blockQuestion
    const dependencyChange = pausedDependencyOnlyChange(state, task)
    if (dependencyChange) return acceptDependencyOnlyContract(name, state, task, dependencyChange)
    assertIndividualSkipAllowed(state, task)
    if (!['pending', 'failed'].includes(task.state) && !pausedExecution)
      die(tr('{0} must be pending, failed, or internally paused for replanning without an external question to skip planning', id))
    if (!usesCurrentPlanning(state, task)) die(`${id} is a legacy task without current planning gates`)
    if (task.contractConfirmationRequired || individualPhaseConfirmation(state, task))
      die(tr('{0} requires a fresh answered contract confirmation; finish the discussion before skipping planning', id))
    if (task.discussionRequired && !currentTaskDiscussionDecision(state, task))
      die(tr('{0} needs a completed discussion or an explicit user-confirmed discussion skip', id))
    if (args.contract !== undefined) die(tr('{0} has no pending contract change limited to its dependencies; skip-planning --contract does not apply', id))
    const decision = { ...explicitSkipDecision('skip-planning'), task: id,
      scope: phasePlanningContext(state, task), context: planningContext(state, task),
      contextSnapshot: taskContextSnapshot(state, task) }
    task.planningSkips ??= []
    task.planningSkips.push(decision)
    if (state.plan.planningMode === 'phase') task.individualPlanning = true
    if (!pausedExecution) {
      delete task.retryPlan
      task.state = 'pending'
    }
    saveState(name, state)
    emit(name, 'task_planning_skipped', id, { decisionId: decision.decisionId,
      reason: decision.reason, confirmedByUser: true })
    log('[prumo] ' + (pausedExecution
      ? tr('{0} planning skipped by explicit user choice; the paused attempt stays blocked; next: unblock {0}', id)
      : tr('{0} planning skipped by explicit user choice; ready to execute when dependencies allow', id)))
  },

  'skip-execution'() { return commands['skip-stages']() },
  'skip-review'() { return commands['skip-stages']() },
  'skip-stages'() {
    const name = runName(), id = args._[0] ?? die('skip-stages <task> --stages <selected-stages> --reason <text> --confirmed-by-user')
    const state = loadState(name), task = getTask(state, id)
    if (['done', 'skipped'].includes(task.state)) die(tr('Cannot dispense stages of a terminal task'))
    const stages = cmd === 'skip-execution' ? ['execution'] : cmd === 'skip-review' ? ['review'] :
      typeof args.stages === 'string' ? args.stages.split(',').map(stage => stage.trim()) : []
    if (!stages.length || stages.some(stage => !TASK_STAGES.includes(stage)) || new Set(stages).size !== stages.length)
      die(tr('Select unique stages from discussion,planning,execution,review with --stages'))
    const confirmation = state.phaseWorkflows?.[task.phase]?.contractConfirmationRequired
    if (task.contractConfirmationRequired || confirmation && (!confirmation.tasks || confirmation.tasks.includes(id)))
      die(tr('{0} requires the pending contract confirmation before an individual skip', id))
    assertApprovedRetrySource(state, id)
    const choice = explicitSkipDecision(cmd)
    task.stageSkipIdentity ??= randomUUID()
    const decision = { ...choice, run: state.run, task: id, stages: TASK_STAGES.filter(stage => stages.includes(stage)),
      scope: stageSkipScope(state, task), attempt: stageSkipAttempt(task), reviewRound: stageSkipReviewRound(task) }
    if (task.state === 'failed' && stages.includes('execution')) task.state = 'pending'
    if (stages.includes('discussion') && task.state === 'discussing') { closeDiscussion(task, 'skipped'); task.state = 'pending' }
    if (stages.includes('planning') && task.state === 'planning') { closePlanning(task, 'skipped'); task.state = 'pending' }
    const phase = state.phaseWorkflows?.[task.phase]
    if (phase && (stages.includes('discussion') && phase.state === 'discussing' || stages.includes('planning') && phase.state === 'planning'))
      excludeBlockedPhaseTask(state, task, decision)
    if (stages.includes('execution') && task.state === 'running') stopOpenActivity(task.attempts.at(-1), decision.at)
    task.stageSkips ??= []
    task.stageSkips.push(decision)
    saveState(name, state)
    emit(name, 'task_stages_skipped', id, decision)
    log('[prumo] ' + tr('{0} stages dispensed by explicit user choice: {1}', id, decision.stages.map(stage => tr(stage + ' stage')).join(', ')))
    if (task.completionDecision?.by === 'user') log('[prumo] ' + tr('{0} completed by user decision; dispensed stages are not validation evidence', id))
    printDispatchSuggestions(state)
  },

  'finish-planning'() {
    const name = runName()
    const id = args._[0] ?? die('finish-planning <task> --plan <task-plan.json>')
    if (typeof args.plan !== 'string' || !args.plan.trim()) die('finish-planning needs --plan <task-plan.json>')
    const state = loadState(name)
    if (state.plan.planningMode === 'phase' && !state.tasks[id]?.individualPlanning) die('this run uses phase planning; use finish-phase-planning')
    const t = getTask(state, id)
    if (t.state !== 'planning') die(id + ' is not in planning')
    const round = t.planningAttempts?.at(-1)
    if (!round || round.endedAt || round.agent !== t.planner) die('planning needs an open round and its recorded planner')
    const currentContext = planningContext(state, t)
    if (round.context !== currentContext)
      die(tr('task planning is stale: {0} — run plan-task again and research the current contract',
        staleReason(name, round, taskContextSnapshot(state, t), currentContext)))
    const skippedDiscussion = currentTaskDiscussionSkip(state, t)
    if (t.discoveryRequired && !skippedDiscussion && (!t.discovery?.digest || t.discovery.digest !== discoveryDigest(t.discovery) ||
        round.discoveryDigest !== t.discovery.digest || t.discovery.context !== round.context ||
        t.discovery.attempt !== round.attempt))
      die('task planning used stale discovery — run plan-task with the current discovery context')
    if (t.deps.some(dep => !['done', 'skipped'].includes(state.tasks[dep]?.state))) die('planning dependencies are no longer complete')
    let plan
    const path = resolve(args.plan), filename = basename(path)
    try {
      plan = readPlanningArtifact(path)
      assertTaskPlan(t, plan)
      validateQuestionDeadlines(state, id, plan.openQuestions)
    } catch (error) { die(planningArtifactError(filename, error)) }
    const questionRefs = validateQuestionResolutions(state, plan.decisions, { planning: true })
    warnTaskPlan(t, plan, state)
    const artifact = Object.fromEntries(['summary', 'research', 'decisions', 'steps', 'verification', 'openQuestions', 'writes', 'externalDeliverables'].map(field => [field, plan[field]]))
    artifact.openQuestions = annotatePlanQuestions(t, artifact.openQuestions, round.startedAt)
    t.taskPlan = { ...artifact, sourcePath: path, digest: taskPlanDigest(artifact), planner: t.planner, startedAt: round.startedAt, completedAt: new Date().toISOString(),
      context: round.context, scope: planningContext(state, t, { scopeOnly: true }), attempt: round.attempt, userNowAnswerRule: USER_VERIFIED_ANSWERS,
      ...(round.discoveryDigest ? { discoveryDigest: round.discoveryDigest } : {}),
      ...(skippedDiscussion ? { discussionDecision: 'skipped', discussionDecisionId: skippedDiscussion.decisionId,
        discussionDecisionDigest: skippedDiscussion.digest } : {}) }
    t.planningHistory.push(t.taskPlan)
    delete t.retryPlan
    closePlanning(t, 'planned')
    round.artifactCount = 1
    t.state = t.planningReturn ? 'blocked' : 'pending'
    if (t.planningReturn) {
      Object.assign(t, t.planningReturn)
      delete t.planningReturn
    }
    recordQuestionResolutions(state, questionRefs, plan.decisions, { task: id })
    saveState(name, state)
    emit(name, 'task_planned', id, { planner: t.planner, round: t.planningAttempts.length, state: t.state })
    if (t.state === 'blocked') log(`[prumo] ${id} task plan recorded; still blocked — unblock explicitly to resume the current attempt`)
    else log(`[prumo] ${id} ready to execute (task plan recorded by ${t.planner})`)
    printPlannedQuestionSummary([t], state)
  },

  start() {
    const name = runName()
    const id = args._[0] ?? die('start <task> --agent <name>')
    if (args.agent && args.executor && args.agent !== args.executor) die('start: --agent and --executor must name the same agent')
    const agent = args.agent ?? args.executor ?? die('start needs --agent <name> (alias: --executor)')
    if (typeof agent !== 'string' || !agent.trim()) die('start needs a nonempty agent name')
    const state = loadState(name)
    const t = getTask(state, id)
    if (t.state !== 'pending') die(`${id} is ${t.state}, not pending`)
    if (currentStageSkip(state, t, 'execution')) die(tr('Execution is dispensed for {0}; follow the remaining review stage', id))
    const unscoped = assertTaskExecutionAuthorized(state, t)
    const dispatchConfirmation = manualDispatchConfirmation(t, 'manual authorization for {0} requires --confirmed-by-user before dispatch')
    assertNoOverdueQuestions(state, t)
    if (!hasCurrentTaskPlan(state, t) || t.retryPlan?.redoDecisionId && !hasCurrentTaskScope(state, t, t.attempts.length + 1)) die(state.plan.planningMode === 'phase' && t.phase
      ? `${id} needs completed current planning for phase ${t.phase} — run begin-phase-discussion ${t.phase}, finish-phase-discussion, plan-phase and finish-phase-planning before start`
      : id + ' needs completed current planning — run plan-task and finish-planning before start')
    try { validationContract(t) } catch (error) {
      die(`${id} has an invalid legacy validation contract: ${error.message} — correct the approved plan and run sync-plan before start`)
    }
    try { assertValidationEnvironment(t) } catch (error) { die(error.message) }
    assertAvailable(state, t, 'running', agent)
    let inputReceipt
    if (t.taskPlan?.phaseId || currentPlanningSkip(state, t)) {
      try { inputReceipt = executionInputReceipt(state, t) } catch (error) { die(error.message) }
    } else {
      // O plano individual não exige recibo para começar, mas registrá-lo permite conferir as entradas se o
      // replanejamento for dispensado numa pausa. Dependência antiga sem recibo não impede o início.
      try { inputReceipt = executionInputReceipt(state, t) } catch { /* sem evidência para registrar */ }
    }
    const planDigest = t.taskPlan ? taskPlanDigest(t.taskPlan) : undefined
    if (planDigest) t.taskPlan.digest = planDigest
    let deliveryBaseline
    if (t.project && captureScopeBaseline(t.project).method !== 'git') die(tr('task {0} project must be an accessible Git repository root: {1}', id, t.project))
    try { deliveryBaseline = captureBaseline(t, t.project ?? state.plan.cwd) } catch (error) { die(readingLimitMessage(id, error)) }
    const concurrentScopes = recordConcurrentScopes(state, t)
    const previous = t.attempts.at(-1)
    const redo = previous?.result === 'cancelled' && previous.redoRequest?.confirmedByUser === true &&
      previous.redoRequest.nextAttempt === t.attempts.length + 1 ? previous.redoRequest : null
    t.state = 'running'
    t.agent = agent
    t.attempts.push({ n: t.attempts.length + 1, agent, startedAt: new Date().toISOString(), deliveryBaseline,
      ...(state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length ? { scopeBaseline: captureScopeBaseline(t.project ?? state.plan.cwd) } : {}),
      ...(state.plan.scopePolicy === 'explicit' ? { concurrentScopes } : {}),
      activityTiming: 'explicit', activityIntervals: [],
      ...(t.retryPlan?.attempt === t.attempts.length + 1 ? {
        planSourceAttempt: t.retryPlan.planSourceAttempt,
        ...(!t.retryPlan.redoDecisionId ? { correctionOf: t.retryPlan.failedAttempt, correctionReason: t.retryPlan.reason } : {}),
      } : {}), ...(planDigest ? { planDigest } : {}),
      ...(redo ? { redoOf: previous.n, redoReason: redo.reason, redoDecisionId: redo.decisionId } : {}),
      ...(inputReceipt ? { inputReceipt: inputReceipt.inputs, inputDigest: inputReceipt.digest } : {}) })
    recordManualConfirmation(t.attempts.at(-1), 'dispatch', dispatchConfirmation)
    const total = t.taskPlan?.steps?.length
    if (total) Object.assign(t.attempts.at(-1), { executionStep: 1, executionSteps: [1] })
    const dispatches = saveState(name, state)
    emit(name, 'task_start', id, { agent, attempt: t.attempts.length,
      ...(planDigest ? { planDigest: planDigest.slice(0, 4) } : {}),
      ...(dispatchConfirmation ? { manualDispatchConfirmation: dispatchConfirmation } : {}),
      ...(total ? { current: 1, total } : {}) })
    // A saída pode ser truncada pelo consumidor; só anuncie após persistir o início e seu histórico.
    for (const record of dispatches) log('[prumo] model dispatch (reported, not verified): ' + JSON.stringify(record))
    log(`[prumo] ${id} running (agent ${agent}, attempt ${t.attempts.length})`)
    if (concurrentScopes.length) log('[prumo] ' + tr('If concurrent deliveries changed files outside this task, the independent reviewer needs: validate {0} --ok --evidence <evidence> --scope-evidence <paths and attribution>', id))
    if (t.taskPlan) log('[prumo] current recorded plan: ' + JSON.stringify(recordedPlanIdentity(t)))
    if (unscoped)
      log('[prumo] ' + tr('no execution authorization scope is recorded for this run; {0} started as before — record the user scope with authorize to enable automatic dispatch', id))
    if (total) {
      const shell = invokingShell()
      const quote = value => quoteCommandArg(value, shell)
      const context = { PRUMO_ROOT: ROOT, PRUMO_HOME: storageHome() }
      const environment = Object.entries(context).map(([key, value]) => shell === 'powershell'
        ? `$env:${key}=${quote(value)};` : `${key}=${quote(value)}`).join(' ')
      const command = environment + ' ' + [...(shell === 'powershell' ? ['&'] : []), quote(process.execPath),
        quote(process.argv[1]), 'progress', quote(id), '--step', '<N>', '--agent',
        quote(agent), '--run', quote(name)].join(' ')
      log('[prumo] report each actual execution step with:')
      console.log(command)
      log('[prumo] ' + tr('Replace <N> with the actual step number; report each step, not only the first'))
    }
  },

  progress() {
    const name = runName()
    const id = args._[0] ?? die('progress <task> --step <index> --agent <executor>')
    const state = loadState(name)
    const t = getTask(state, id)
    if (!['running', 'reviewing'].includes(t.state)) die(`${id} is ${t.state}, not running or reviewing`)
    assertCurrentTaskScope(state, t)
    assertCurrentExecutionInputs(state, t)
    if (!args.agent || args.agent !== t.agent) die('progress needs the current executor agent')
    const current = Number(args.step), total = t.taskPlan?.steps?.length
    if (!total || !Number.isSafeInteger(current) || current < 1 || current > total)
      die(tr('progress step must be an index in the current task plan (1..{0})', total ?? 0))
    log('[prumo] ' + tr('Execution step {0}/{1}: {2}', current, total, t.taskPlan.steps[current - 1]))
    const attempt = t.attempts.at(-1)
    if (current === attempt.executionStep) {
      log(`[prumo] ${id} execution position already recorded at ${current}/${total} (agent ${t.agent}, attempt ${t.attempts.length}); position is not completion evidence`)
      return
    }
    attempt.executionStep = current
    if (attempt.executionSteps && !attempt.executionSteps.includes(current)) attempt.executionSteps.push(current)
    saveState(name, state)
    emit(name, 'task_progress', id, { agent: t.agent, attempt: t.attempts.length, current, total })
    log(`[prumo] ${id} execution position recorded at ${current}/${total} (agent ${t.agent}, attempt ${t.attempts.length}); position is not completion evidence`)
  },

  /** Entregue uma tarefa concluída a um REVIEWER — um agente diferente, com contexto novo, que nunca
   *  viu o trabalho sendo escrito. Este é o portão que faz `done` significar algo. */
  review() {
    const name = runName()
    const id = args._[0] ?? die('review <task> --agent <name>')
    const reviewer = args.agent ?? die('review needs --agent <name>')
    const state = loadState(name)
    const t = getTask(state, id)
    if (currentStageSkip(state, t, 'review')) die(tr('Review is dispensed for {0}; finish the remaining execution', id))
    if (t.state === 'pending' && currentStageSkip(state, t, 'execution')) {
      assertTaskExecutionAuthorized(state, t)
      assertNoOverdueQuestions(state, t)
      if (!hasCurrentTaskPlan(state, t)) die(tr('{0} still requires discussion and planning before review', id))
      assertAvailable(state, t, 'reviewing', reviewer)
      const input = t.taskPlan?.phaseId || currentPlanningSkip(state, t) ? executionInputReceipt(state, t) : null
      t.attempts.push({ n: t.attempts.length + 1, agent: null, kind: 'review-only', startedAt: new Date().toISOString(),
        executionWaiver: currentStageSkip(state, t, 'execution').decisionId,
        deliveryBaseline: captureBaseline(t, t.project ?? state.plan.cwd),
        ...(state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length ? { scopeBaseline: captureScopeBaseline(t.project ?? state.plan.cwd) } : {}),
        ...(input ? { inputDigest: input.digest, inputReceipt: input.inputs } : {}), activityTiming: 'explicit', activityIntervals: [] })
      t.agent = t.attempts.findLast(attempt => attempt.kind !== 'review-only')?.agent ?? null
      t.state = 'running'
    }
    if (t.state !== 'running') die(`${id} is ${t.state}, not running`)
    assertReauthorizedAfterContractChange(t)
    const dispatchConfirmation = manualDispatchConfirmation(t, 'manual authorization for {0} requires --confirmed-by-user before dispatch')
    assertCurrentTaskScope(state, t)
    assertCurrentExecutionInputs(state, t)
    if (reviewer === t.agent && !args.force)
      die(`"${reviewer}" wrote ${id} — a reviewer must be a different agent (or --force)`)
    // A revisão substitui o executor no mesmo slot; também respeita reduções do limite.
    assertAvailable(state, t, 'reviewing', reviewer)
    // A conferência usa só arquivos, touches, entregas declaradas, baseline e identificadores do plano; o registro abaixo
    // muda apenas estado e revisor, então a mesma captura serve de portão e de identidade da entrega revisada.
    let deliveryCheck
    try { deliveryCheck = checkDelivery(state, t, state.plan.cwd) } catch (error) { die(error.message) }
    const slotsBeforeReview = executionSlots(state)
    t.state = 'reviewing'
    t.reviewer = reviewer
    t.attempts.at(-1).reviewer = reviewer
    t.attempts.at(-1).reviewStartedAt = new Date().toISOString()
    const denominator = reviewDenominator(t)
    reviewProgressRecord(t, reviewer, denominator, deliveryCheck)
    recordManualConfirmation(t.attempts.at(-1), 'review', dispatchConfirmation)
    saveState(name, state)
    emit(name, 'task_review', id, { reviewer, attempt: t.attempts.length,
      ...(denominator ? { current: 1, total: denominator.total, basis: denominator.basis } : {}),
      ...(dispatchConfirmation ? { manualDispatchConfirmation: dispatchConfirmation } : {}) })
    log(`[prumo] ${id} in review (reviewer ${reviewer})`)
    printReviewCriteria(t)
    if (!currentStageSkip(state, t, 'execution')) {
      const executedStep = t.attempts.at(-1).executionStep ?? 1
      if (t.taskPlan?.steps?.length > 1 && executedStep < t.taskPlan.steps.length && (missingExecutionSteps(t)?.length ?? 1))
        log(`[prumo] WARNING: executor progress stayed at ${executedStep}/${t.taskPlan.steps.length}; the position is not proof of completed work`)
      printMissingExecutionSteps(t)
    } else log('[prumo] ' + tr('execution dispensed; the independent reviewer evaluates the existing delivery'))
    announceFreedSlot(name, state, id, 'review', slotsBeforeReview)
    printDispatchSuggestions(state)
  },

  'review-progress'() {
    const name = runName()
    const id = args._[0] ?? die('review-progress <task> --step <index> --agent <reviewer>')
    const state = loadState(name)
    const t = getTask(state, id)
    const reviewDisabled = (t.requireReview ?? state.plan.requireReview) === false
    const agent = t.state === 'reviewing' ? t.reviewer : t.state === 'running' && reviewDisabled ? t.agent : null
    if (!agent) die(`${id} is not in review`)
    if (!args.agent || args.agent !== agent) die(tr('review-progress needs the current reviewing agent: expected {0}; received {1}', agent, args.agent ?? tr('not provided')))
    assertCurrentTaskScope(state, t)
    assertCurrentExecutionInputs(state, t)
    const denominator = reviewDenominator(t)
    if (!denominator) die(`${id} has no structured review progress denominator; legacy criteria keep progress unknown`)
    const step = positiveIndex(args.step, 'review-progress step')
    if (step > denominator.total) die(tr('review-progress step must be between 1 and {0}', denominator.total))
    printReviewValidationGuidance(id)
    const attempt = t.attempts.at(-1)
    const deliveryCheck = checkDelivery(state, t, state.plan.cwd)
    let progress = attempt.reviewProgress
    if (!progress || progress.total !== denominator.total || progress.basis !== denominator.basis ||
        progress.agent !== agent || progress.contractRevision !== (t.contractRevision ?? 0) ||
        progress.scopeRevision !== (t.scopeRevision ?? 0) || !reviewDeliveryMatches(progress, deliveryCheck)) {
      progress = reviewProgressRecord(t, agent, denominator, deliveryCheck)
    }
    if (step <= progress.traversed) {
      log(`[prumo] ${id} review progress already reports ${progress.traversed}/${progress.total} criteria traversed; no state change; reviewer report is not proof of inspection or approval`)
      if (progress.traversed === progress.total) printReviewCompletionGuidance(id)
      return
    }
    if (step !== progress.current)
      die(`review-progress must traverse the next criterion in order: expected ${progress.current}, received ${step}`)
    progress.traversed = step
    progress.current = Math.min(step + 1, progress.total)
    progress.selfReported = true
    progress.reportedAt = new Date().toISOString()
    saveState(name, state)
    emit(name, 'task_review_progress', id, { reviewer: agent, attempt: t.attempts.length,
      current: progress.current, total: progress.total, traversed: progress.traversed, basis: progress.basis,
      selfReported: true })
    if (progress.traversed === progress.total) {
      log(`[prumo] ${id} review progress reports ${progress.traversed}/${progress.total} criteria traversed; reviewer report is not proof of inspection or approval`)
      printReviewCompletionGuidance(id)
    } else log(`[prumo] ${id} review progress reports ${progress.traversed}/${progress.total} criteria traversed; next criterion ${progress.current}/${progress.total}; reviewer report is not proof of inspection`)
  },

  'refresh-contract'() {
    const name = runName()
    const id = args._[0] ?? die('refresh-contract <task> --plan <approved-plan.json>')
    const state = loadState(name)
    const task = getTask(state, id)
    if (['done', 'skipped'].includes(task.state)) die('completed task contracts are immutable; create an explicit follow-up task')
    const source = args.plan ?? state.plan.source ?? die('refresh-contract needs --plan <approved-plan.json>')
    const plan = JSON.parse(readFileSync(resolve(source), 'utf8'))
    const matches = Array.isArray(plan.tasks) ? plan.tasks.filter((candidate) => candidate?.id === id) : []
    if (matches.length !== 1) die('approved plan must contain exactly one task ' + id)
    const fields = ['validation', 'validationMode', 'inspectionReason']
    const changes = Object.fromEntries(fields.map((field) => [field, matches[0][field]]))
    try { validationContract({ ...task, ...changes }) } catch (e) { die(e.message) }
    const comparable = value => JSON.stringify(normalizedValidation(value))
    if (fields.every((field) => comparable(task[field]) === comparable(changes[field]))) {
      log('[prumo] ' + id + ' validation contract already matches; state and attempt unchanged')
      return
    }
    const refreshBinding = phaseValidationRefreshBinding(state, task, changes)
    const authorization = task.executionAuthorization
    if (authorization) {
      task.authorizationHistory ??= []
      task.authorizationHistory.push({ ...authorization, revokedAt: new Date().toISOString(),
        revokeReason: 'refresh-contract changed this task validation contract' })
      delete task.executionAuthorization
    }
    Object.assign(task, changes)
    task.contractRevision = (task.contractRevision ?? 0) + 1
    if (refreshBinding) task.validationRefreshPlanning = refreshBinding
    saveState(name, state)
    emit(name, 'task_contract_refreshed', id, { revision: task.contractRevision, attempt: task.attempts.length, state: task.state,
      source: resolve(source), authorizationRevoked: Boolean(authorization),
      ...(refreshBinding ? { preservedPlanning: refreshBinding } : {}) })
    log('[prumo] ' + tr('{0} contract refreshed; state {1}, attempt {2} preserved; previous validation receipts are stale',
      id, task.state, task.attempts.length))
    if (authorization)
      log('[prumo] ' + tr('execution authorization revoked for {0}; ask the user to accept the changed contract before another dispatch', id))
  },

  async validate() {
    const name = runName()
    const id = args._[0] ?? die('validate <task> --ok|--failed --evidence "<text>" [--cwd <project>]')
    const requestedOk = args.ok === true ? true : args.failed === true ? false : die('pass --ok or --failed')
    if (args.summary !== undefined && (typeof args.summary !== 'string' || !args.summary.trim()))
      die('validation summary must be a nonempty string when present')
    const tail = tailLineLimit(args.tail)
    const token = randomUUID()
    const snapshot = withLock(name, () => {
      const state = loadState(name)
      if (state.runPause && !state.runPause.endedAt) die('Run is paused; resume-run explicitly. External harness processes are not interrupted.')
      const t = getTask(state, id)
      const inputErrors = []
      if (typeof args.evidence !== 'string' || !args.evidence.trim()) inputErrors.push('validation evidence must not be empty')
      if (requestedOk && inputErrors.length) try { validationDirectories(t, args.cwd) } catch (error) { inputErrors.push(error.message) }
      if (inputErrors.length) die(inputErrors.map(message => tr(message)).join('\n'))
      assertExternalBlockAction(state, id)
      if (t.state !== 'running' && t.state !== 'reviewing') die(id + ' is not running or reviewing')
      if (requestedOk) {
        assertNoOverdueQuestions(state, t)
        assertCurrentTaskScope(state, t)
        assertCurrentExecutionInputs(state, t)
      }
      const by = t.state === 'reviewing' ? 'review' : 'executor'
      if (requestedOk && (t.requireReview ?? state.plan.requireReview) !== false &&
          (by !== 'review' || !t.reviewer || t.reviewer === t.agent))
        die('passing validation requires an independent reviewer')
      const denominator = reviewDenominator(t)
      let validationProjectMismatches = []
      if (requestedOk && denominator?.inspection) {
        const progress = t.attempts.at(-1)?.reviewProgress
        const reviewer = by === 'review' ? t.reviewer : t.agent
        const stale = !progress || progress.total !== denominator.total || progress.basis !== denominator.basis ||
          progress.agent !== reviewer || progress.contractRevision !== (t.contractRevision ?? 0) ||
          progress.scopeRevision !== (t.scopeRevision ?? 0) || progress.selfReported !== true ||
          !reviewDeliveryMatches(progress, checkDelivery(state, t, state.plan.cwd))
        if (stale || progress.traversed !== denominator.total) {
          if (stale) errorLog('[prumo] ' + tr('Current review progress is missing or stale; earlier reports cannot satisfy these criteria'))
          const traversed = stale ? 0 : progress.traversed
          const missing = Array.from({ length: denominator.total }, (_, index) => index + 1).filter(step => step > traversed)
          die(tr('{0} inspection criteria are not fully traversed; missing criteria: [{1}] of {2}; record current reviewer-reported progress with review-progress {0} --step <index> --agent {3} (this is not proof of inspection)', id, missing.join(', '), denominator.total, reviewer))
        }
      }
      if (requestedOk) {
        if (state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length) {
          const reason = scopeEvidenceRequirement(t, t.attempts.at(-1)?.scopeBaseline, t.attempts.at(-1)?.concurrentScopes)
          if (reason && (!args['scope-evidence']?.trim() || by !== 'review' || !t.reviewer || t.reviewer === t.agent))
            die(tr('Independent reviewer --scope-evidence is required before validation ({0}); provide inspected paths and attribution; no checks or receipt were recorded', tr(reason)))
        }
        if (t.project && args.cwd && !sameProject(t, { project: args.cwd }))
          log('[prumo] ' + tr('WARNING: validation --cwd {0} differs from task project {1}; scope and delivery checks remain bound to the approved project', args.cwd, t.project))
        try {
          assertValidationEnvironment(t)
          validationProjectMismatches = [...new Set(validationDirectories(t, args.cwd))]
            .map(cwd => validationProjectMismatch(t, state.plan.cwd, cwd)).filter(Boolean)
          if (validationProjectMismatches.length) {
            const evidence = { agent: by === 'review' ? t.reviewer : null, evidence: args['scope-evidence'] }
            // Fora da política explícita, só os touches que mudaram no projeto aprovado contam como entrega medida.
            const paths = state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length
              ? verifyTaskScope(t, t.attempts.at(-1)?.scopeBaseline, evidence, t.attempts.at(-1)?.concurrentScopes).paths ?? []
              : changedTouches(t, state.plan.cwd)
            validationProjectEvidence(t, validationProjectMismatches, paths, evidence)
          }
        } catch (error) { die(error.message) }
      }
      // Invalide qualquer aprovação anterior antes de executar comandos, inclusive em caso de interrupção.
      t.validations.push({ ok: false, by, agent: by === 'review' ? t.reviewer : t.agent,
        evidence: args.evidence, ...(args.summary === undefined ? {} : { summary: args.summary }),
        at: new Date().toISOString(), attempt: t.attempts.length, token,
        ...(t.attempts.at(-1)?.reviewRound ? { reviewRound: t.attempts.at(-1).reviewRound } : {}),
        ...(t.planningRequired ? { planningScope: currentPlanningScope(state, t) } : {}) })
      saveState(name, state)
      emit(name, 'task_validation_started', id, { token, attempt: t.attempts.length })
      return { ...t, evidenceState: { run: state.run, plan: state.plan, tasks: state.tasks }, validationProjectMismatches,
        explicitScopeRequired: state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length > 0 }
    })
    // Testes não devem manter o bloqueio da execução: outras tarefas e o dashboard continuam utilizáveis.
    let result = { validationProjectMismatches: snapshot.validationProjectMismatches }
    let error = null
    if (requestedOk) {
      try {
        result.deliveryCheck = checkDelivery(snapshot.evidenceState, snapshot, snapshot.evidenceState.plan.cwd)
        assertReviewedDelivery(snapshot, result.deliveryCheck)
        result.numericProvenance = verifyNumericProvenance(snapshot, snapshot.evidenceState.plan.cwd)
        const previous = snapshot.validations.slice(0, -1).reverse().find(receipt =>
          receipt.by === snapshot.validations.at(-1).by && receipt.checks?.length)
        const reusablePrevious = result.numericProvenance && previous?.numericProvenance?.fingerprint !== result.numericProvenance.fingerprint ? undefined : previous
        const validationResult = await runValidation(snapshot, args.cwd, reusablePrevious, check => {
          withLock(name, () => {
            const current = getTask(loadState(name), id)
            if (current.validations.at(-1)?.token !== token || current.state !== snapshot.state ||
                current.attempts.length !== snapshot.attempts.length || current.agent !== snapshot.agent ||
                current.reviewer !== snapshot.reviewer ||
                (current.contractRevision ?? 0) !== (snapshot.contractRevision ?? 0) ||
                (current.scopeRevision ?? 0) !== (snapshot.scopeRevision ?? 0) ||
                (current.stateRevision ?? 0) !== (snapshot.stateRevision ?? 0)) return
            emit(name, 'task_check', id, { ...check, token, attempt: snapshot.attempts.length,
              by: snapshot.validations.at(-1).by })
          })
        })
        Object.assign(result, validationResult)
        if (JSON.stringify(verifyNumericProvenance(snapshot, snapshot.evidenceState.plan.cwd)) !== JSON.stringify(result.numericProvenance)) throw new Error('Provenance sources changed during validation; validate again')
        if (checkDelivery(snapshot.evidenceState, snapshot, snapshot.evidenceState.plan.cwd).fingerprint !== result.deliveryCheck.fingerprint) throw new Error('Delivery changed during validation; validate again')
        printValidationTail(result.checks ?? [], tail)
        assertValidation(snapshot, { ...result, evidence: args.evidence })
        if (snapshot.explicitScopeRequired) result.scopeCheck = verifyTaskScope(snapshot, snapshot.attempts.at(-1)?.scopeBaseline,
          snapshot.state === 'reviewing' && snapshot.reviewer ? { evidence: args['scope-evidence'], agent: snapshot.reviewer } : undefined, snapshot.attempts.at(-1)?.concurrentScopes)
        if (result.validationProjectMismatches.length && !snapshot.explicitScopeRequired)
          result.changedTouches = changedTouches(snapshot, snapshot.evidenceState.plan.cwd)
        result.validationProjectEvidence = validationProjectEvidence(snapshot, result.validationProjectMismatches,
          result.scopeCheck?.paths ?? result.changedTouches ?? snapshot.touches ?? [],
          { agent: snapshot.state === 'reviewing' ? snapshot.reviewer : null, evidence: args['scope-evidence'] })
      } catch (e) { error = e.message }
    }
    withLock(name, () => {
      const state = loadState(name)
      const t = getTask(state, id)
      const last = t.validations.at(-1)
      if (t.state !== snapshot.state || t.attempts.length !== snapshot.attempts.length ||
          t.agent !== snapshot.agent || t.reviewer !== snapshot.reviewer || last?.token !== token ||
          (t.contractRevision ?? 0) !== (snapshot.contractRevision ?? 0) ||
          (t.scopeRevision ?? 0) !== (snapshot.scopeRevision ?? 0) ||
          (t.stateRevision ?? 0) !== (snapshot.stateRevision ?? 0) ||
          JSON.stringify([t.validation, t.validationMode, t.inspectionReason]) !==
          JSON.stringify([snapshot.validation, snapshot.validationMode, snapshot.inspectionReason]))
        die('task changed during validation; result discarded — validate the current attempt again')
      if (requestedOk) {
        try { assertNoOverdueQuestions(state, t) } catch (questionError) { error ??= questionError.message }
        assertCurrentExecutionInputs(state, t)
      }
      Object.assign(last, result, { ok: requestedOk && !error, error, at: new Date().toISOString() })
      if (error) {
        if (last.summary !== undefined) last.submittedSummary = last.summary
        last.summary = tr('Validation failed: {0}', tr(error))
      }
      if (last.by === 'review') stopOpenActivity(t.attempts.at(-1), last.at)
      saveState(name, state)
      emit(name, 'task_validate', id, { ok: last.ok, by: last.by, evidence: last.evidence,
        ...(last.summary === undefined ? {} : { summary: last.summary }),
        ...(last.submittedSummary === undefined ? {} : { submittedSummary: last.submittedSummary }), error })
      log('[prumo] ' + id + ' validation recorded by ' + last.by + ': ' + (last.ok ? 'OK' : 'FAILED'))
      if (!last.ok) log('[prumo] ' + tr('Validation failed; no approval was recorded. The following summary and evidence belong to the failed validation.'))
      if (last.summary !== undefined) log('[prumo] ' + tr('Recorded summary: {0}', last.summary))
      const preview = last.evidence.split(/\r?\n/).slice(0, 5).join('\n').slice(0, 1000)
      log('[prumo] ' + tr('Recorded evidence (first 5 lines, up to 1000 characters; {0} characters total):', last.evidence.length))
      log(preview)
      if (last.scopeCheck) log('[prumo] ' + tr('Scope check: method {0}; paths: {1}; excluded paths: {2}',
        last.scopeCheck.method, (last.scopeCheck.paths ?? []).join(', ') || tr('none'),
        (last.scopeCheck.excludedPaths ?? []).join(', ') || tr('none')))
      for (const mismatch of last.validationProjectMismatches) printValidationProjectWarning(mismatch)
      if (!last.ok) log('[prumo] ' + tr(taskAuthorization(t)?.mode === 'manual' ?
        'Next: {0} stays {1} and no attempt was consumed; to redo the work, run fail {0} --reason "<reason>" and then retry {0} --confirmed-by-user' :
        'Next: {0} stays {1} and no attempt was consumed; to redo the work, run fail {0} --reason "<reason>" and then retry {0}', id, t.state))
    })
    if (error) die(error)
  },

  done() {
    const name = runName()
    const id = args._[0] ?? die('done <task>')
    const state = loadState(name)
    const t = getTask(state, id)
    if (t.state !== 'running' && t.state !== 'reviewing')
      die(`${id} is ${t.state}, not running or reviewing`)
    assertNoOverdueQuestions(state, t)
    assertCurrentTaskScope(state, t)
    assertCurrentExecutionInputs(state, t)
    const last = t.validations.at(-1)
    if (!last || !last.ok || last.attempt !== t.attempts.length)
      die(`${id} has no passing validation for the current attempt — validate first`)
    if (t.planningRequired && last.planningScope !== currentPlanningScope(state, t))
      die('execution scope changed after validation — validate the current scope again')
    /* O martelo pertence ao revisor. Uma validação que o executor registrou sobre seu próprio
       trabalho é um autorrelato, e esse é exatamente o motivo pelo qual a divisão de papéis não o considera. */
    if ((t.requireReview ?? state.plan.requireReview) !== false && last.by !== 'review')
      die(`${id} was validated by the ${last.by ?? 'executor'}, not a reviewer — run \`review ${id} --agent <name>\` first`)
    if (last.by === 'review' && (!t.reviewer || last.agent !== t.reviewer || t.reviewer === t.agent))
      die('passing validation requires the current independent reviewer')
    try { assertValidation(t, last) } catch (e) { die(e.message) }
    if (state.plan.scopePolicy === 'explicit' || externalTouchPaths(t).length) {
      try {
        const scope = verifyTaskScope(t, t.attempts.at(-1)?.scopeBaseline,
          last.scopeCheck?.method === 'independent-review' && last.scopeCheck.agent === t.reviewer ? last.scopeCheck :
            last.scopeCheck?.independentEvidence?.agent === t.reviewer ? last.scopeCheck.independentEvidence : undefined, t.attempts.at(-1)?.concurrentScopes)
        if (scope.method === 'git' && scope.fingerprint !== last.scopeCheck?.fingerprint &&
            scope.legacyFingerprint !== last.scopeCheck?.fingerprint &&
            scope.baselineOrderFingerprint !== last.scopeCheck?.fingerprint &&
            scope.newFilesFirstFingerprint !== last.scopeCheck?.fingerprint) {
          /* Os caminhos são os que diferem da linha de base da tentativa; o recibo da validação não guarda
             conteúdo por arquivo, então a recusa não afirma quais deles mudaram depois da validação. */
          const changes = tr('Delivery changed after scope validation; validate again') +
            (scope.paths.length ? '. ' + tr('Delivery paths compared with the attempt baseline: {0}', scope.paths.join(', ')) : '')
          die(scope.excludedPaths.length ? changes + '. ' + scopeAttributionHint(id, scope.excludedPaths) : changes)
        }
      } catch (error) {
        die(error.message + (error.concurrentPaths?.length ? ' ' + scopeAttributionHint(id, error.concurrentPaths) : ''))
      }
    }
    try {
      const delivery = checkDelivery(state, t, state.plan.cwd)
      if (last.deliveryCheck && delivery.fingerprint !== last.deliveryCheck.fingerprint) die('Delivery changed after validation; validate again')
      if (JSON.stringify(verifyNumericProvenance(t, state.plan.cwd)) !== JSON.stringify(last.numericProvenance ?? null)) die('Provenance changed after validation; validate again')
    } catch (error) { die(error.message) }
    const previouslyEligible = eligibleDiscussionPhases(state)
    const slotsBeforeDone = executionSlots(state)
    const mismatches = last.validationProjectMismatches ?? [...new Set(last.checks.map(check => check.cwd))]
      .map(cwd => validationProjectMismatch(t, state.plan.cwd, cwd)).filter(Boolean)
    try { validationProjectEvidence(t, mismatches, last.scopeCheck?.paths ?? last.changedTouches ?? t.touches ?? [], last.validationProjectEvidence) }
    catch (error) { die(error.message) }
    for (const mismatch of mismatches) printValidationProjectWarning(mismatch)
    t.state = 'done'
    t.attempts.at(-1).endedAt = new Date().toISOString()
    t.attempts.at(-1).result = 'done'
    markAuditDecisionIfClosed(state)
    saveState(name, state)
    emit(name, 'task_done', id, { agent: t.agent })
    const unlocked = Object.values(derive(state)).filter(
      (o) => ['ready_to_plan', 'ready'].includes(o.effective) && o.deps.includes(id),
    )
    log(`[prumo] ${id} done${unlocked.length ? ` — unlocked: ${unlocked.map((u) => u.id).join(', ')}` : ''}`)
    announceNewlyEligiblePhases(name, previouslyEligible, state, 'done')
    announceFreedSlot(name, state, id, 'done', slotsBeforeDone)
    printDispatchSuggestions(state)
    printSecurityAuditNotice(state)
  },

  fail() {
    const name = runName()
    const id = args._[0] ?? die('fail <task> --reason "<text>"')
    const state = loadState(name)
    const t = getTask(state, id)
    if (t.state !== 'running' && t.state !== 'reviewing')
      die(`${id} is ${t.state}, not running or reviewing`)
    const failedFrom = t.state
    t.state = 'failed'
    const a = t.attempts.at(-1)
    a.endedAt = new Date().toISOString()
    a.result = 'failed'
    a.reason = args.reason ?? ''
    a.failedFrom = failedFrom
    a.planDefect = args['plan-defect'] === true
    saveState(name, state)
    emit(name, 'task_fail', id, { reason: args.reason ?? '', attempt: t.attempts.length,
      failedFrom, planDefect: a.planDefect })
    log(`[prumo] ${id} failed (attempt ${t.attempts.length}): ${args.reason ?? ''}`)
  },

  retry() {
    const name = runName()
    const id = args._[0] ?? die('retry <task>')
    const state = loadState(name)
    const t = getTask(state, id)
    if (t.state !== 'failed') die(`${id} is ${t.state}, not failed`)
    assertReauthorizedAfterContractChange(t)
    const retryConfirmation = manualDispatchConfirmation(t, 'manual authorization for {0} requires --confirmed-by-user before retry')
    assertApprovedRetrySource(state, id)
    const cap = t.maxAttempts ?? MAX_ATTEMPTS_SOFT
    if (retryCapReached(t) && !args.force) {
      // O limite contém loops de falha; achados reais da revisão podem justificar seguir, mas a decisão é do usuário.
      const command = `engine.mjs retry ${id} --force --run ${name}${retryConfirmation ? ' --confirmed-by-user' : ''}`
      die([tr('{0} already has {1} attempts (cap {2}) — escalate instead, or --force', id, t.attempts.length, cap),
        tr('The attempt cap stops repeated failures from looping; real findings from independent review can justify another attempt, but only the user decides.'),
        tr('Failure history of {0}:', id),
        ...t.attempts.map((a, i) => tr('  attempt {0} ({1}): {2}', i + 1, a.result,
          a.reason || a.redoRequest?.reason || tr('no reason recorded'))),
        tr('If the user agrees, continue beyond the cap with: {0}', command),
        tr('Ask the user: {0} failed {1} times for the reasons above. Authorize one more attempt beyond the cap of {2}?', id, t.attempts.length, cap),
      ].join('\n'))
    }
    const failed = t.attempts.at(-1)
    recordManualConfirmation(failed, 'retry', retryConfirmation)
    const planningSkipped = currentPlanningSkip(state, t)
    const planSourceAttempt = t.taskPlan?.attempt
    const reuse = Boolean(planningSkipped || (t.planningRequired && failed?.failedFrom === 'reviewing' && !failed.planDefect &&
      typeof failed.reason === 'string' && failed.reason.trim() && Number.isSafeInteger(planSourceAttempt) &&
      hasCurrentTaskScope(state, t, planSourceAttempt)))
    if (reuse) {
      const attempt = t.attempts.length + 1
      t.retryPlan = {
        ...(planningSkipped ? { skippedPlanning: true } : { planSourceAttempt }),
        failedAttempt: t.attempts.length, attempt, reason: failed.reason,
        ...(!planningSkipped ? { discoveryDigest: t.discovery?.digest,
          planContext: t.taskPlan.context, planScope: t.taskPlan.scope } : {}),
        context: planningContext(state, t, { attempt }),
        scope: planningContext(state, t, { scopeOnly: true, attempt }),
      }
    } else {
      delete t.retryPlan
      if (t.taskPlan?.phaseId && failed?.planDefect) t.phasePlanDefect = true
    }
    t.state = 'pending'
    t.agent = null
    t.reviewer = null
    saveState(name, state)
    emit(name, 'task_retry', id, { nextAttempt: t.attempts.length + 1,
      reusedPlan: Boolean(reuse && !planningSkipped), reusedPlanningSkip: Boolean(planningSkipped),
      ...(retryConfirmation ? { manualRetryConfirmation: retryConfirmation } : {}),
      ...(reuse ? { reason: failed.reason, ...(!planningSkipped ? { planSourceAttempt } : {}),
        failedAttempt: t.attempts.length } : {}) })
    log(`[prumo] ${id} back to pending (attempt ${t.attempts.length + 1} when started; ${tr(planningSkipped ? 'approved planning skip reused' : reuse ? 'approved plan reused' : 'planning required')})`)
    if (reuse && !planningSkipped) log('[prumo] reused recorded plan: ' + JSON.stringify(recordedPlanIdentity(t)))
  },

  'discard-plan'() {
    const name = runName(), id = args._[0], state = loadState(name), task = getTask(state, id)
    if (!['pending', 'failed', 'blocked'].includes(task.state) || ['running', 'reviewing'].includes(task.stateBeforeBlock))
      die(tr('{0} has active or terminal execution; use the existing execution recovery flow instead of discarding its plan', id))
    if (!task.taskPlan) die(tr('{0} has no task plan to discard', id))
    const phase = state.phaseWorkflows?.[task.phase]
    if ([phase?.discussionAttempts?.at(-1), phase?.planningAttempts?.at(-1)].some(round => round && !round.endedAt && round.targets.includes(id)))
      die(tr('{0} has assigned work; use block to preserve its active return path', id))
    const decision = { ...explicitSkipDecision('discard-plan'), decision: 'discarded', plan: task.taskPlan,
      planningSkipId: task.planningSkips?.at(-1)?.decisionId ?? null }
    task.planningDiscardHistory ??= []
    task.planningDiscardHistory.push(decision)
    delete task.taskPlan
    delete task.validationRefreshPlanning
    saveState(name, state)
    emit(name, 'task_plan_discarded', id, { reason: decision.reason, decisionId: decision.decisionId, confirmedByUser: true })
    log('[prumo] ' + tr('Plan discarded for {0}; recorded history was preserved and new planning is required', id))
  },

  'redo-execution'() {
    const name = runName(), id = args._[0], state = loadState(name), task = getTask(state, id)
    if (!['running', 'reviewing'].includes(task.state)) die(tr('{0} needs active execution or review before redoing execution', id))
    const decision = explicitRedoDecision('execution', task)
    assertApprovedRetrySource(state, id)
    const cap = task.maxAttempts ?? MAX_ATTEMPTS_SOFT
    if (task.attempts.length >= cap && !args.force) die(`${id} already has ${task.attempts.length} attempts (cap ${cap}) — escalate instead, or --force`)
    const attempt = task.attempts.at(-1)
    if (!attempt || attempt.endedAt || attempt.result || (attempt.kind === 'review-only' ? attempt.agent !== null : attempt.agent !== task.agent))
      die(tr('{0} has no matching open execution attempt', id))
    const skipped = currentPlanningSkip(state, task)
    const reuse = Boolean(skipped || task.planningRequired && Number.isSafeInteger(task.taskPlan?.attempt) && hasCurrentTaskScope(state, task))
    Object.assign(decision, { nextAttempt: task.attempts.length + 1,
      scope: planningContext(state, task, { scopeOnly: true, attempt: task.attempts.length }) })
    if (reuse) task.retryPlan = {
      ...(skipped ? { skippedPlanning: true } : { planSourceAttempt: task.taskPlan.attempt,
        discoveryDigest: task.discovery?.digest, planContext: task.taskPlan.context, planScope: task.taskPlan.scope }),
      sourceAttempt: task.attempts.length, attempt: decision.nextAttempt, redoDecisionId: decision.decisionId, reason: decision.reason,
      context: planningContext(state, task, { attempt: decision.nextAttempt }),
      scope: planningContext(state, task, { scopeOnly: true, attempt: decision.nextAttempt }),
    }
    else delete task.retryPlan
    stopOpenActivity(attempt, decision.at)
    Object.assign(attempt, { endedAt: decision.at, result: 'cancelled', redoRequest: decision })
    task.state = 'pending'
    task.agent = null; task.reviewer = null
    task.stateRevision = (task.stateRevision ?? 0) + 1
    saveState(name, state)
    emit(name, 'task_execution_redo_requested', id, { ...decision, reusedPlan: reuse && !skipped, reusedPlanningSkip: Boolean(skipped) })
    log('[prumo] ' + tr('{0} execution redo recorded; the previous attempt remains in history and the next attempt requires start', id))
  },

  'redo-review'() {
    const name = runName(), id = args._[0], state = loadState(name), task = getTask(state, id)
    if (task.state !== 'reviewing') die(tr('{0} needs an active review before redoing review', id))
    const decision = explicitRedoDecision('review', task)
    const reviewer = args.agent ?? task.reviewer
    if (!reviewer || reviewer === task.agent) die('passing validation requires the current independent reviewer')
    assertReauthorizedAfterContractChange(task)
    const confirmation = manualDispatchConfirmation(task, 'manual authorization for {0} requires --confirmed-by-user before dispatch')
    assertCurrentTaskScope(state, task); assertCurrentExecutionInputs(state, task)
    assertAvailable(state, task, 'reviewing', reviewer)
    const attempt = task.attempts.at(-1)
    if (!attempt || attempt.endedAt || attempt.result || (attempt.kind === 'review-only' ? attempt.agent !== null : attempt.agent !== task.agent))
      die(tr('{0} has no matching open execution attempt', id))
    const delivery = checkDelivery(state, task, state.plan.cwd), baseline = attempt.reviewDelivery
    if (baseline && (baseline.contentFingerprint ? baseline.contentFingerprint !== delivery.contentFingerprint : baseline.fingerprint !== delivery.fingerprint))
      die(tr('{0} delivery changed after the review started; redo execution before requesting another review', id))
    const previousRound = attempt.reviewRound ?? 1
    attempt.reviewRoundHistory ??= []
    attempt.reviewRoundHistory.push({ n: previousRound, reviewer: task.reviewer,
      startedAt: attempt.reviewRoundStartedAt ?? attempt.reviewStartedAt ?? null, endedAt: decision.at,
      result: 'superseded', decision, ...(attempt.reviewProgress ? { progress: structuredClone(attempt.reviewProgress) } : {}) })
    stopOpenActivity(attempt, decision.at)
    attempt.reviewRound = previousRound + 1; attempt.reviewRoundStartedAt = decision.at
    attempt.reviewStartedAt = decision.at
    task.reviewer = reviewer; attempt.reviewer = reviewer
    reviewProgressRecord(task, reviewer, reviewDenominator(task), delivery)
    recordManualConfirmation(attempt, 'review', confirmation)
    task.stateRevision = (task.stateRevision ?? 0) + 1
    task.validations.push({ kind: 'review-reset', ok: false, by: 'user', confirmedByUser: true,
      reason: decision.reason, at: decision.at, attempt: task.attempts.length, reviewRound: attempt.reviewRound,
      token: decision.decisionId, requestedReviewer: reviewer })
    saveState(name, state)
    emit(name, 'task_review_redo_requested', id, { ...decision, reviewer, reviewRound: attempt.reviewRound })
    log('[prumo] ' + tr('{0} review round {1} opened; previous verdicts remain in history and a new validation is required', id, attempt.reviewRound))
  },

  defer() { return commands.block() },

  block() {
    const name = runName()
    const id = args._[0] ?? die('block <task> --reason "<text>"')
    const state = loadState(name)
    const t = getTask(state, id)
    const question = args.question === undefined ? undefined :
      typeof args.question === 'string' && args.question.trim() ? args.question.trim() : die(tr('block --question must be nonempty'))
    const options = args.option === undefined ? undefined :
      (Array.isArray(args.option) ? args.option : [args.option]).map(value => typeof value === 'string' && value.trim() ? value.trim() :
        die(tr('block --option values must be nonempty')))
    if (options && question === undefined && !t.blockQuestion)
      die(tr('block --option requires --question'))
    if (['done', 'skipped'].includes(t.state)) die('completed tasks cannot be paused')
    if (cmd === 'defer') {
      if (!['pending', 'failed', 'blocked'].includes(t.state) || ['running', 'reviewing', 'planning', 'discussing'].includes(t.stateBeforeBlock))
        die(tr('{0} has assigned work; use block to preserve its active return path', id))
      if (typeof args.reason !== 'string' || !args.reason.trim()) die('defer needs --reason <text>')
      if (state.plan.planningMode === 'phase') t.phaseDeferred ??= { individualPlanning: t.individualPlanning === true }
    }
    const alreadyBlocked = t.state === 'blocked'
    if (cmd === 'pause-replanning' && (!t.planningRequired || !['running', 'reviewing'].includes(t.stateBeforeBlock ?? t.state) || t.blockQuestion))
      die('pause-replanning requires an active attempt needing a revised plan, without an external question')
    if (t.state === 'planning') closePlanning(t, 'blocked')
    if (t.state === 'discussing') closeDiscussion(t, 'blocked')
    if (!alreadyBlocked) t.stateBeforeBlock = t.state
    t.stateRevision = (t.stateRevision ?? 0) + 1
    t.state = 'blocked'
    t.blockKind = cmd === 'pause-replanning' ? 'replan' : 'external'
    if (cmd === 'pause-replanning' && state.plan.planningMode === 'phase' && t.phase) t.individualPlanning = true
    t.blockReason = args.reason ?? ''
    if (question !== undefined) {
      if (t.blockQuestion !== question && options === undefined) delete t.blockOptions
      t.blockQuestion = question
    }
    if (options !== undefined) t.blockOptions = [...new Set(options)]
    excludeBlockedPhaseTask(state, t)
    saveState(name, state)
    emit(name, alreadyBlocked ? 'task_block_updated' : 'task_block', id, { reason: args.reason ?? '', blockKind: t.blockKind,
      ...(t.blockQuestion ? { question: t.blockQuestion } : {}), ...(t.blockOptions ? { options: t.blockOptions } : {}) })
    log(cmd === 'defer' ? '[prumo] ' + tr('{0} deferred; other eligible phase tasks can continue planning', id) : `[prumo] ${id} blocked: ${args.reason ?? ''}`)
  },

  'pause-replanning'() { commands.block() },

  'recover-replanning'() {
    const name = runName()
    const id = args._[0] ?? die('recover-replanning <task> --check|--confirmed-by-user')
    const state = loadState(name)
    const task = getTask(state, id)
    let proof
    try {
      const events = readFileSync(eventsPath(name), 'utf8').split(/\r?\n/)
        .filter(line => line.trim()).map(line => JSON.parse(line))
      const discussion = currentDiscussion(state, task)
      proof = replanningRecovery(task, events, planningContext(state, task), Boolean(discussion))
    } catch (error) { die(tr(error.message)) }
    if (args.check) {
      log('[prumo] ' + tr('Replanning recovery verified; no state changed: {0}', JSON.stringify(proof)))
      return
    }
    if (!args['confirmed-by-user']) die(tr('recover-replanning requires --confirmed-by-user; inspect --check first'))
    const backup = `state.pre-replanning-recovery-${randomUUID()}.json`
    writeAtomicState(join(runDir(name), backup), readFileSync(join(runDir(name), 'state.json'), 'utf8'))
    Object.assign(task, { stateBeforeBlock: proof.stateBeforeBlock, blockKind: proof.blockKind, blockReason: proof.blockReason })
    saveState(name, state)
    emit(name, 'task_replanning_recovered', id, { ...proof, backup, confirmedByUser: true })
    log('[prumo] ' + tr('Replanning pause recovered; plan the current contract before explicitly resuming the original attempt; backup: {0}', backup))
  },

  unblock() {
    const name = runName()
    const id = args._[0] ?? die('unblock <task> [--reviewer <agent>]')
    const state = loadState(name)
    const t = getTask(state, id)
    if (t.state !== 'blocked') die(id + ' is ' + t.state + ', not blocked')
    const answer = args.answer === undefined ? undefined :
      typeof args.answer === 'string' && args.answer.trim() ? args.answer.trim() : die(tr('unblock --answer must be nonempty'))
    if (t.blockQuestion && answer === undefined) die(tr('unblock needs --answer to resolve the current block question'))
    if (!t.blockQuestion && answer !== undefined) die(tr('unblock --answer requires a current block question'))
    // Tarefas legadas não iniciadas podem voltar a pending; nunca adivinhe a fase de uma tentativa existente.
    const previous = unblockPrevious(t)
    if (!['pending', 'discussing', 'planning', 'running', 'reviewing', 'failed'].includes(previous))
      die('cannot restore stateBeforeBlock; inspect the recorded history before repairing this task')
    const handoff = args.reviewer !== undefined
    if (handoff && !['running', 'reviewing'].includes(previous))
      die('direct review requires a paused active attempt; pending/failed tasks cannot bypass start/retry')
    const { needsReplanning, target } = unblockTarget(state, t, handoff)
    if (needsReplanning && handoff) die('approved scope needs current planning before review')
    if (['running', 'reviewing'].includes(target)) assertReauthorizedAfterContractChange(t)
    const dispatchConfirmation = ['running', 'reviewing'].includes(target) ?
      manualDispatchConfirmation(t, 'manual authorization for {0} requires --confirmed-by-user to resume execution') : null
    const reviewer = handoff ? args.reviewer : t.reviewer
    // Entre as conferências da retomada só mudam revisor e horários, que a conferência da entrega não lê: uma captura
    // basta para o portão da passagem à revisão e para o registro do progresso.
    let delivery
    const currentDelivery = () => delivery ??= checkDelivery(state, t, state.plan.cwd)
    if (target === 'planning') {
      const round = t.planningAttempts?.at(-1)
      if (!round || round.result !== 'blocked' || round.agent !== t.planner)
        die('cannot resume planning without its paused round and original planner')
      assertAvailable(state, t, target, t.planner)
      beginPlanning(state, t, t.planner, round.context)
    }
    if (target === 'running' || target === 'reviewing') {
      const attempt = t.attempts.at(-1)
      if (!attempt || attempt.endedAt || attempt.result || !t.agent || attempt.agent !== t.agent)
        die('cannot resume without an open attempt and its original executor')
      assertCurrentTaskScope(state, t)
      assertCurrentExecutionInputs(state, t)
      if (target === 'reviewing' && reviewer === t.agent)
        die('passing validation requires an independent reviewer')
      assertAvailable(state, t, target, target === 'reviewing' ? reviewer : t.agent)
      recordManualConfirmation(t.attempts.at(-1), 'resume', dispatchConfirmation)
      if (handoff) { try { currentDelivery() } catch (error) { die(error.message) } }
      if (handoff && reviewer !== t.reviewer) {
        t.reviewer = reviewer
        attempt.reviewer = reviewer
        attempt.reviewStartedAt = new Date().toISOString()
      }
    }
    let reviewDenom
    if (target === 'reviewing') {
      const attempt = t.attempts.at(-1)
      reviewDenom = reviewDenominator(t)
      const progress = attempt.reviewProgress
      if (!progress || progress.agent !== reviewer || progress.total !== reviewDenom?.total ||
          progress.basis !== reviewDenom?.basis || progress.contractRevision !== (t.contractRevision ?? 0) ||
          progress.scopeRevision !== (t.scopeRevision ?? 0) ||
          !reviewDeliveryMatches(progress, currentDelivery()))
        reviewProgressRecord(t, reviewer, reviewDenom, currentDelivery())
    }
    if (state.plan.scopePolicy === 'explicit' && (target === 'running' || target === 'reviewing')) t.attempts.at(-1).concurrentScopes = recordConcurrentScopes(state, t, true)
    t.state = target
    if (t.phaseDeferred) {
      t.individualPlanning = t.phaseDeferred.individualPlanning
      delete t.phaseDeferred
    }
    t.blockHistory ??= []
    t.blockHistory.push({ reason: t.blockReason ?? '', ...(t.blockQuestion ? { question: t.blockQuestion } : {}),
      ...(answer !== undefined ? { answer } : {}), at: new Date().toISOString() })
    delete t.blockReason
    delete t.blockKind
    delete t.blockQuestion
    delete t.blockOptions
    delete t.stateBeforeBlock
    // Resolving an external decision does not discard the internal return path
    // of the execution attempt that was already being replanned.
    if (target === 'planning' && t.planningReturn) Object.assign(t, t.planningReturn)
    if (needsReplanning) {
      t.blockKind = 'replan'
      t.blockReason = 'approved scope needs current planning'
      t.stateBeforeBlock = previous
      if (state.plan.planningMode === 'phase' && t.phase) t.individualPlanning = true
    }
    saveState(name, state)
    emit(name, 'task_unblock', id, { state: target, agent: target === 'reviewing' ? t.reviewer : target === 'planning' ? t.planner : t.agent,
      attempt: t.attempts.length, ...(answer !== undefined ? { answer } : {}),
      ...(target === 'reviewing' && reviewDenom ? { current: 1, total: reviewDenom.total, basis: reviewDenom.basis } : {}),
      ...(dispatchConfirmation ? { manualDispatchConfirmation: dispatchConfirmation } : {}) })
    if (needsReplanning)
      log('[prumo] ' + tr('external block resolved for {0}; replanning is still required before returning to {1}; use begin-discussion {0}, plan-task {0}, finish-planning {0}, then unblock {0}; attempt and history preserved', id, previous))
    else log('[prumo] ' + id + ' unblocked to ' + target + '; attempt ' + t.attempts.length + ' preserved; no agent dispatched')
    const executedStep = t.attempts.at(-1)?.executionStep ?? 1
    if (target === 'reviewing' && t.taskPlan?.steps?.length > 1 && executedStep < t.taskPlan.steps.length && (missingExecutionSteps(t)?.length ?? 1))
      log(`[prumo] WARNING: executor progress stayed at ${executedStep}/${t.taskPlan.steps.length}; the position is not proof of completed work`)
    if (target === 'reviewing') printMissingExecutionSteps(t)
  },

  skip() {
    const name = runName()
    const id = args._[0] ?? die('skip <task> --reason "<text>"')
    const state = loadState(name)
    const t = getTask(state, id)
    if (['done', 'skipped'].includes(t.state)) die(`${id} is already terminal`)
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : die('skip requires --reason <text>')
    const previouslyEligible = eligibleDiscussionPhases(state)
    if (t.state === 'planning') closePlanning(t, 'skipped')
    if (t.state === 'discussing') closeDiscussion(t, 'skipped')
    t.state = 'skipped'
    t.skipReason = reason
    const phaseDiscussion = reconcileSkippedPhaseDiscussion(state, t)
    const attempt = t.attempts?.at(-1)
    if (attempt && !attempt.endedAt && !attempt.result) {
      attempt.endedAt = new Date().toISOString()
      attempt.result = 'skipped'
      attempt.reason = reason
    }
    markAuditDecisionIfClosed(state)
    saveState(name, state)
    emit(name, 'task_skip', id, { reason })
    if (phaseDiscussion) {
      emit(name, 'phase_discussion_target_skipped', id, phaseDiscussion)
      log('[prumo] ' + (phaseDiscussion.closed ?
        tr('phase {0} discussion closed after skipping {1}: no active targets remain', phaseDiscussion.phase, id) :
        tr('phase {0} discussion continues without skipped task {1}; remaining targets: {2}', phaseDiscussion.phase, id, phaseDiscussion.remainingTargets.join(', '))))
    }
    log(`[prumo] ${id} skipped: ${reason}`)
    for (const dependent of Object.values(state.tasks).filter(task => task.deps?.includes(t.id))) {
      if (['done', 'skipped'].includes(dependent.state)) {
        log('[prumo] ' + tr(dependent.state === 'done' ? 'Dependent {0}: already completed' : 'Dependent {0}: already skipped', dependent.id))
        continue
      }
      const waiting = dependent.deps.filter(dep => !['done', 'skipped'].includes(state.tasks[dep]?.state))
      log('[prumo] ' + (waiting.length ? tr('Dependent {0}: waiting on dependencies {1}', dependent.id, waiting.join(', ')) :
        tr('Dependent {0}: dependencies satisfied; discussion, planning and authorization may still apply', dependent.id)))
    }
    announceNewlyEligiblePhases(name, previouslyEligible, state, 'skip')
    printDispatchSuggestions(state)
    printSecurityAuditNotice(state)
  },

  note() {
    const name = runName()
    const id = args._[0] ?? die('note <task> --text "<text>"')
    const text = args.text
    if (typeof text !== 'string' || !text.trim()) die('note needs a nonempty --text "<text>"')
    const state = loadState(name)
    const t = getTask(state, id)
    t.notes.push({ text, at: new Date().toISOString() })
    saveState(name, state)
    emit(name, 'task_note', id, { text })
    const characters = Array.from(text).length
    log(`[prumo] ${id} note recorded (${characters} ${tr(characters === 1 ? 'character' : 'characters')})`)
  },

  'activity-start'() {
    const name = runName()
    const id = args._[0] ?? die(tr('activity-start <id> --scope task|phase --role discussion|planning|execution|review --agent <name>'))
    const scope = args.scope ?? 'task'
    const role = args.role
    const agent = args.agent
    if (scope === 'run') return runActivity('start', name, id, role, agent)
    if (!['task', 'phase'].includes(scope) || !['discussion', 'planning', 'execution', 'review'].includes(role) ||
        typeof agent !== 'string' || !agent.trim()) die(tr('activity-start needs a valid scope, role and nonempty agent'))
    if (scope === 'phase' && !['discussion', 'planning'].includes(role)) die(tr('phase activity supports discussion or planning only'))
    const state = loadState(name)
    const target = scope === 'phase' ? getPhase(state, id) : getTask(state, id)
    if (role === 'execution' && currentStageSkip(state, target, role)) die(tr('Execution is dispensed for {0}; follow the remaining review stage', id))
    const worker = phaseActivityWorker(state, id, scope, role, agent)
    const expectedState = { discussion: 'discussing', planning: 'planning', execution: 'running', review: 'reviewing' }[role]
    if (!worker && target.state !== expectedState) die(tr('{0} must be {1} to start {2} activity', id, expectedState, role))
    const owner = worker ?? (role === 'discussion' ? target.discussionAttempts?.at(-1) : role === 'planning' ?
      target.planningAttempts?.at(-1) : target.attempts?.at(-1))
    if (!owner || owner.endedAt) die(tr('{0} has no current {1} activity round', id, role))
    const expectedAgent = worker?.agent ?? (role === 'planning' ? target.planner : role === 'execution' ? target.agent :
      role === 'review' ? target.reviewer : owner.agent ?? owner.activityAgent)
    if (expectedAgent && expectedAgent !== agent) die(tr('{0} {1} activity belongs to {2}', id, role, expectedAgent))
    if (owner.activityIntervals?.some(interval => !interval.endedAt)) die(tr('{0} already has active work', id))
    if (owner.activityTiming !== 'explicit') {
      owner.activityTiming = 'explicit'
      owner.activityLegacy = true
      owner.activityIntervals = []
    }
    if (role === 'discussion') owner.activityAgent ??= agent
    owner.activityIntervals ??= []
    owner.activityIntervals.push({ role, agent, startedAt: new Date().toISOString() })
    saveState(name, state)
    emit(name, 'activity_start', id, { scope, role, agent })
    log('[prumo] ' + tr('{0} {1} activity started by {2}', id, role, agent))
  },

  'activity-stop'() {
    const name = runName()
    const id = args._[0] ?? die(tr('activity-stop <id> --scope task|phase --role discussion|planning|execution|review --agent <name>'))
    const scope = args.scope ?? 'task'
    const role = args.role
    const agent = args.agent
    if (scope === 'run') return runActivity('stop', name, id, role, agent)
    if (!['task', 'phase'].includes(scope) || !['discussion', 'planning', 'execution', 'review'].includes(role) ||
        typeof agent !== 'string' || !agent.trim()) die(tr('activity-stop needs a valid scope, role and nonempty agent'))
    if (scope === 'phase' && !['discussion', 'planning'].includes(role)) die(tr('phase activity supports discussion or planning only'))
    const state = loadState(name)
    const target = scope === 'phase' ? getPhase(state, id) : getTask(state, id)
    const owner = phaseActivityWorker(state, id, scope, role, agent, true) ?? (role === 'discussion' ? target.discussionAttempts?.at(-1) : role === 'planning' ?
      target.planningAttempts?.at(-1) : target.attempts?.at(-1))
    const closed = owner?.activityIntervals?.findLast(interval => interval.role === role && interval.agent === agent)
    if (closed?.endedAt) {
      log('[prumo] ' + (closed.endedBy ? tr('{0} {1} activity by {2} already ended at {3} by {4}', id, role, agent, closed.endedAt, closed.endedBy) :
        tr('{0} {1} activity by {2} already ended at {3}', id, role, agent, closed.endedAt)))
      return
    }
    const open = owner?.activityIntervals?.findLast(interval => !interval.endedAt)
    if (!open || open.role !== role || open.agent !== agent) die(tr('{0} has no active {1} work by {2}', id, role, agent))
    open.endedAt = new Date().toISOString()
    open.endedBy = cmd
    saveState(name, state)
    emit(name, 'activity_stop', id, { scope, role, agent })
    log('[prumo] ' + tr('{0} {1} activity stopped by {2}', id, role, agent))
  },

  'audit-propose'() {
    const state = loadState(runName())
    const contract = auditAction(() => proposeAuditContract(state, args.environment, { allowInProgress: args['allow-in-progress'] === true, staging: args.staging, production: args.production }))
    const text = JSON.stringify(contract, null, 2) + '\n'
    if (!args.out) return console.log(text.trimEnd())
    try { writeFileSync(resolve(args.out), text, { flag: 'wx' }) } catch (error) { refuseOutput(error, args.out) }
    log('[prumo] ' + resolve(args.out))
  },

  'audit-enable'() {
    const name = runName(), state = loadState(name)
    if (args['confirmed-by-user'] !== true) die(tr('audit-enable requires --confirmed-by-user'))
    state.securityAudit = auditAction(() => enableAudit(state, new Date().toISOString()))
    saveState(name, state); emit(name, 'security_audit_enabled', null, {})
    log('[prumo] ' + tr('security audit pre-authorized for this run'))
    printSecurityAuditNotice(state)
  },

  'audit-skip'() {
    const name = runName(), state = loadState(name)
    if (args['confirmed-by-user'] !== true) die(tr('audit-skip requires --confirmed-by-user'))
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : die(tr('audit-skip requires --reason <text>'))
    state.securityAudit = auditAction(() => skipAudit(state, reason, new Date().toISOString()))
    const next = state.securityAudit
    // Recusar as correções de uma varredura antecipada não dispensa a auditoria final, e a mensagem diz isso.
    const declined = next.state !== 'skipped'
    saveState(name, state); emit(name, 'security_audit_skipped', null, { reason, ...(declined ? { decision: next.correctionDecision } : {}) })
    log('[prumo] ' + tr(next.state === 'done' ? 'security audit completed without correction tasks: {0}' : declined ? 'corrections of the early scan declined; the final security audit remains, run audit-skip again to dispense with it too: {0}' : 'security audit skipped: {0}', reason))
  },

  'audit-start'() {
    const name = runName(), state = loadState(name)
    if (args['confirmed-by-user'] !== true) die(tr('audit-start requires --confirmed-by-user'))
    const agent = typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : die(tr('audit-start requires --agent <auditor>'))
    if (openQaReview(state)?.agent.toLowerCase() === agent.toLowerCase()) die(tr('{0} is already assigned to an active Spec QA review', agent))
    if (typeof args.environment !== 'string' || !args.environment.trim()) die(tr('audit-start requires --environment <local URL>'))
    let contract
    if (args.contract !== undefined) {
      try { contract = JSON.parse(readFileSync(resolve(args.contract), 'utf8').replace(/^\uFEFF/, '')) } catch (error) { die(error.message) }
      if (!contract || typeof contract !== 'object' || Array.isArray(contract)) die(tr('Invalid audit contract'))
    }
    const occ = occupancy(state)
    const { audit, attempt } = auditAction(() => startAudit(state, { agent, environment: args.environment, contract, at: new Date().toISOString(), dispatchOwners, used: occ.busy.length, cap: occ.cap, allowInProgress: args['allow-in-progress'] === true }))
    state.securityAudit = audit
    saveState(name, state)
    emit(name, 'security_audit_start', null, { agent, environment: attempt.environment, attempt: attempt.n })
    log('[prumo] ' + tr('security audit {0} started by {1} against {2}', attempt.n, agent, attempt.environment))
    log('[prumo] ' + tr('Dispatch the auditor with: node "{0}" brief --role security --run "{1}"; mark activity with activity-start security-audit --scope run --role security --agent {2}', fileURLToPath(import.meta.url), state.run, agent))
  },

  'audit-finish'() {
    const name = runName(), state = loadState(name), attempt = openAuditAttempt(state)
    if (!attempt) die(tr('there is no running security audit'))
    if (typeof args.report !== 'string' || !args.report.trim()) die(tr('audit-finish requires --report <report.json>'))
    let bytes
    try { bytes = readFileSync(resolve(args.report)) } catch (error) { die(tr('cannot read the audit report: {0}', error.message)) }
    let report
    try { report = JSON.parse(bytes.toString('utf8').replace(/^﻿/, '')) } catch (error) { die(tr('the audit report is not valid JSON: {0}', error.message)) }
    let findings
    try { findings = validateAuditReport(report, state, attempt) } catch (error) { die(tr('invalid audit report: {0}', refusalText(error, tr))) }
    const counts = recordAuditReport(state, attempt, { report, findings, path: resolve(args.report), digest: createHash('sha256').update(bytes).digest('hex'), at: new Date().toISOString() })
    saveState(name, state)
    emit(name, 'security_audit_finish', null, { attempt: attempt.n, result: attempt.result, counts, digest: attempt.report.digest, ...proofCounts(attempt) })
    log('[prumo] ' + tr('security audit {0} finished: {1}; findings {2}', attempt.n, attempt.result, JSON.stringify(counts)))
    printReportFollowUp(state, attempt)
    printSecurityAuditNotice(state)
  },

  'audit-accept'() {
    const name = runName(), state = loadState(name)
    const id = args._[0] ?? die(tr('audit-accept <finding> --reason <text> --confirmed-by-user'))
    if (args['confirmed-by-user'] !== true) die(tr('audit-accept requires --confirmed-by-user'))
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : die(tr('audit-accept requires --reason <text>'))
    const result = auditAction(() => acceptFinding(state, id, reason, new Date().toISOString()))
    saveState(name, state)
    emit(name, 'security_audit_accept', null, { finding: id, reason, state: result })
    log('[prumo] ' + tr('finding {0} accepted; security audit is {1}', id, result))
  },

  'audit-fix-plan'() {
    const state = loadState(runName())
    let plan
    try { plan = securityFixPlan(state, typeof args['test-command'] === 'string' && args['test-command'].trim() ? args['test-command'].trim() : undefined, { findings: args.findings, attempt: args.attempt, before: args.before, translate: tr }) } catch (error) {
      die(tr('audit-fix-plan: {0}', refusalText(error, tr)))
    }
    const created = plan.tasks.filter(item => item.securityFinding)
    const text = JSON.stringify(plan, null, 2)
    if (typeof args.out !== 'string' || !args.out.trim()) return console.log(text)
    // wx creates the file or fails, so an existing file is never overwritten and there is no check-then-write race.
    try { writeFileSync(resolve(args.out), text + String.fromCharCode(10), { flag: 'wx' }) } catch (error) {
      die(error.code === 'EEXIST' ? tr('audit-fix-plan --out {0} already exists; choose another file', JSON.stringify(args.out)) : tr('audit-fix-plan cannot write {0}: {1}', JSON.stringify(args.out), error.message))
    }
    log('[prumo] ' + tr('security fix phase proposed in {0}: {1}; no state was changed. Show it to the user, then run sync-plan --plan {0} --propose and have the user accept the contracts', JSON.stringify(resolve(args.out)), created.map(item => `${item.id} (${item.securityFinding.id})`).join(', ')))
  },

  'audit-status'() {
    console.log(JSON.stringify(securityAuditView(loadState(runName())) ?? { state: null }, null, 2))
  },

  'qa-propose'() {
    const state = loadState(runName())
    outputQaArtifact(auditAction(() => proposeQaReview(state, args.environment, { allowInProgress: args['allow-in-progress'] === true })), args.out)
  },

  'qa-start'() {
    const name = runName(), state = loadState(name)
    if (args['confirmed-by-user'] !== true) die(tr('qa-start requires --confirmed-by-user'))
    const contract = readQaArtifact(args.contract, 'qa-start requires --contract <contract.json>')
    const occ = occupancy(state)
    const attempt = auditAction(() => startQaReview(state, contract, { agent: args.agent, at: new Date().toISOString(), dispatchOwners,
      used: occ.busy.length, cap: occ.cap }))
    saveState(name, state)
    emit(name, 'qa_review_start', null, { attempt: attempt.n, agent: attempt.agent })
    log('[prumo] ' + tr('Spec QA review started. Dispatch the independent agent with brief --role qa.'))
    log('[prumo] ' + tr('Approved environment: {0}', attempt.contract.environment))
    log('[prumo] ' + tr('Scenarios: {0}', attempt.contract.scenarios.length) + (attempt.contract.partial ? '. ' + tr('Early check, only of the tasks in prumo. Still open: {0}', openTasks(state).join(', ')) : ''))
    log('[prumo] ' + tr('If this is not what the user approved, cancel with qa-cancel before dispatching the agent.'))
  },

  'qa-finish'() {
    const name = runName(), state = loadState(name)
    const report = readQaArtifact(args.report, 'qa-finish requires --report <report.json>')
    const attempt = auditAction(() => finishQaReview(state, report, new Date().toISOString()))
    saveState(name, state)
    emit(name, 'qa_review_finish', null, { attempt: attempt.n, findings: attempt.report.findings.length, ...proofCounts(attempt) })
    log('[prumo] ' + tr('Spec QA report is ready. Review the findings before choosing corrections.'))
    printReportFollowUp(state, attempt)
  },

  'qa-cancel'() {
    const name = runName(), state = loadState(name)
    if (args['confirmed-by-user'] !== true) die(tr('qa-cancel requires --confirmed-by-user'))
    const attempt = auditAction(() => cancelQaReview(state, args.reason, new Date().toISOString()))
    saveState(name, state)
    emit(name, 'qa_review_cancel', null, { attempt: attempt.n, reason: attempt.cancellation.reason })
  },

  'finding-resolve'() {
    const name = runName(), state = loadState(name), role = args.role
    if (!['qa', 'security'].includes(role)) die(tr('finding-resolve requires --role qa or --role security'))
    if (args['confirmed-by-user'] !== true) die(tr('finding-resolve requires --confirmed-by-user'))
    const setAside = args['set-aside'] === true
    const input = { attempt: args.attempt, finding: args.finding, decision: args.decision, setAside, at: new Date().toISOString(),
      report: setAside ? null : readQaArtifact(args.proof, 'finding-resolve requires --proof <proof.json> with isolation and proof') }
    const attempt = auditAction(() => (role === 'qa' ? settleQaFinding : settleAuditFinding)(state, input))
    const { verdict } = attempt.report.proofs.find(item => item.id === args.finding)
    saveState(name, state)
    emit(name, 'finding_resolved', null, { role, attempt: attempt.n, finding: args.finding, verdict, ...(setAside ? { setAside } : {}) })
    log('[prumo] ' + tr(setAside ? '{0} was set aside by the user and stays in the report without a correction.' : verdict === 'proven' ? '{0} is proven. The user can now select it in the card to create its correction.' : '{0} is a false alarm. No correction is needed.', args.finding))
  },

  'qa-status'() {
    console.log(JSON.stringify(qaReviewView(loadState(runName())), null, 2))
  },

  'qa-fix-plan'() {
    const state = loadState(runName())
    outputQaArtifact(auditAction(() => qaCorrectionPlan(state, { attempt: args.attempt, findings: args.findings, testCommand: args['test-command'], before: args.before, translate: tr })), args.out)
  },

}

if (!cmd || !Object.hasOwn(commands, cmd)) {
  errorLog(`usage: engine.mjs <${Object.keys(commands).join('|')}> — see file header for details`)
  process.exit(1)
}

/* Leitores não precisam de bloqueio: saveState renomeia um arquivo completo para o lugar, então um leitor vê
   ou o estado anterior ou o próximo, nunca um arquivo meio gravado. Todo o restante
   usa o bloqueio da execução durante toda a leitura-modificação-gravação; validate bloqueia suas atualizações de estado
   separadamente para que a execução de comandos não sobreviva ao curto período do bloqueio. */
const READ_ONLY = new Set(['audit-propose', 'audit-status', 'audit-fix-plan', 'qa-propose', 'qa-status', 'qa-fix-plan', 'brief', 'verify-provenance', 'runs', 'status', 'ready', 'graph', 'show-contract', 'show-check'])
const LEGACY_MIGRATION_CONTINUATIONS = new Set([
  'start', 'progress', 'review', 'review-progress', 'validate', 'done', 'fail', 'retry', 'block', 'unblock', 'skip', 'refresh-contract',
  'pause-replanning',
  'activity-start', 'activity-stop',
])
function assertMigrationCommandAllowed(state, command) {
  if (READ_ONLY.has(command) || command === 'sync-plan' || command === 'note' || command === 'set-agent-limit') return
  const task = Object.hasOwn(state.tasks, args._[0]) ? state.tasks[args._[0]] : undefined
  if (command === 'finish-discussion' && task?.discussionAttempts?.some(round => !round.endedAt)) return
  if (command === 'finish-planning' && task?.planningAttempts?.some(round => !round.endedAt)) return
  const phase = Object.hasOwn(state.phaseWorkflows ?? {}, args._[0]) ? state.phaseWorkflows[args._[0]] : undefined
  if (command === 'activity-start' || command === 'activity-stop') {
    if (args.scope === 'phase' && phase && (
      phase.state === 'discussing' && phase.discussionAttempts?.some(round => !round.endedAt) ||
      phase.state === 'planning' && phase.planningAttempts?.some(round => !round.endedAt))) return
    if (args.scope !== 'phase' && task && (
      task.state === 'discussing' && task.discussionAttempts?.some(round => !round.endedAt) ||
      task.state === 'planning' && task.planningAttempts?.some(round => !round.endedAt) ||
      ['running', 'reviewing'].includes(task.state) && task.attempts?.some(attempt => !attempt.endedAt))) return
  }
  if (command === 'finish-phase-discussion' && phase?.discussionAttempts?.some(round => !round.endedAt)) return
  if (command === 'finish-phase-planning' && phase?.planningAttempts?.some(round => !round.endedAt)) return
  // Uma tentativa no modo de tarefa 1.2 carrega planningRequired, mas seu plano de tarefa foi encerrado antes da execução:
  // ela continua nesse plano registrado enquanto outros bloqueios adiam a migração estrutural.
  const openWorkflow = task?.discussionAttempts?.some(round => !round.endedAt) || task?.planningAttempts?.some(round => !round.endedAt)
  const legacyAttempt = task && (task.attempts?.length ?? 0) > 0 && (task.planningRequired !== true || !openWorkflow)
  if (legacyAttempt && LEGACY_MIGRATION_CONTINUATIONS.has(command)) return
  die('migration is blocked by unsafe in-flight planning; only legacy attempt continuation, read-only commands, sync-plan and note are allowed')
}
function atomicWriteFailure(error) {
  // Cota de disco esgotada (EDQUOT) tem o mesmo efeito de disco cheio para quem usa o Prumo.
  const full = ['ENOSPC', 'EDQUOT'].includes(error?.code)
  if (full && error.prumoInitRun)
    die(tr('Insufficient disk space; run {0} was created and selected as CURRENT, but its creation event was not recorded in {1}. Free space and continue with status; do not run init again, because the run already exists.', error.prumoInitRun, JSON.stringify(error.prumoEventLog)))
  if (full && error.prumoEventLogClose)
    die(tr('Insufficient disk space while closing the event log {0}; the event may already have been recorded. Free space and check status and the event log before repeating the command, so the event is not recorded twice.', JSON.stringify(error.prumoEventLog)))
  if (full && error.prumoEventLog)
    die(tr(error.prumoEventLogPartial
      ? 'Insufficient disk space; the event was not recorded and the event log may end with a partial entry: {0}. The state change may already be saved; free space, remove the incomplete last line and check status before retrying.'
      : 'Insufficient disk space; the event was not recorded and the event log was kept without a partial entry: {0}. The state change may already be saved; free space and check status before retrying.', JSON.stringify(error.prumoEventLog)))
  if (full && error.prumoCurrentRun)
    die(tr('Insufficient disk space while selecting run {0} as CURRENT; the run was created but is not selected. Free space and pass --run {0} to each command. Run init again with --run {0} --force only if the run has not been used yet, because it overwrites the run progress.', error.prumoCurrentRun))
  if (full && error.prumoAtomicFile)
    die(tr('Insufficient disk space; the original file was not replaced: {0}. Free space and retry.', JSON.stringify(error.prumoAtomicFile)))
  // Outras gravações (trava, inicialização, cópias de preparação) também param com o aviso traduzido, nunca com o erro cru.
  if (full && error.prumoWritePath)
    die(tr('Insufficient disk space while writing {0}; the command stopped before finishing. Free space, check status and retry.', JSON.stringify(error.prumoWritePath)))
  throw error
}
try {
if (cmd === 'set-agent-limit') agentLimitChange()
if (!['init', 'runs', 'migrate', 'sync-plan', 'renumber-tasks', 'reorder-phases'].includes(cmd)) {
  const name = runName()
  // O prelúdio só lê: aliases e situação da migração vêm da mesma leitura que o comando reaproveita.
  const initialState = peekState(name)
  const aliases = initialState.taskIdAliases ?? {}
  if (!cmd.includes('phase') && cmd !== 'audit-accept' && args._[0] && Object.hasOwn(aliases, args._[0])) args._[0] = aliases[args._[0]]
  if (args.scope?.startsWith('tasks:')) args.scope = 'tasks:' + args.scope.slice(6).split(',').map(id => Object.hasOwn(aliases, id) ? aliases[id] : id).join(',')
  const initialMigration = migrationStatus(initialState)
  // Alterar a capacidade não migra identificadores ou planejamento de uma execução legada.
  if (cmd !== 'set-agent-limit' && initialMigration.needed && (initialState.schemaVersion !== STATE_SCHEMA_VERSION || initialMigration.structural)) withLock(name, () => {
    const state = loadState(name)
    if (!migrationStatus(state).needed) return
    const status = migrationStatus(state)
    if (status.blockers.length) {
      errorLog('[prumo] Migration deferred: resolve unsafe in-flight planning before starting new work')
      errorLog('[prumo] Migration blockers: ' + status.blockers.join('; '))
      assertMigrationCommandAllowed(state, cmd)
    } else migrateState(name, { quiet: true })
    // A leitura anterior à migração nunca chega ao comando, mesmo que a migração não tenha gravado nada.
    stateSnapshot = eventLogSnapshot = null
  })
}
} catch (error) { atomicWriteFailure(error) }
const BLOCKED_ACTIONS = new Set(['begin-discussion', 'finish-discussion', 'skip-discussion', 'plan-task', 'finish-planning', 'skip-planning', 'skip-stages', 'skip-execution', 'skip-review', 'start', 'progress', 'review', 'review-progress', 'validate', 'done', 'fail', 'retry', 'redo-execution', 'redo-review', 'skip', 'activity-start', 'pause-replanning'])
function runCommand() {
  if (['renumber-tasks', 'reorder-phases'].includes(cmd)) return commands[cmd]()
  if (['start', 'review', 'redo-review', 'validate', 'done'].includes(cmd)) {
    const state = peekState(runName()), task = state.tasks[args._[0]]
    const phase = state.phaseWorkflows?.[task?.phase]
    if (task?.contractConfirmationRequired?.proposed ||
        phase?.contractConfirmationRequired?.proposed && phase.contractConfirmationRequired.tasks.includes(task?.id))
      die('Proposed contract requires exact user acceptance before execution or review')
  }
  if (BLOCKED_ACTIONS.has(cmd) && args.scope !== 'phase') assertExternalBlockAction(peekState(runName()), args._[0])
  const paused = !['init', 'runs'].includes(cmd) && runPaused(peekState(runName()))
  if (paused && /^(?:begin-|plan-|finish-|skip-|redo-|discard-plan$|defer$|start$|review$|retry$|unblock$|activity-start$|audit-start$|qa-start$|validate$|done$|progress$|review-progress$)/.test(cmd)) die('Run is paused; resume-run explicitly. External harness processes are not interrupted.')
  return commands[cmd]()
}
try {
  if (['status', 'start'].includes(cmd)) {
    try {
      const { registeredDashboardDiagnostics } = await import('./installation-bundle.mjs')
      dashboardDiagnostic = await registeredDashboardDiagnostics({ home: homedir() })
      if (dashboardDiagnostic && !dashboardDiagnostic.available)
        log('[prumo] ' + tr('WARNING: dashboard health or run catalog on port {0} is unavailable; execution can continue. Inspect prumo dashboard status before changing any process.', dashboardDiagnostic.port))
      let version
      const root = dirname(dirname(fileURLToPath(import.meta.url)))
      try { version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version } catch {
        try { version = JSON.parse(readFileSync(join(root, '.prumo-install.json'), 'utf8')).version } catch { /* versão desconhecida */ }
      }
      if (version && dashboardDiagnostic?.version && version !== dashboardDiagnostic.version)
        log('[prumo] ' + tr('WARNING: engine version {0} differs from dashboard version {1}; inspect prumo dashboard status and update the managed installation.', version, dashboardDiagnostic.version))
    } catch { /* Uma cópia incompleta não deve bloquear o motor por falha do diagnóstico. */ }
  }
  if (cmd === 'migrate' && args.check !== true) withLock(runName(), runCommand)
  else if (READ_ONLY.has(cmd) || cmd === 'validate' || cmd === 'migrate' || cmd === 'sync-plan' && args['dry-run'] || ['renumber-tasks', 'reorder-phases'].includes(cmd) && args['dry-run']) await runCommand()
  else withLock(runName(), runCommand)
} catch (error) { atomicWriteFailure(error) }
