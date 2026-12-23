#!/usr/bin/env node
import { discoveryArchivePaths, hydrateDiscoveries } from './discovery-history.mjs'
import { eventLogPath } from './task-renumber.mjs'
/**
 * Prumo — servidor de observabilidade. Ele renderiza state.json sem gravá-lo. Opcionalmente,
 * --sync-plan delega a reconciliação do plano aprovado a engine.mjs, o único gravador de estado.
 * Encerrá-lo não afeta a execução.
 *
 * Uso: node <skill>/scripts/serve.mjs [--port 4949] [--run <name>] [--sync-plan]
 * Depois, abra http://localhost:4949
 */
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, existsSync, readdirSync, statSync, fstatSync, openSync, readSync, closeSync, mkdirSync, rmSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCommandMetrics } from './command-metrics.mjs'
import { isReviewRejected, isReadyForReview } from './review-readiness.mjs'
import { securityAuditView, graphClosed, blockingCorrections } from './security-audit.mjs'
import { qaReviewView } from './qa-review.mjs'
import { newCorrections } from './specialist-findings.mjs'
import { currentStageSkips } from './stage-skips.mjs'
import { executionReadiness, isExternalBlock, occupancy, pendingUserAnswers } from './execution-readiness.mjs'
import { dashboardUpdate } from './dashboard-update.mjs'
import { releaseHistory } from '../lib/release-notes.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENGINE = join(HERE, 'engine.mjs')
const AGENT_CONTROL_TOKEN = randomUUID()
const eventHistoryCache = new Map()

function forgetEventHistory(path) {
  const history = eventHistoryCache.get(path)
  if (history) closeSync(history.file)
  eventHistoryCache.delete(path)
}

