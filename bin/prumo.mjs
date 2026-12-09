#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve, join, dirname } from 'node:path'
import { HARNESSES, planInstall, applyInstall, restoreInstall, installationStatus, discoverInstallations, detectHarnesses, reconcileDashboardInstall, readInstallationMarker, installedPoFirstLanguage, inspectInstallation } from '../lib/install.mjs'
import { assertUpdateVersion, ensureGlobalCliContent, globalCliContentCurrent, globalCliState, launchUpdate, reconcileDashboardUpdate, updateGlobalCliFromPackage, updateRequest } from '../lib/update.mjs'
import { releaseHistory } from '../lib/release-notes.mjs'
import { updateProgress } from '../lib/update-progress.mjs'
import { DASHBOARD_ALIAS_URL, DASHBOARD_URL, dashboardNeedsRepair, dashboardStatus, disableDashboard, enableDashboard, readDashboardEvents, runDashboardForeground, stopDashboardForUpdate } from '../lib/autostart.mjs'
import { openDashboardBrowser, BOARD_URL } from '../lib/browser.mjs'
import { LEGACY_DASHBOARD_PORT } from '../scripts/serve-args.mjs'
import { lastDashboardExit, readDashboardErrors } from '../scripts/dashboard-diagnostics.mjs'
import { selectHarnesses } from '../lib/prompt.mjs'
import { diagnoseShellFilter } from '../lib/shell-diagnostics.mjs'
import { assertCliOptions } from '../lib/cli-args.mjs'
import { engineDashboardMismatch } from '../scripts/installation-bundle.mjs'
import { language, createTranslator, messages } from '../scripts/i18n.mjs'

let t = createTranslator(messages, language())
const print = (...parts) => console.log(...parts.map(part => t(part)))
// Uma linha basta: o navegador continua abrindo localhost.
const printAliasHint = () => print(t('Also available at {0} (no hosts file needed in Chrome, Edge or Firefox)', DASHBOARD_ALIAS_URL))
const color = (code, value, stream = process.stdout) => stream.isTTY && !('NO_COLOR' in process.env) ? `\x1b[${code}m${value}\x1b[0m` : value
const harnessLabels = {
  claude: 'Claude Code', kiro: 'Kiro', codex: 'Codex', dsh: 'DeepSeek Harness',
  antigravity: 'Antigravity', opencode: 'OpenCode', grok: 'Grok Build', copilot: 'GitHub Copilot',
  hermes: 'Hermes Agent', openclaw: 'OpenClaw',
}
const harnessOptions = Object.fromEntries(HARNESSES.map(harness => [harness, { type: 'boolean' }]))
const harnessFlags = HARNESSES.map(harness => `--${harness}`).join('|')
const packageRoot = fileURLToPath(new URL('..', import.meta.url))

function progressUi(enabled, stream = process.stdout) {
  let active = false
  const clear = () => {
    if (!active) return
    if (typeof stream.clearLine === 'function' && typeof stream.cursorTo === 'function') {
      stream.clearLine(0)
      stream.cursorTo(0)
    } else stream.write('\r\x1b[2K')
    active = false
  }
  return {
    update(percent, label) {
      if (!enabled || !stream.isTTY) return
      clear()
      active = true
      const width = 24
      const filled = Math.round(width * percent / 100)
      stream.write(`${color('36', `[${'='.repeat(filled)}${'-'.repeat(width - filled)}]`, stream)} ${String(percent).padStart(3)}% ${label}`)
    },
    clear,
    success(message, version) {
      clear()
      stream.write(`${color('32', `✓ ${message}`, stream)}\nPrumo v${version}\n`)
    },
  }
}

function printReleaseNotes(fromVersions, version) {
  const releases = releaseHistory(fromVersions, version)
  for (const release of releases) {
    if (releases.length > 1) console.log(`Prumo v${release.version}`)
    for (const section of release.sections) {
      console.log(color('1;36', section.title))
      for (const item of section.items) console.log(`- ${item}`)
    }
  }
}