function parseEventChunk(buffer) {
  return buffer.toString('utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
}

function tailMatches(path, history) {
  if (!history.tailBytes.length) return true
  const file = openSync(path, 'r')
  const current = Buffer.alloc(history.tailBytes.length)
  let bytesRead = 0
  try {
    while (bytesRead < current.length) {
      const count = readSync(file, current, bytesRead, current.length - bytesRead, history.tailStart + bytesRead)
      if (!count) break
      bytesRead += count
    }
  } finally {
    closeSync(file)
  }
  return bytesRead === current.length && current.equals(history.tailBytes)
}

function saveHistoryTail(path, history) {
  const length = Math.min(256, history.readOffset)
  history.tailStart = history.readOffset - length
  if (!length) { history.tailBytes = Buffer.alloc(0); return }
  const file = openSync(path, 'r')
  history.tailBytes = Buffer.alloc(length)
  let bytesRead = 0
  try {
    while (bytesRead < length) {
      const count = readSync(file, history.tailBytes, bytesRead, length - bytesRead, history.tailStart + bytesRead)
      if (!count) break
      bytesRead += count
    }
  } finally {
    closeSync(file)
  }
  if (bytesRead !== length) history.tailBytes = Buffer.from(history.tailBytes.subarray(0, bytesRead))
}

function readEventHistory(path) {
  const stat = statSync(path)
  let history = eventHistoryCache.get(path)
  if (!history || fstatSync(history.file).nlink === 0 || stat.dev !== history.dev || stat.ino !== history.ino || stat.size < history.readOffset ||
    (stat.size === history.readOffset && (stat.mtimeMs !== history.mtimeMs || stat.ctimeMs !== history.ctimeMs)) ||
    (history && stat.size > history.readOffset && !tailMatches(path, history))) {
    forgetEventHistory(path)
    // Manter o arquivo aberto impede reutilizar seu inode enquanto a paginação estiver em cache.
    const file = openSync(path, 'r')
    let content, events
    try {
      content = readFileSync(file)
      const completeEnd = content.lastIndexOf(0x0a)
      events = parseEventChunk(completeEnd < 0 ? Buffer.alloc(0) : content.subarray(0, completeEnd + 1))
    } catch (error) { closeSync(file); throw error }
    const end = content.lastIndexOf(0x0a)
    history = {
      events,
      file,
      readOffset: content.length,
      pending: Buffer.from(content.subarray(end + 1)),
      revision: randomUUID(),
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      dev: stat.dev,
      ino: stat.ino,
    }
    try { saveHistoryTail(path, history) } catch (error) { closeSync(file); throw error }
  } else if (stat.size > history.readOffset) {
    const file = openSync(path, 'r')
    const added = Buffer.alloc(stat.size - history.readOffset)
    let bytesRead = 0
    try {
      while (bytesRead < added.length) {
        const count = readSync(file, added, bytesRead, added.length - bytesRead, history.readOffset + bytesRead)
        if (!count) break
        bytesRead += count
      }
    } finally {
      closeSync(file)
    }
    const combined = Buffer.concat([history.pending, added.subarray(0, bytesRead)])
    const end = combined.lastIndexOf(0x0a)
    if (end >= 0) {
      for (const event of parseEventChunk(combined.subarray(0, end + 1))) history.events.push(event)
      history.pending = Buffer.from(combined.subarray(end + 1))
    } else history.pending = combined
    history.readOffset += bytesRead
    history.mtimeMs = stat.mtimeMs
    history.ctimeMs = stat.ctimeMs
    history.dev = stat.dev
    history.ino = stat.ino
    saveHistoryTail(path, history)
  }
  try {
    const finalStat = statSync(path)
    history.stable = fstatSync(history.file).nlink > 0 && finalStat.dev === history.dev && finalStat.ino === history.ino &&
      finalStat.size === history.readOffset && finalStat.mtimeMs === history.mtimeMs && finalStat.ctimeMs === history.ctimeMs
  } catch { history.stable = false }
  eventHistoryCache.delete(path)
  eventHistoryCache.set(path, history)
  while (eventHistoryCache.size > 32) forgetEventHistory(eventHistoryCache.keys().next().value)
  return history
}

import { findRoot, storageHome, graphRoots as listRoots, globalGraphRoots } from './storage.mjs'
import { language, localizeDashboard, log, errorLog, tr } from './i18n.mjs'
import { discoveryDigest, hasCurrentTaskPlan, phasePlanningContext, planningContext, usesCurrentPlanning, currentPlanningSkip } from './validation.mjs'
import { dashboardDiagnostics } from './dashboard-diagnostics.mjs'
import { contentId } from './installation-bundle.mjs'
import { DASHBOARD_ALIAS_HOST, parseServeArgs } from './serve-args.mjs'

let options
try { options = parseServeArgs(process.argv.slice(2)) } catch (error) {
  errorLog('[prumo] ERROR: ' + error.message)
  process.exit(1)
}
const { port: PORT, run: RUN_FLAG, syncPlan: SYNC_PLAN, global: GLOBAL } = options

let ROOT = null
if (!GLOBAL) try { ROOT = findRoot() } catch (error) { errorLog('[prumo] ERROR: ' + error.message); process.exit(1) }
const GRAPH_DIR = ROOT && join(ROOT, '.specs', 'graph')
const ROOT_NAME = ROOT && basename(ROOT)
const INDEX_ROOT = storageHome()

/* O nome da execução chega a join() como um segmento de caminho, então é validado por lista permitida, nunca confiável:
 * slug simples, sem ponto inicial, sem separadores. Aplica-se igualmente a ?run=, --run e CURRENT. */
function safeRun(name) {
  return name && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? name : null
}

function graphRoots() {
  return GLOBAL ? globalGraphRoots() : { roots: listRoots(ROOT, INDEX_ROOT), warnings: [] }
}

function currentRun(root = ROOT) {
  if (root === ROOT && RUN_FLAG) return safeRun(RUN_FLAG)
  const p = join(root, '.specs', 'graph', 'CURRENT')
  return existsSync(p) ? safeRun(readFileSync(p, 'utf8').trim()) : null
}

/* Caches das leituras de state.json. Cada entrada guarda a assinatura completa (dev:ino:size:mtimeMs:ctimeMs) de todo
 * arquivo que o resultado lê, tirada ANTES da leitura: uma gravação durante a leitura muda a assinatura e força nova
 * leitura na consulta seguinte, então o painel nunca recebe um estado antigo. Os arquivos de descoberta entram na chave
 * porque a hidratação confere o sha256 deles a cada leitura; a preferência pessoal de agentes entra porque define o
 * limite de ocupação quando o plano não o fixa. Nada aqui grava estado. */
const parsedStates = new Map()
const runSummaries = new Map()
const stateResponses = new Map()
/* Cada consulta do catálogo percorre todas as execuções na mesma ordem: um limite menor que o catálogo descartaria
 * sempre a próxima a ser pedida e todas seriam relidas. Resumos são pequenos, então o limite só contém memória. */
const SUMMARY_LIMIT = 4096

function fileSignature(path) {
  try {
    const stat = statSync(path)
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch (error) { return `unavailable:${error.code}` }
}

function remember(cache, key, value, limit) {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) cache.delete(cache.keys().next().value)
}

// Guarda só o que eventLogPath lê; um state.json com null continua recusado por ele, como antes do cache.
function rememberParsed(statePath, signature, state) {
  remember(parsedStates, statePath, { signature, source: state === null ? null : { eventLog: state.eventLog } }, SUMMARY_LIMIT)
}

function loadState(statePath) {
  const signature = fileSignature(statePath)
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  rememberParsed(statePath, signature, state)
  const directory = dirname(statePath)
  const archives = discoveryArchivePaths(state, directory).map(path => [path, fileSignature(path)])
  const preferences = fileSignature(join(storageHome(), 'agent-preferences.json'))
  return { state: hydrateDiscoveries(state, directory), inputs: { signature, archives, preferences } }
}

function inputsUnchanged(statePath, inputs) {
  return fileSignature(statePath) === inputs.signature &&
    inputs.archives.every(([path, signature]) => fileSignature(path) === signature) &&
    fileSignature(join(storageHome(), 'agent-preferences.json')) === inputs.preferences
}

/* Só o campo eventLog importa para achar o histórico; o caminho continua validado a cada consulta por eventLogPath. */
function eventLogSource(statePath) {
  const signature = fileSignature(statePath)
  if (parsedStates.get(statePath)?.signature !== signature)
    rememberParsed(statePath, signature, JSON.parse(readFileSync(statePath, 'utf8')))
  return parsedStates.get(statePath).source
}

function runProgress(state) {
  const tasks = Object.values(state.tasks ?? {})
  const done = tasks.filter(task => task.state === 'done').length
  const skipped = tasks.filter(task => task.state === 'skipped').length
  const effective = Object.values(derive({ ...state, plan: state.plan ?? {},
    tasks: Object.fromEntries(Object.entries(state.tasks ?? {}).map(([id, task]) => [id, { ...task, deps: task.deps ?? [] }]))
  })).map((task, index) => isReviewRejected(tasks[index]) ? 'failed' : task.effective)
  // Atividade em curso prevalece; depois, a próxima ação liberada define a cor do plano.
  const activityState = ['reviewing', 'running', 'planning', 'discussing',
    'ready_for_review', 'ready', 'ready_to_plan', 'ready_for_discussion', 'blocked', 'failed']
    .find(status => effective.includes(status)) ?? null
  const activity = activityState === 'blocked' || activityState === 'failed' ? activityState : activityState ? 'working' :
    effective.filter(status => !['done', 'skipped'].includes(status)).every(status => status === 'waiting') ? 'idle' : null
  // Sem agente planejando, executando ou revisando, o plano só anda com a pessoa: decidir um bloqueio ou discutir uma tarefa.
  const agentWorking = ['reviewing', 'running', 'planning'].some(status => effective.includes(status))
  const needsYou = agentWorking ? 0 : effective.filter(status => ['blocked', 'ready_for_discussion'].includes(status)).length
  // Complete = todas as tarefas encerradas (done ou ignoradas por decisão do usuário) e pelo menos uma done:
  // a mesma regra do cabeçalho do dashboard e do cartão de ganhos.
  // O portão da auditoria de segurança não altera complete: ele só avisa que a demanda ainda não está encerrada.
  return { taskCount: tasks.length, doneCount: done, skippedCount: skipped,
    complete: graphClosed(state), auditGate: securityAuditView(state)?.gate === true, activity, activityState, needsYou }
}

function runSummary(statePath) {
  const cached = runSummaries.get(statePath)
  if (cached && inputsUnchanged(statePath, cached.inputs)) return cached.summary
  const { state, inputs } = loadState(statePath)
  const summary = {
    plan: state.plan?.name ?? '',
    updatedAt: state.updatedAt ?? statSync(statePath).mtime.toISOString(),
    ...runProgress(state),
  }
  remember(runSummaries, statePath, { inputs, summary }, SUMMARY_LIMIT)
  return summary
}

function catalog() {
  const { roots, warnings } = graphRoots()
  const runs = []
  let selected = GLOBAL ? null : { root: roots.find(candidate => candidate.path === ROOT), run: currentRun() }
  let newest = -1
  for (const root of roots) {
    let entries
    try { entries = readdirSync(root.graphDir, { withFileTypes: true }) }
    catch { warnings.push(`Could not read graph directory: ${root.graphDir}`); continue }
    for (const entry of entries) {
      if (!entry.isDirectory() || !safeRun(entry.name)) continue
      const statePath = join(root.graphDir, entry.name, 'state.json')
      if (!existsSync(statePath)) continue
      try {
        runs.push({ root: root.name, run: entry.name, ...runSummary(statePath) })
      } catch { /* uma execução danificada não deve ocultar as outras */ }
    }
    if (GLOBAL) {
      const currentPath = join(root.graphDir, 'CURRENT')
      if (!existsSync(currentPath)) continue
      try {
        const run = safeRun(readFileSync(currentPath, 'utf8').trim())
        if (!run) {
          warnings.push(`Ignored invalid CURRENT in ${root.path}`)
          continue
        }
        const statePath = join(root.graphDir, run, 'state.json')
        if (!existsSync(statePath)) {
          warnings.push(`Ignored CURRENT without state in ${root.path}: ${run}`)
          continue
        }
        runSummary(statePath)
        const modified = statSync(currentPath).mtimeMs
        if (modified > newest) { newest = modified; selected = { root, run } }
      } catch { warnings.push(`Ignored invalid CURRENT in ${root.path}`) }
    }
  }
  runs.sort((a, b) => a.run.localeCompare(b.run))
  return { roots, warnings, currentRoot: selected?.root?.name ?? null, current: selected?.run ?? null, runs }
}

function listRuns() {
  const { currentRoot, current, runs, warnings } = catalog()
  return { currentRoot, current, runs, warnings }
}

function selectedGraph(url) {
  const requestedRun = url.searchParams.get('run')
  if (requestedRun !== null && !safeRun(requestedRun)) return null
  const requestedRoot = url.searchParams.get('root')
  // Consultar um plano escolhido não precisa reler os estados de todos os outros planos.
  const snapshot = requestedRoot === null ? catalog() : graphRoots()
  const root = snapshot.roots.find(candidate => candidate.name === (requestedRoot ?? snapshot.currentRoot))
  if (!root) return null
  return { root: root.path, graphDir: root.graphDir, run: safeRun(requestedRun) ?? currentRun(root.path) }
}

let lastPlanSignature = null
let planSyncing = false
function syncPlanIfChanged() {
  const run = currentRun()
  if (!run) return
  const statePath = join(GRAPH_DIR, run, 'state.json')
  if (!existsSync(statePath)) return
  const state = hydrateDiscoveries(JSON.parse(readFileSync(statePath, 'utf8')), dirname(statePath))
  const planPath = state.plan?.source
  if (!planPath || !existsSync(planPath)) return
  const signature = `${run}:${planPath}:${statSync(planPath).mtimeMs}`
  if (signature === lastPlanSignature || planSyncing) return
  planSyncing = true
  execFile(
    process.execPath,
    [ENGINE, 'sync-plan', '--run', run, '--plan', planPath],
    { cwd: ROOT, env: { ...process.env, GRAPH_ROOT: ROOT, PRUMO_ROOT: ROOT, PRUMO_LANG: 'en' }, encoding: 'utf8' },
    (error, stdout, stderr) => {
      planSyncing = false
      if (error) return errorLog(`[prumo] auto-sync failed: ${(stderr || stdout || error.message).trim()}`)
      lastPlanSignature = signature
      const message = stdout.trim()
      if (message && !message.includes('already matches plan')) log(message)
    },
  )
}

if (SYNC_PLAN) {
  const sync = () => {
    try { syncPlanIfChanged() }
    catch (error) { errorLog(`[prumo] auto-sync failed: ${error.message}`) }
  }
  sync()
  setInterval(sync, 1000)
}

/** A mesma derivação usada pelo engine — duplicada de propósito para manter isto sem dependências
 *  e somente leitura (importar engine.mjs executaria o tratamento de argumentos da CLI). Mantenha sincronizado. */
function phaseTargets(state, phaseId) {
  return Object.values(state.tasks).filter(task => task.phase === phaseId && !['done', 'skipped'].includes(task.state) && !isExternalBlock(task) && !task.individualPlanning &&
    usesCurrentPlanning(state, task) &&
    !(task.taskPlan?.phaseId === phaseId && hasCurrentTaskPlan(state, task)))
}

function taskById(state, id) {
  return Object.hasOwn(state.tasks, id) ? state.tasks[id] : undefined
}

function phasePlanningBlockers(state, phaseId) {
  const blockers = new Set()
  for (const task of Object.values(state.tasks).filter(task => task.phase === phaseId)) {
    if (['done', 'skipped'].includes(task.state) || isExternalBlock(task) || task.individualPlanning || !usesCurrentPlanning(state, task)) continue
    for (const id of task.deps ?? []) {
      const dep = taskById(state, id)
      if (dep?.phase !== phaseId && !['done', 'skipped'].includes(dep?.state)) {
        blockers.add(dep?.phase ?? id)
      }
    }
  }
  return [...blockers]
}

function phaseContext(state, phaseId, targets = phaseTargets(state, phaseId)) {
  return JSON.stringify([state.plan.name, state.plan.description, state.plan.planningRevision ?? 0, phaseId,
    targets.map(task => [task.id, phasePlanningContext(state, task)]).sort()])
}

function currentPhaseDiscussion(state, phase) {
  const round = phase?.discussionAttempts?.at(-1)
  const targets = round?.targets?.map(id => taskById(state, id)).filter(Boolean)
  if (round?.result !== 'discussed' || targets?.length !== round.targets.length ||
      !phaseTargets(state, phase.id).every(task => round.targets.includes(task.id))) return false
  const context = phaseContext(state, phase.id, targets)
  return round.context === context && phase.discovery?.context === context && phase.discovery?.roundId === round.roundId &&
    phase.discovery?.nonce === round.nonce && phase.discovery?.digest === round.discoveryDigest &&
    phase.discovery.digest === discoveryDigest(phase.discovery)
}

function currentPhaseDiscussionSkip(state, phase) {
  const decision = phase?.discussionSkips?.at(-1)
  if (decision?.decision !== 'skipped' || decision.confirmedByUser !== true) return null
  const targets = decision.targets?.map(id => taskById(state, id)).filter(Boolean)
  return targets?.length === decision.targets.length &&
    phaseTargets(state, phase.id).every(task => decision.targets.includes(task.id)) &&
    decision.context === phaseContext(state, phase.id, targets) ? decision : null
}

function currentPhaseDiscussionDecision(state, phase) {
  const round = currentPhaseDiscussion(state, phase) ? phase.discussionAttempts.at(-1) : null
  const skipped = currentPhaseDiscussionSkip(state, phase)
  if (round && (!skipped || (round.endedAt ?? '') > skipped.at))
    return { id: round.roundId, digest: phase.discovery.digest, targets: round.targets }
  return skipped ? { id: skipped.decisionId, digest: skipped.digest, targets: skipped.targets } : null
}

function currentTaskDiscussionDecision(state, task) {
  if (currentDiscussion(state, task)) return true
  const decision = task.discussionSkips?.at(-1)
  return decision?.decision === 'skipped' && decision.confirmedByUser === true &&
    decision.scope === phasePlanningContext(state, task)
}

function currentPhasePlanning(state, phase, round) {
  if (!round || round.endedAt || !Array.isArray(round.targets)) return false
  const discussion = currentPhaseDiscussionDecision(state, phase)
  const targets = round.targets.map(id => taskById(state, id)).filter(Boolean)
  const liveTargets = phaseTargets(state, phase.id).map(task => task.id).sort()
  return discussion?.id === round.discussionRoundId && discussion.digest === (round.discussionDigest ?? round.discoveryDigest) &&
    targets.length === round.targets.length && JSON.stringify([...round.targets].sort()) === JSON.stringify(liveTargets) &&
    round.context === phaseContext(state, phase.id, discussion.targets.map(id => taskById(state, id)))
}

function currentDiscussion(state, task) {
  const round = task.discussionAttempts?.at(-1)
  return round?.result === 'discussed' && round.context === planningContext(state, task) &&
    round.attempt === task.attempts.length + (task.planningReturn ? 0 : 1) &&
    task.discovery?.roundId === round.roundId && task.discovery?.nonce === round.nonce &&
    task.discovery?.digest === round.discoveryDigest && task.discovery.digest === discoveryDigest(task.discovery)
}

function derive(state) {
  const out = Object.create(null)
  const migrationPending = !['phase', 'task'].includes(state.plan?.planningMode)
  for (const [id, t] of Object.entries(state.tasks)) {
    let effective = isReadyForReview(t, state.plan) ? 'ready_for_review' : t.state
    let blockedBy = []
    let planningBlockedBy = []
    const phase = state.phaseWorkflows?.[t.phase]
    if (t.state === 'pending') {
      blockedBy = t.deps.filter((d) => {
        const dep = taskById(state, d)
        return !dep || (dep.state !== 'done' && dep.state !== 'skipped')
      })
      const phaseAdopted = !(state.legacyPhaseAdoption && !phase?.adoptedLegacy)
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
    const choices = currentStageSkips(state, t)
    if (['ready', 'running'].includes(effective) && choices.some(choice => choice.stages.includes('execution'))) effective = 'ready_for_review'
    const planningStatus = !usesCurrentPlanning(state, t) ? 'legacy_lifecycle' :
      state.legacyPhaseAdoption && !phase?.adoptedLegacy ? 'awaiting_phase_adoption' : currentPlanningSkip(state, t) ? 'planning_skipped' :
      hasCurrentTaskPlan(state, t) ? 'planned' :
      phase?.state === 'discussing' ? 'phase_discussing' : phase?.state === 'planning' ? 'phase_planning' : 'awaiting_phase_plan'
    let inputStatus
    if (t.taskPlan?.phaseId && t.taskPlan.unresolvedInputs?.length) {
      const entries = t.taskPlan.unresolvedInputs.map(input => ({ input, task: taskById(state, input.task) }))
      const unresolved = entries.filter(({ task }) => !task || !['done', 'skipped'].includes(task.state))
      const inputs = entries.map(({ task }) => task)
      inputStatus = unresolved.length ?
        (unresolved.every(({ task }) => task && task.phase !== t.phase) ? 'unresolved_later_phase_input' : 'unresolved_input') :
        inputs.some(dep => dep.completionDecision?.by === 'user') ? 'user_accepted_input' : inputs.some(dep => dep.state === 'skipped') ? 'waived_input' : 'validated_input'
    }
    const showPlanningStatus = state.plan.planningMode === 'phase' && usesCurrentPlanning(state, t) && !['done', 'skipped'].includes(t.state)
    out[id] = { effective, blockedBy, currentStageSkips: choices,
      ...(showPlanningStatus ?
        { planningStatus, ...(planningBlockedBy.length ? { planningBlockedBy } : {}), ...(inputStatus ? { inputStatus } : {}) } : {}) }
    const agentRound = phase?.[phase.state === 'discussing' ? 'discussionAttempts' : 'planningAttempts']?.at(-1)
    const worker = Object.hasOwn(agentRound?.workers ?? {}, id) ? agentRound.workers[id] : null
    if (worker && !worker.endedAt && ['planning', 'discussing'].includes(effective)) out[id].activeAgent = worker.agent
    if (t.state === 'discussing' && t.discussionAttempts?.at(-1)?.agent) out[id].activeAgent = t.discussionAttempts.at(-1).agent
    if (t.state === 'pending' && agentRound?.queuedTargets?.includes(id)) Object.assign(out[id], { effective: 'waiting', agentQueued: true })
    if (t.state === 'pending' && worker?.endedAt && !agentRound.endedAt && ['planning', 'discussing'].includes(phase.state))
      Object.assign(out[id], { effective: 'waiting', phaseBatchPending: true })
    if (migrationPending && t.state === 'pending' && usesCurrentPlanning(state, t))
      Object.assign(out[id], { effective: 'pending', planningStatus: 'awaiting_migration' })
    out[id].executionReadiness = executionReadiness(state, t, out[id])
  }
  return out
}

function json(res, code, body) {
  const content = JSON.stringify(body)
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(content)
}

/* ETag forte = sha256 do corpo exato; If-None-Match idêntico recebe 304 sem corpo, e qualquer outro valor recebe o corpo
 * completo. O corpo de /api/state inclui o token de controle deste processo, então um painel aberto antes de um
 * reinício nunca reaproveita um token antigo. */
function bodyTag(content) {
  return `"${createHash('sha256').update(content).digest('hex')}"`
}

function taggedJson(req, res, content, etag = bodyTag(content)) {
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' })
    return res.end()
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ETag: etag })
  res.end(content)
}

/* O painel não lê as linhas de base de entrega e de escopo das tentativas: elas só servem às verificações do motor, que
 * as lê do state.json, e chegam a ser a maior parte do arquivo. O estado derivado é calculado antes, com elas presentes. */
const isRecord = value => Object.prototype.toString.call(value) === '[object Object]'
const BASELINES = ['deliveryBaseline', 'scopeBaseline']

function withoutBaselines(attempt) {
  if (!BASELINES.some(key => Object.hasOwn(Object(attempt), key))) return attempt
  const { deliveryBaseline, scopeBaseline, ...rest } = attempt
  return rest
}

function dashboardState(state) {
  if (!isRecord(state.tasks)) return state
  return { ...state, tasks: Object.fromEntries(Object.entries(state.tasks).map(([id, task]) =>
    [id, Array.isArray(Object(task).attempts) ? { ...task, attempts: task.attempts.map(withoutBaselines) } : task])) }
}

function stateResponse(graphDir, run) {
  const runDir = join(graphDir, run)
  const statePath = join(runDir, 'state.json')
  const metrics = fileSignature(join(runDir, '.command-metrics.ndjson'))
  const cached = stateResponses.get(statePath)
  if (cached?.metrics === metrics && inputsUnchanged(statePath, cached.inputs)) return cached
  const { state, inputs } = loadState(statePath)
  const usage = occupancy(state)
  // Tudo o que é calculado parte do estado completo e já hidratado: a origem da resposta do usuário depende das
  // rodadas arquivadas, e o painel só a exibe.
  const content = JSON.stringify({ ...dashboardState(state), userAnswerPending: pendingUserAnswers(state),
    derived: derive(state), securityAuditView: securityAuditView(state), qaReviewView: qaReviewView(state),
    agentUsage: { used: usage.busy.length, maxAgents: usage.cap },
    agentControlToken: AGENT_CONTROL_TOKEN, commandMetrics: readCommandMetrics(runDir) })
  const response = { inputs, metrics, content, etag: bodyTag(content) }
  remember(stateResponses, statePath, response, 16)
  return response
}