function runInstall(options, { command = 'install', dryRun = false, quiet = false, reported = new Set(), onProgress } = {}) {
  const plan = planInstall(options)
  t = createTranslator(messages, plan.lang)
  if (command === 'install' && !quiet) {
    for (const group of plan.groups) {
      print(t('Changes / {0}', group.name))
      for (const item of group.changes) print(`  ${t(item.after === null ? 'remove' : 'write')}: ${item.file}`)
      for (const error of group.conflicts) print(`  ${t('conflict')}: ${t(error)}`)
      if (!group.changes.length && !group.conflicts.length) print('  ' + t('unchanged'))
    }
    for (const data of plan.data) print(data.action === 'migrate' ? t('Migrate existing data: {0} -> {1}', data.source, data.root) : t('Existing data stays in place: {0}', data.root))
    for (const warning of plan.warnings) print(`${t('pending activation')}: ${t(warning)}`)
    const result = applyInstall(plan, { dryRun, onProgress })
    for (const group of result.groups) { print(`${group.name}: ${t(group.status)}`); for (const error of group.errors) print(t(error)) }
    if (result.groups.some(group => group.status === 'conflict')) process.exitCode = 2
    print('Dry run: no files changed')
  } else if (command === 'install') {
    const result = applyInstall(plan, { dryRun, onProgress })
    for (const group of result.groups.filter(group => group.status === 'conflict')) {
      for (const error of group.errors) if (!reported.has(error)) {
        console.error(`[prumo] ${group.name}: ${t(error)}`)
        reported.add(error)
      }
    }
    if (result.groups.some(group => group.status === 'conflict')) process.exitCode = 2
  }
  const status = installationStatus(command === 'install' && !dryRun ? planInstall(options) : plan)
  if (!quiet) print(`${t('installed')}: ${t(status.installed ? 'yes' : 'no')}; ${t('configured')}: ${t(status.configured ? 'yes' : 'no')}`)
  for (const warning of status.pendingActivation) if (!reported.has(warning) && (quiet || command !== 'install' || !plan.warnings.includes(warning))) {
    (quiet ? console.error : print)(`${t('pending activation')}: ${t(warning)}`)
    reported.add(warning)
  }
  if (status.pendingActivation.length || command === 'doctor' && !status.configured) process.exitCode = 2
  return { ...status, lang: plan.lang, viable: plan.groups.every(group => group.conflicts.length === 0) }
}

function printInstallation(report, { verify = false } = {}) {
  print(t('{0}: version {1}; content {2}; language {3}; {4}', report.harness, report.version,
    report.contentId ?? t('unknown'), report.lang, report.root))
  if (report.legacyMarker) print(t('Warning: installation marker is old and has no content identity'))
  if (report.markerContentId && !report.markerContentCurrent) {
    print(t('Warning: installation marker content ID differs from its files (marker {0}, files {1})',
      report.markerContentId, report.contentId ?? t('unknown')))
  }
  if (report.markerEngineHash && !report.markerEngineCurrent) print(t('Warning: engine.mjs differs from the hash in the installation marker'))
  if (!report.packageEngineCurrent) print(t('Warning: installed engine.mjs differs from this package'))
  if (!report.packageContentCurrent) {
    print(t('Warning: installed package content differs from this package (installed {0}, expected {1})',
      report.contentId ?? t('unknown'), report.expectedContentId))
  }
  if (verify) {
    if (report.filesCurrent) print(t('Installation files match the current package'))
    else print(t('Warning: installation package is incomplete or differs from this package'))
  }
}

function registeredReports({ projects = [] } = {}) {
  const errors = []
  const entries = discoverInstallations({ cwd: process.cwd(), projects, onError: error => errors.push(error) })
  const reports = []
  for (const entry of entries) for (const root of entry.roots) {
    try {
      const marker = readInstallationMarker(root, { harness: entry.harness })
      reports.push(inspectInstallation(root, marker, { packageRoot }))
    } catch (error) { errors.push(new Error(t('Could not inspect installation {0}: {1}', root, error.message))) }
  }
  return { reports, errors }
}