function productVersion() {
  for (const path of [join(HERE, '..', 'package.json'), join(HERE, '..', '.prumo-install.json')]) {
    try {
      const metadata = JSON.parse(readFileSync(path, 'utf8'))
      if (typeof metadata.version === 'string') return metadata.version
    } catch { /* tente o próximo layout de pacote */ }
  }
  return 'unknown'
}

const VERSION = productVersion()
const PACKAGE_ROOT = dirname(HERE)

/* De onde vêm os arquivos servidos, decidido pelo local onde o pacote está — nunca por --global,
 * que só escolhe QUAIS execuções são listadas. Um pacote dentro de node_modules é uma instalação npm;
 * uma pasta com seu próprio .git é uma cópia do código-fonte (commit quando o git responder); uma skill
 * copiada carrega .prumo-install.json. Qualquer outra coisa é informada como desconhecida, em vez de presumida. */
function packageOrigin(root) {
  if (root.split(/[\\/]+/).includes('node_modules')) return { origin: 'global' }
  if (existsSync(join(root, '.git'))) {
    let commit = null
    try {
      const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: root, encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (/^[0-9a-f]{4,40}$/i.test(out)) commit = out
    } catch { /* git ausente ou não é um repositório: a origem ainda permanece, sem um commit */ }
    return commit ? { origin: 'repository', commit } : { origin: 'repository' }
  }
  if (existsSync(join(root, '.prumo-install.json'))) return { origin: 'installed' }
  return { origin: 'unknown' }
}
const PACKAGE_ORIGIN = packageOrigin(PACKAGE_ROOT)
const originLabel = about => about.origin === 'global' ? tr('global package')
  : about.origin === 'repository' ? (about.commit ? tr('repository @ {0}', about.commit) : tr('repository'))
  : about.origin === 'installed' ? tr('installed copy')
  : about.origin === 'workspace' ? tr('workspace source') : tr('unknown')
const LANG = language(options.lang)
let CONTENT_ID = null
try { CONTENT_ID = contentId(LANG, { packageRoot: PACKAGE_ROOT }) }
catch { /* uma estrutura parcial de desenvolvimento pode servir execuções enquanto informa uma identidade de pacote desconhecida */ }
const diagnostic = GLOBAL ? dashboardDiagnostics({ version: VERSION, port: PORT }) : () => {}
diagnostic('startup', { node: process.version, platform: process.platform })
const EMPTY_STATE = { plan: { name: '', phases: [] }, tasks: {}, derived: {}, empty: true }

const runEngine = (target, args, timeout) => new Promise((resolve, reject) => execFile(process.execPath, [ENGINE, ...args, '--run', target.run],
  { cwd: target.root, env: { ...process.env, PRUMO_ROOT: target.root, GRAPH_ROOT: target.root, PRUMO_LANG: LANG }, windowsHide: true, timeout },
  (error, stdout, stderr) => error ? reject(Object.assign(new Error((stderr || stdout || error.message).trim()), { timedOut: error.killed === true })) : resolve()))
const engineCommand = (target, ...args) => runEngine(target, args, 30000)
/* Num plano grande, sincronizar as correções confere todas as tarefas e leva dezenas de segundos; interromper no meio fazia o clique falhar sem explicação. */
const CORRECTIONS_TIMEOUT_MS = Number(process.env.PRUMO_CORRECTIONS_TIMEOUT_MS) > 0 ? Number(process.env.PRUMO_CORRECTIONS_TIMEOUT_MS) : 300000
/* As correções podem citar todas as tarefas abertas que vão esperar; o teto cabe na linha de comando do Windows, que aceita cerca de 32 mil caracteres. */
const CORRECTIONS_BODY_LIMIT = 28 * 1024, CONTROL_BODY_LIMIT = 2048
const correctionCommand = (target, ...args) => runEngine(target, args, CORRECTIONS_TIMEOUT_MS)