try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Prumo requires Node.js 22 or newer')
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ...harnessOptions, 'shell-filter-config': { type: 'string' }, 'shell-block-evidence': { type: 'string' }, all: { type: 'boolean' },
    lang: { type: 'string' }, 'dry-run': { type: 'boolean' }, project: { type: 'string', multiple: true },
    check: { type: 'boolean' }, run: { type: 'string', short: 'r' }, 'verify-install': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
  } })
  const lang = language(values.lang)
  t = createTranslator(messages, lang)
  if (values['verify-install'] && positionals[0] !== 'status') throw new Error(t('Use --verify-install with status'))
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  if (!values.version && !values.help && positionals.length) assertCliOptions(positionals[0], values)
  if (values.version) print(version)
  else if (values.help || positionals.length === 0) {
    print(`Prumo ${version} + PO First\n\nprumo install [--all | ${harnessFlags}] [--lang en|pt-BR] [--dry-run] [--project <path>]\nprumo update [--dry-run] [--lang en|pt-BR] [--project <path>]\nprumo status [--verify-install] [--project <path>]\nprumo migrate [--check] [--run <name>]\nprumo doctor ${harnessFlags} [--lang en|pt-BR] [--project <path>]\nprumo dashboard [enable|disable|status|logs]\nprumo restore <backup>\n`)
    print(t('Dashboard at: {0}', DASHBOARD_URL))
    print('Install opens a selection of detected environments; --all selects all without prompting')
  } else if (positionals[0] === 'status') {
    if (positionals.length !== 1) {
      throw new Error('Status accepts only --verify-install and --project <path>')
    }
    const { reports, errors } = registeredReports({ projects: values.project ?? [] })
    for (const error of errors) console.error(`[prumo] ${error.message}`)
    if (!reports.length) {
      print(t('No Prumo installations found'))
      process.exitCode = 2
    } else {
      print(t('Prumo installations ({0})', reports.length))
      for (const report of reports) printInstallation(report, { verify: values['verify-install'] === true })
      if (values['verify-install'] && (errors.length || reports.some(report => !report.filesCurrent))) process.exitCode = 2
    }
  } else if (positionals[0] === 'dashboard') {
    if (positionals.length > 2) throw new Error('Dashboard accepts only enable, disable, status or logs')
    const action = positionals[1]
    if (!action) process.exitCode = runDashboardForeground()
    else if (action === 'logs') {
      await dashboardStatus()
      const events = readDashboardEvents()
      if (!events.length) print('No dashboard events recorded')
      for (const event of events) {
        const detail = event.signal ?? event.code ?? event.message ?? ''
        print(`${event.at ?? 'unknown time'}  ${event.event}  pid=${event.pid ?? '?'}${detail !== '' ? `  ${detail}` : ''}`)
      }
      const errors = readDashboardErrors()
      if (errors) print(errors)
    } else {
      if (!['enable', 'disable', 'status'].includes(action)) throw new Error(`Unknown dashboard action: ${action}`)
      const result = action === 'enable' ? await enableDashboard() : action === 'disable' ? await disableDashboard() : await dashboardStatus()
      print(t('Dashboard: {0}; {1}; {2}', t(result.process), t(result.registered ? 'registered' : 'not registered'), t(result.enabled ? 'enabled' : result.disabled ? 'disabled' : 'not configured')))
      print(t('version: {0}; content: {1}; port: {2}; URL: {3}', result.version ?? version, result.contentId ?? t('unknown'), result.port, result.url))
      if (result.slow) print(t('Dashboard responded slowly ({0} ms); the service is running', result.responseMs))
      if (action !== 'disable') printAliasHint()
      if (action === 'status' && !result.disabled && result.process === 'stopped') {
        const exit = lastDashboardExit(readDashboardEvents({ limit: 200 }))
        if (exit) {
          const when = new Date(exit.at)
          const time = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
          print(exit.signal ? t('Dashboard crashed at {0} with signal {1}', time, exit.signal) : t('Dashboard crashed at {0} with code {1}', time, exit.code))
        }
      }
      if (result.legacy) print(t('Previous dashboard still running on port {0}; run prumo update or prumo dashboard enable to move it to port {1}', LEGACY_DASHBOARD_PORT, result.port))
      if (result.origin || result.path) print(t('origin: {0}; path: {1}', result.origin ?? t('unknown'), result.path ?? t('unknown')))
      if (result.preservedDashboard) print(t('Dashboard on port {0} belongs to another environment and was preserved; origin: {1}; path: {2}',
        result.preservedDashboard.port, result.preservedDashboard.origin ?? t('unknown'), result.preservedDashboard.path))
      if (result.occupant) print(t('Dashboard on port {0} was not stopped; version: {1}; origin: {2}; path: {3}',
        result.occupant.port, result.occupant.version ?? t('unknown'), result.occupant.origin ?? t('unknown'), result.occupant.path ?? t('unknown')))
      if (action === 'enable' && result.registered && result.process === 'running') {
        const { reports } = registeredReports({ projects: values.project ?? [] })
        for (const report of reports) {
          const mismatch = engineDashboardMismatch(join(report.root, 'prumo'), result.contentId)
          if (mismatch) print(t('WARNING: {0} engine content {1} differs from dashboard content {2}; run prumo update',
            report.harness, mismatch.engineContentId, mismatch.dashboardContentId))
        }
      }

      if (result.error) console.error(`[prumo] ${t(result.error)}`)
      else if (result.conflict) console.error(`[prumo] ${t('Port {0} is used by another process', result.port)}`)
      if (result.conflict || 'ok' in result && !result.ok) process.exitCode = 2
    }
  } else if (['update', '_update'].includes(positionals[0])) {
    if (positionals.length !== 1) throw new Error('Update automatically selects installed environments; do not select a harness')
    if (positionals[0] === 'update') {
      const pendingUpdate = existsSync(join(homedir(), '.local/share/prumo/update-pending.json'))
      const global = globalCliState(packageRoot)
      const request = { dryRun: values['dry-run'] ?? false, lang: values.lang, projects: (values.project ?? []).map(path => resolve(path)), cwd: process.cwd(), updateCli: true, sourceVersion: version, globalVersion: global.version, pendingUpdate }
      const code = await launchUpdate(request, {
        globalContentCurrent: () => globalCliContentCurrent(packageRoot, global.packageRoot, lang),
        onCurrent: current => print(t('Prumo is already up to date'), `v${current}`),
        onDashboardRepair: dryRun => {
          print(dryRun ? 'Would restart the enabled Prumo dashboard' : `Dashboard restarted: ${DASHBOARD_URL}`)
          if (!dryRun) printAliasHint()
        },
      }).catch(error => {
        if (error.dashboardFailure === undefined) throw error
        throw new Error(t('Dashboard restart failed: {0}', t(error.dashboardFailure)))
      })
      if (code === null) print('No Prumo installations found; install an environment first')
      else process.exitCode = code
    } else {
      const request = updateRequest(process.env.PRUMO_UPDATE_REQUEST)
      assertUpdateVersion(request.sourceVersion, version)
      const quiet = !request.dryRun
      const progress = updateProgress({ enabled: quiet, color })
      const previousGlobal = globalCliState(packageRoot)
      const previousVersions = [previousGlobal.version]
      const dashboardBefore = await dashboardStatus()
      const installed = discoverInstallations({ ...request, onError(error) {
        console.error(`[prumo] ${error.message}`)
        process.exitCode = 2
      } })
      const checkpoint = join(homedir(), '.local/share/prumo/update-pending.json')
      let stopped = { ok: true, stopped: false }
      const stopForGlobalUpdate = async () => {
        if (dashboardBefore.process === 'stopped' && !dashboardBefore.legacy) return
        stopped = await stopDashboardForUpdate({ packageRoot: previousGlobal.packageRoot ?? packageRoot })
        if (!stopped.ok) throw new Error(t('Dashboard restart failed: {0}', t(stopped.error)))
      }
      let dashboardRestored = false
      try {
        try { previousVersions.push(...JSON.parse(readFileSync(checkpoint, 'utf8')).fromVersions) } catch { /* nenhuma atualização pendente */ }
        for (const entry of installed) for (const root of entry.roots) {
          previousVersions.push(readInstallationMarker(root, { harness: entry.harness }).version)
        }
        if (!request.dryRun) {
          mkdirSync(dirname(checkpoint), { recursive: true })
          const temporary = `${checkpoint}.${process.pid}.tmp`
          writeFileSync(temporary, JSON.stringify({ fromVersions: [...new Set(previousVersions.filter(value => typeof value === 'string'))], toVersion: version }))
          renameSync(temporary, checkpoint)
        }
        const reported = new Set()
        const nativeHarnesses = new Set(detectHarnesses({ cwd: request.cwd, projects: request.projects, includeManaged: false }))
        progress.start(t('preparing prumo update'), t('Update prepared'))
        progress.finish()
        if (request.updateCli) {
          if (request.dryRun) print(t('would update the cli'))
          else if (!globalCliContentCurrent(packageRoot, previousGlobal.packageRoot, request.lang ?? lang)) {
            progress.start(t('updating the cli'), t('CLI updated'))
            try {
              await updateGlobalCliFromPackage(packageRoot, { lang: request.lang ?? lang, beforeInstall: stopForGlobalUpdate })
              if (stopped.stopped) {
                const globalPackage = globalCliState(packageRoot).packageRoot ?? packageRoot
                const restored = await reconcileDashboardUpdate({ before: dashboardBefore, lang: request.lang, dashboardOptions: { packageRoot: globalPackage } })
                if (!restored.ok) throw new Error(t('Dashboard restart failed: {0}', t(restored.status.error ?? restored.status.process)))
                dashboardRestored = true
              }
              progress.finish()
            } catch (error) {
              throw new Error(`Global Prumo CLI update failed: ${error.message}`, { cause: error })
            }
          }
        }
        if (!installed.length) print('No Prumo installations found; install an environment first')
        else if (!quiet) print(t('would update the harness'))
        for (const entry of installed) {
          try {
            const variants = new Map()
            let firstSavedLanguage
            for (const root of entry.roots) {
              const marker = readInstallationMarker(root, { harness: entry.harness })
              previousVersions.push(marker.version)
              const saved = marker.lang
              const lang = request.lang ?? (['en', 'pt-BR'].includes(saved) ? saved : undefined)
              if (firstSavedLanguage === undefined && ['en', 'pt-BR'].includes(saved)) firstSavedLanguage = saved
              if (!variants.has(lang)) variants.set(lang, [])
              variants.get(lang).push(root)
            }
            const poFirstLang = request.lang ?? installedPoFirstLanguage(entry.harness, entry.config) ?? firstSavedLanguage ?? language(undefined)
            for (const [lang, roots] of variants) {
              t = createTranslator(messages, language(lang))
              if (nativeHarnesses.has(entry.harness)) {
                if (!quiet) print(t('would update {0}', harnessLabels[entry.harness]))
              }
              if (quiet) {
                progress.start(nativeHarnesses.has(entry.harness) ? t('updating {0}', harnessLabels[entry.harness]) : t('Updating installed Prumo files'),
                  nativeHarnesses.has(entry.harness) ? t('Updated {0}', harnessLabels[entry.harness]) : t('Installed Prumo files updated'))
                progress.suspend()
              }
              const result = runInstall({ harness: entry.harness, configRoot: entry.config, skillRoots: roots, onlyInstalled: true, cwd: request.cwd, projects: entry.projects, lang, poFirstLang }, { dryRun: request.dryRun, quiet, reported })
              if (quiet) progress.finish(result.viable && !result.pendingActivation.length)
            }
          } catch (error) { progress.clear(); console.error(`[prumo] ${t(error.message)}`); process.exitCode = 2 }
        }
        // A prévia avalia o pacote que seria instalado; o global ainda pode não conter seus arquivos.
        const globalPackage = request.dryRun && request.updateCli ? packageRoot : globalCliState(packageRoot).packageRoot ?? packageRoot
        progress.start(t('Checking dashboard'), t('Dashboard checked'))
        const dashboard = await reconcileDashboardUpdate({ dryRun: request.dryRun, before: dashboardBefore, lang: request.lang, dashboardOptions: { packageRoot: globalPackage } })
        progress.finish(dashboard.ok)
        dashboardRestored = dashboard.ok === true
        if (dashboard.action === 'enable' && request.dryRun) print('Would enable and start the Prumo dashboard')
        if (dashboard.action === 'restart' && request.dryRun) print('Would restart the enabled Prumo dashboard')
        else if (dashboard.action === 'disabled' && request.dryRun) print('Dashboard remains disabled by user preference')
        if (!dashboard.ok) {
          const detail = dashboard.status.error ?? (dashboard.status.conflict ? `port ${dashboard.status.port} is used by another process` : undefined)
          console.error(`[prumo] ${detail ? t('Dashboard restart failed: {0}', t(detail)) : t('Dashboard restart failed')}`)
          process.exitCode = 2
        }
        if (quiet && !process.exitCode) {
          t = createTranslator(messages, lang)
          progress.success(t('prumo updated successfully'), version)
          printReleaseNotes(previousVersions, version)
          rmSync(checkpoint, { force: true })
        } else {
          progress.clear()
          if (quiet) {
            print('Update incomplete; resolve the reported issues and run prumo update again')
            print(`Prumo v${globalCliState(packageRoot).version ?? version}`)
            printReleaseNotes(previousVersions, version)
          }
        }
      } finally {
        progress.clear()
        if (stopped.stopped && !dashboardRestored) {
          try {
            const globalPackage = globalCliState(packageRoot).packageRoot ?? packageRoot
            const restored = await reconcileDashboardUpdate({ before: dashboardBefore, dashboardOptions: { packageRoot: globalPackage } })
            if (!restored.ok) throw new Error(restored.status.error ?? restored.status.process)
          } catch (error) {
            console.error(`[prumo] ${t('Dashboard restart failed: {0}', t(error.message))}`)
            process.exitCode = 2
          }
        }
      }
    }
  } else if (positionals[0] === 'migrate') {
    if (positionals.length !== 1) throw new Error('Migrate accepts only --check and --run <name>')
    const engineArgs = [fileURLToPath(new URL('../scripts/engine.mjs', import.meta.url)), 'migrate']
    if (values.check) engineArgs.push('--check')
    if (values.run) engineArgs.push('--run', values.run)
    const result = spawnSync(process.execPath, engineArgs, { cwd: process.cwd(), env: process.env, stdio: 'inherit', windowsHide: true })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } else if (positionals[0] === 'restore') {
    if (!positionals[1] || positionals.length !== 2) throw new Error('Restore needs a backup directory')
    print(t('Restored {0} files; run data was not changed', restoreInstall(positionals[1])))
  } else {
    const command = positionals[0]
    if (!['install', 'doctor'].includes(command) || positionals.length !== 1) throw new Error(t('Unknown command: {0}', positionals.join(' ')))
    const selected = HARNESSES.filter(name => values[name])
    if (selected.length > 1 || command === 'doctor' && selected.length !== 1) throw new Error('Choose exactly one supported harness')
    if (values.all && (selected.length || command !== 'install')) throw new Error('Use --all only with install and without a harness flag')
    const options = { lang: values.lang, projects: values.project ?? [] }
    const detected = detectHarnesses(options)
    if (command === 'install' && selected.length === 1 && !detected.includes(selected[0])) {
      const harness = selected[0]
      throw new Error(t('{0} is not installed or configured; install or configure it before running prumo install {1}', harnessLabels[harness], `--${harness}`))
    }
    let harnesses = selected.length ? selected : detected
    if (!harnesses.length) throw new Error('No supported environments detected; install or configure a supported harness first')
    if (!selected.length) {
      print(t('Detected environments: {0}', harnesses.map(harness => harnessLabels[harness]).join(', ')))
      const allCurrent = command === 'install' && harnesses.every(harness => {
        const status = installationStatus(planInstall({ ...options, harness }))
        return status.installed && status.configured
      })
      if (!allCurrent && !values.all && (process.stdin.isTTY && process.stdout.isTTY || !values['dry-run'])) harnesses = await selectHarnesses(harnesses, { t })
    }
    if (command === 'doctor') {
      const diagnosis = diagnoseShellFilter({ config: values['shell-filter-config'], evidence: values['shell-block-evidence'] })
      if (diagnosis) print(diagnosis)
    }
    let successfulHarnesses = 0
    let doctorLang = lang
    if (command === 'install') {
      const current = []
      const pending = []
      for (const harness of harnesses) {
        const status = installationStatus(planInstall({ ...options, harness }))
        ;(status.installed && status.configured && !status.pendingActivation.length ? current : pending).push(harness)
      }
      if (current.length) print(color('32', t('Prumo v{0} is already installed in {1}', version, current.map(harness => harnessLabels[harness]).join(', '))))
      successfulHarnesses = current.length
      harnesses = pending
    }
    const dryRun = values['dry-run'] ?? false
    const quiet = command === 'install' && !dryRun
    const lifecycleInstall = command === 'install' && values.all === true && !selected.length && !values.lang && !values['dry-run'] && !values.project?.length &&
      process.env.PRUMO_POSTINSTALL_LIFECYCLE === '1' && process.env.npm_lifecycle_event === 'postinstall' &&
      resolve(process.env.npm_package_json ?? '') === join(packageRoot, 'package.json')
    const progress = progressUi(quiet)
    if (quiet) progress.update(10, t('Preparing Prumo installation'))
    let global = command === 'install' ? lifecycleInstall ? { version, packageRoot } : globalCliState(packageRoot) : null
    if (command === 'install' && global.version !== version) {
      if (dryRun) print(t('Would install global Prumo CLI {0}', version))
      else {
        progress.update(30, t('Installing Prumo CLI'))
        try {
          global = await updateGlobalCliFromPackage(packageRoot, { lang: language() })
        } catch (error) {
          progress.clear()
          throw new Error(`Global Prumo CLI installation failed: ${error.message}`, { cause: error })
        }
      }
    }
    if (command === 'install' && !lifecycleInstall) {
      const dashboardLang = lang
      if (dryRun) {
        if (!globalCliContentCurrent(packageRoot, global?.packageRoot, dashboardLang)) print(t('Would refresh global Prumo CLI content from this package'))
      } else {
        progress.update(30, t('Refreshing global Prumo CLI content'))
        try { global = await ensureGlobalCliContent(packageRoot, global, dashboardLang) }
        catch (error) { progress.clear(); throw error }
      }
    }
    for (const [index, harness] of harnesses.entries()) {
      try {
        if (quiet) progress.update(40 + Math.round(50 * (index + 1) / Math.max(harnesses.length, 1)), t('Installing {0}', harnessLabels[harness]))
        const status = runInstall({ ...options, harness }, { command, dryRun, quiet })
        if (command === 'doctor') doctorLang = status.lang
        if (command === 'install' && (dryRun ? status.viable : status.installed && status.configured)) successfulHarnesses += 1
      } catch (error) {
        progress.clear()
        if (selected.length) throw error
        console.error(`[prumo] ${harness}: ${t(error.message)}`)
        process.exitCode = 2
      }
    }
    if (command === 'install') {
      const dashboardLang = lang
      const dashboard = await reconcileDashboardInstall(successfulHarnesses, {
        openBrowser: openDashboardBrowser,
        dryRun,
        sourcePackageRoot: packageRoot,
        globalPackageRoot: global?.packageRoot,
        lang: dashboardLang,
        dashboardOptions: { packageRoot: global?.packageRoot ?? packageRoot, lang: dashboardLang },
      })
      if (dashboard.action === 'enable') print(dryRun ? 'Would enable and start the Prumo dashboard' : `Dashboard enabled: ${dashboard.status.url}`)
      else if (dashboard.action === 'restart') print(dryRun ? 'Would restart the enabled Prumo dashboard' : `Dashboard restarted: ${dashboard.status.url}`)
      else if (dashboard.action === 'disabled') print('Dashboard remains disabled by user preference')
      if (!dryRun && ['enable', 'restart'].includes(dashboard.action)) printAliasHint()
      if (dashboard.browserFailed) print(t('Could not open the default browser; open {0}', BOARD_URL))
      if (!dashboard.ok) {
        const detail = dashboard.status?.error ?? (dashboard.status?.conflict ? `port ${dashboard.status.port} is used by another process` : undefined)
        console.error(`[prumo] ${detail ? t('Dashboard setup failed: {0}', t(detail)) : t('Dashboard setup failed')}`)
        process.exitCode = 2
      }
    } else {
      const dashboard = await dashboardStatus()
      print(`dashboard: ${dashboard.process}; ${dashboard.registered ? 'registered' : 'not registered'}; ${dashboard.enabled ? 'enabled' : dashboard.disabled ? 'disabled' : 'not configured'}`)
      const { reports, errors } = registeredReports({ projects: values.project ?? [] })
      for (const error of errors) console.error(`[prumo] ${error.message}`)
      const sameLanguage = reports.filter(report => report.lang === doctorLang)
      for (const report of sameLanguage) printInstallation(report)
      if (sameLanguage.length > 1) {
        const identities = [...new Set(sameLanguage.map(report => report.contentId))]
        if (identities.some(identity => !identity)) print(t('Some registered {0} installations have unknown content IDs', doctorLang))
        else if (identities.length > 1) print(t('Registered {0} installations have different contents: {1}', doctorLang,
          sameLanguage.map(report => `${report.harness}=${report.contentId}`).join(', ')))
        else if (identities.length === 1) print(t('Registered {0} installations share content {1}', doctorLang, identities[0]))
      }
      if (dashboardNeedsRepair(dashboard)) process.exitCode = 2
    }
    if (quiet && !process.exitCode) progress.success(t('Prumo installed successfully'), version)
    else progress.clear()
  }
} catch (error) {
  console.error(`[prumo] ${t(error.message)}`)
  process.exitCode = 1
}