/* O clique do usuário no painel é o aceite dos achados marcados: cria as tarefas no plano pelos mesmos comandos do motor,
   com as mesmas recusas, e não autoriza nem inicia a execução. */
function respondCreated(res, statePath, before, role, expected) {
  if (!before) return false
  const { tasks } = JSON.parse(readFileSync(statePath, 'utf8'))
  let created = newCorrections(role, before.tasks, tasks)
  // Depois de uma recusa, as tarefas novas podem ser de um pedido simultâneo; só há sucesso se cada achado deste pedido virou tarefa.
  if (expected) {
    if (!expected.every(tag => created.some(task => task.tags.includes(tag)))) return false
    created = created.filter(task => task.tags.some(tag => expected.includes(tag)))
  }
  if (!created.length) return false
  json(res, 200, { phase: created[0].phase, tasks: created.map(({ id, tags }) => ({ id, tags })) })
  return true
}
async function createCorrections(res, selected, body) {
  let role, attempt, findings, before
  try { ({ role, attempt, findings, before } = JSON.parse(body)) } catch { return json(res, 400, { error: 'invalid JSON' }) }
  if (!['qa', 'security'].includes(role) || !Number.isSafeInteger(attempt) || attempt < 1 || !Array.isArray(findings) || !findings.length ||
      ![findings, before ?? []].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string' && /^[A-Za-z][\w.-]*$/.test(id))))
    return json(res, 400, { error: 'role, attempt and findings are required' })
  const statePath = join(selected.graphDir, selected.run, 'state.json')
  const plans = join(selected.graphDir, 'plans'), file = join(plans, `${selected.run}-${role}-${attempt}-${randomUUID()}.plan.json`)
  let state
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'))
    mkdirSync(plans, { recursive: true })
    const choice = ['--attempt', String(attempt), '--findings', findings.join(',')]
    const held = before ? ['--before', before.join(',')] : []
    if (role === 'qa') {
      await correctionCommand(selected, 'qa-fix-plan', ...choice, ...held, '--out', file)
      // The card says that the held tasks will wait and that their discussion needs a new confirmation; the click accepts that effect.
      await correctionCommand(selected, 'sync-plan', '--plan', file, '--propose', '--complete-qa', String(attempt), '--confirmed-by-user', ...(before ? ['--confirm-invalidation'] : []))
    } else {
      // A auditoria antiga, que bloqueia a entrega, corrige todos os achados bloqueantes e não aceita seleção.
      const advisory = state.securityAudit?.advisory === true
      await correctionCommand(selected, 'audit-fix-plan', ...(advisory ? [...choice, ...held] : []), '--out', file)
      await correctionCommand(selected, 'sync-plan', '--plan', file, '--propose', ...(advisory ? ['--complete-audit', String(attempt), '--confirmed-by-user', ...(before ? ['--confirm-invalidation'] : [])] : []))
    }
    // Sem resposta, o botão ficaria esperando para sempre.
    if (!respondCreated(res, statePath, state, role)) throw new Error('No correction task was created. Reload the dashboard and try again.')
  } catch (error) {
    // Se o motor gravou as tarefas antes de falhar, elas existem: o clique deu certo e a pessoa não deve criar outras iguais.
    try {
      // A auditoria que bloqueia a entrega não aceita seleção: o pedido vale por todos os achados bloqueantes.
      const chosen = role === 'security' && state?.securityAudit?.advisory !== true ? blockingCorrections(state, state?.securityAudit?.attempts?.at(-1)).map(finding => finding.id) : findings
      if (respondCreated(res, statePath, state, role, chosen.map(id => `${role}-finding:${attempt}:${id}`))) return
    } catch {}
    rmSync(file, { force: true })
    json(res, 409, { error: error.timedOut ? 'Creating the correction tasks took too long and was stopped. Nothing was created: try again.' : error.message })
  }
}

const server = createServer((req, res) => {
  try {
  const url = new URL(req.url, `http://localhost:${PORT}`)

  if (url.pathname === '/api/runs') return taggedJson(req, res, JSON.stringify(listRuns()))
  if (url.pathname === '/api/update') return void dashboardUpdate(VERSION).then(result => json(res, 200, result))
  if (url.pathname === '/api/changelog') return json(res, 200, releaseHistory(['0.0.0'], VERSION))
  if (url.pathname === '/api/health') return json(res, 200, {
    product: 'prumo', version: VERSION, pid: process.pid, mode: GLOBAL ? 'global' : 'workspace',
    readOnly: true, host: '127.0.0.1', port: server.address().port,
  })
  if (url.pathname === '/api/about') return json(res, 200, {
    product: 'prumo', version: VERSION, ...PACKAGE_ORIGIN,
    contentId: CONTENT_ID, path: PACKAGE_ROOT,
  })

  const selected = selectedGraph(url)
  const run = selected?.run

  if (['/api/agent-limit', '/api/corrections'].includes(url.pathname)) {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST required' })
    const origin = req.headers.origin
    let source, host
    try { source = new URL(origin); host = new URL(`http://${req.headers.host}`) }
    catch { return json(res, 403, { error: 'same-origin user control required' }) }
    // Os navegadores resolvem *.localhost para loopback sem arquivo hosts; somente 'prumo.localhost' é aceito, por correspondência
    // exata (nem outros subdomínios nem sufixos), e a checagem de porta, Origin e token continua valendo, de modo que a proteção
    // contra DNS rebinding permanece para qualquer outro nome.
    if (!['localhost', '127.0.0.1', '[::1]', DASHBOARD_ALIAS_HOST].includes(host.hostname) || Number(host.port) !== server.address().port ||
        source.origin !== host.origin || req.headers['x-prumo-control'] !== AGENT_CONTROL_TOKEN)
      return json(res, 403, { error: 'same-origin user control required' })
    if (!run) return json(res, 404, { error: 'no run' })
    if (req.headers['content-type'] !== 'application/json') return json(res, 415, { error: 'JSON required' })
    const limit = url.pathname === '/api/corrections' ? CORRECTIONS_BODY_LIMIT : CONTROL_BODY_LIMIT
    let body = '', oversized = false
    req.on('data', chunk => { if (!oversized) { body += chunk; if (Buffer.byteLength(body) > limit) { oversized = true; body = '' } } })
    req.on('end', async () => {
      if (oversized) return json(res, 413, { error: 'request too large' })
      if (url.pathname === '/api/corrections') return createCorrections(res, selected, body)
      let max, allRuns
      try { const value = JSON.parse(body); max = value.maxAgents; allRuns = value.allRuns ?? false } catch { return json(res, 400, { error: 'invalid JSON' }) }
      if (!Number.isSafeInteger(max) || max < 1) return json(res, 400, { error: 'maxAgents must be a positive integer' })
      if (typeof allRuns !== 'boolean') return json(res, 400, { error: 'allRuns must be a boolean' })
      const snapshot = allRuns ? catalog() : null
      const targets = allRuns ? snapshot.runs.map(item => ({ run: item.run, root: snapshot.roots.find(root => root.name === item.root).path })) : [{ run, root: selected.root }]
      const updated = []
      try {
        for (const [index, target] of targets.entries()) {
          await new Promise((resolve, reject) => execFile(process.execPath,
            [ENGINE, 'set-agent-limit', '--max', String(max), '--actor', 'dashboard-user', '--confirmed-by-user', '--run', target.run,
              ...(allRuns && index === targets.length - 1 ? ['--default'] : [])],
            { cwd: target.root, env: { ...process.env, PRUMO_ROOT: target.root, GRAPH_ROOT: target.root, PRUMO_LANG: LANG }, windowsHide: true, timeout: 30000 },
            (error, stdout, stderr) => error ? reject(new Error((stderr || stdout || error.message).trim())) : resolve()))
          updated.push({ root: target.root, run: target.run })
        }
        json(res, 200, { maxAgents: max, ...(allRuns ? { allRuns: true, updated: updated.length, defaultMaxAgents: max } : {}) })
      } catch (error) { json(res, 409, { error: error.message, updated: updated.length }) }

    })
    req.on('error', error => { if (!res.writableEnded) json(res, 400, { error: error.message }) })
    return
  }

  if (url.pathname === '/api/state') {
    if (!run) {
      if (GLOBAL && !url.searchParams.has('root') && !url.searchParams.has('run')) return json(res, 200, {
        ...EMPTY_STATE, commandMetrics: { byCommand: {}, total: 0, startedAt: null, complete: false },
      })
      return json(res, 404, { error: tr('no run') })
    }
    const p = join(selected.graphDir, run, 'state.json')
    if (!existsSync(p)) return json(res, 404, { error: tr(`run "${run}" not found`) })
    const response = stateResponse(selected.graphDir, run)
    return taggedJson(req, res, response.content, response.etag)
  }

  if (url.pathname === '/api/events') {
    const hasCursor = url.searchParams.has('after')
    const rawAfter = hasCursor ? url.searchParams.get('after') : null
    const after = hasCursor ? Number(rawAfter) : 0
    const rawLimit = url.searchParams.get('limit')
    const requestedLimit = rawLimit == null ? (hasCursor ? 1000 : 300) : Number(rawLimit)
    if ((hasCursor && rawAfter.trim() === '') || !Number.isSafeInteger(after) || after < 0)
      return json(res, 400, { error: 'invalid event cursor' })
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) return json(res, 400, { error: 'invalid event page size' })
    const limit = Math.min(5000, requestedLimit)
    if (!run) {
      if (GLOBAL && !url.searchParams.has('root') && !url.searchParams.has('run')) {
        return json(res, 200, hasCursor
          ? { events: [], next: 0, total: 0, complete: true, revision: 'empty',
            reset: after > 0 || (url.searchParams.has('revision') && url.searchParams.get('revision') !== 'empty') }
          : { events: [] })
      }
      return json(res, 404, { error: 'no run' })
    }
    const directory = join(selected.graphDir, run)
    const statePath = join(directory, 'state.json')
    const p = eventLogPath(directory, existsSync(statePath) ? eventLogSource(statePath) : {})
    if (!existsSync(p)) {
      forgetEventHistory(p)
      return json(res, 200, hasCursor
      ? { events: [], next: 0, total: 0, complete: false, revision: 'empty',
        reset: after > 0 || (url.searchParams.has('revision') && url.searchParams.get('revision') !== 'empty') }
      : { events: [] })
    }
    if (hasCursor) {
      const history = readEventHistory(p)
      const requestedRevision = url.searchParams.get('revision')
      const revisionChanged = requestedRevision != null && requestedRevision !== history.revision
      const requested = after
      const offset = revisionChanged || requested > history.events.length ? 0 : requested
      const events = history.events.slice(offset, offset + limit)
      const next = offset + events.length
      return json(res, 200, { events, next, total: history.events.length,
        complete: next >= history.events.length && history.pending.length === 0 && history.stable,
        reset: revisionChanged || offset !== requested, revision: history.revision })
    }
    const lines = readFileSync(p, 'utf8').trim().split('\n').filter(Boolean)
    return json(res, 200, { events: lines.slice(-limit).map((l) => JSON.parse(l)) })
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    const page = localizeDashboard(readFileSync(join(HERE, 'dashboard.html'), 'utf8'), language(options.lang))
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      /* Respaldo para o próprio tratamento de escape do dashboard: o texto livre de state.json é escrito por agentes,
       * e, se algum trecho dele escapar para a marcação sem ser escapado, isto impede a página de
       * alcançar qualquer coisa além da própria origem — sem scripts externos, sem requisições
       * entre origens (uma PORTA localhost diferente é uma origem diferente), sem imagens remotas.
       * 'unsafe-inline' é necessário: o dashboard é um arquivo único autocontido. */
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "connect-src 'self'; frame-src 'self'; img-src 'self' data:; font-src data:; base-uri 'none'; form-action 'none'",
    })
    return res.end(page)
  }

  res.writeHead(404)
  res.end(tr('not found'))
  /* Um state.json corrompido (ou uma leitura durante a gravação) deve custar uma resposta, nunca o processo. */
  } catch (e) {
    if (res.headersSent) res.destroy()
    else json(res, 500, { error: String(e?.message ?? e) })
  }
/* Somente loopback: este é um dashboard somente leitura para o navegador do desenvolvedor. Vincular todas
 * as interfaces exporia o estado da execução à rede local sem benefício. */
}).listen(PORT, '127.0.0.1', () => {
  diagnostic('listening', { port: server.address().port })
  let selected
  try { selected = GLOBAL ? catalog().current : currentRun() }
  catch (error) { errorLog(`[prumo] Could not read current run: ${error.message}`) }
  log(
    `[prumo] dashboard on http://localhost:${server.address().port} (run: ${selected ?? '—'}, ` +
      `auto-sync: ${SYNC_PLAN ? 'on' : 'off'})`,
  )
}).on('error', async (e) => {
  diagnostic('server-error', { code: e.code, message: e.message })
  if (e.code === 'EADDRINUSE') {
    let occupant = null
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/about`, { signal: AbortSignal.timeout(900) })
      if (response.ok) {
        const about = await response.json()
        if (about?.product === 'prumo') occupant = about
      }
    } catch { /* a porta pode pertencer a um processo não HTTP ou desconhecido */ }
    if (occupant) errorLog(tr('Port {0} is used by Prumo {1} ({2}; content {3}; path {4})', PORT,
      occupant.version ?? tr('unknown'), originLabel(occupant),
      occupant.contentId ?? tr('unknown'), occupant.path ?? tr('unknown')))
    else errorLog(tr('Port {0} is used by an unidentified process', PORT))
    errorLog(`${tr('To run a second dashboard, use --port <other>')}${RUN_FLAG ? '' : ` (${tr('add --run <name> to pin it to one run')})`}`)
    process.exit(1)
  }
  throw e
})
