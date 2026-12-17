import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localizeDashboard } from './i18n.mjs'
import { DEFAULT_DASHBOARD_PORT } from './serve-args.mjs'

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.url)))
// Workflow instructions share one source; PO First retains its localized installation template.
export const retiredInstructionFiles = ['contracts', 'discussion', 'dispatch', 'harnesses', 'planning', 'recovery', 'review', 'runtime']
  .map(name => join('references', `${name}.pt-BR.md`))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function walk(path, base = path) {
  let entries
  try { entries = readdirSync(path, { withFileTypes: true }) } catch { return [] }
  const result = []
  for (const entry of entries) {
    const file = join(path, entry.name)
    if (entry.isDirectory()) result.push(...walk(file, base))
    else if (entry.isFile()) result.push(relative(base, file))
  }
  return result
}

export function installationBundle(lang, packageRoot = PACKAGE) {
  const files = ['README.md', 'README.pt-BR.md', 'LICENSE', ...walk(join(packageRoot, 'references')).map(path => join('references', path))]
  files.push(join('lib', 'release-notes.mjs'), join('scripts', 'release-notes.json'))
  files.push(join('scripts', 'replanning-recovery.mjs'))
  files.push(join('scripts', 'git-directory-evidence.mjs'))
  files.push(join('scripts', 'planning-context.mjs'))
  files.push(join('scripts', 'stage-skips.mjs'))
  files.push(join('scripts', 'specialist-findings.mjs'))
  files.push(join('scripts', 'investigation.mjs'))
  files.push(join('scripts', 'qa-review.mjs'))
  // Primeiro as dependências, depois os pontos de entrada e por último a descoberta. Clientes ativos concluem o trabalho sem reiniciar.
  for (const name of ['messages.json', 'region.mjs', 'i18n.mjs', 'storage.mjs', 'atomic-state.mjs', 'discovery-history.mjs', 'task-scope.mjs', 'delivery-evidence.mjs', 'recorded-timing.mjs', 'legacy-attempts.mjs', 'validation.mjs', 'cvss4.mjs', 'weakness-criteria.mjs', 'security-audit.mjs', 'run-metadata.mjs', 'task-renumber.mjs', 'execution-readiness.mjs', 'contract-drift.mjs', 'sync-plan-audit.mjs', 'task-identifiers.mjs', 'dashboard-diagnostics.mjs', 'dashboard-service.mjs', 'dashboard-supervisor.mjs', 'dashboard-update.mjs', 'dashboard.html', 'installation-bundle.mjs', 'engine-args.mjs', 'command-metrics.mjs', 'review-readiness.mjs', 'engine.mjs', 'serve-args.mjs', 'serve.mjs']) files.push(join('scripts', name))
  files.push('SKILL.md')
  return files.map(name => [name, name === join('scripts', 'dashboard.html') ? Buffer.from(localizeDashboard(readFileSync(join(packageRoot, name), 'utf8'), lang)) : readFileSync(join(packageRoot, name))])
}

export function bundleIdentity(files) {
  const pairs = files.map(([name, bytes]) => [name.replace(/\\/g, '/'), sha256(bytes)])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex').slice(0, 12)
}

export function packageIdentity(lang = 'en', { packageRoot = PACKAGE } = {}) {
  const files = installationBundle(lang, packageRoot)
  return {
    contentId: bundleIdentity(files),
    engineHash: sha256(files.find(([name]) => name === join('scripts', 'engine.mjs'))[1]),
  }
}

export function contentId(lang = 'en', options) {
  return packageIdentity(lang, options).contentId
}

// O dashboard tem bytes localizados; compare os arquivos executados nos dois idiomas, sem confiar no marcador.
export function engineDashboardMismatch(engineRoot, dashboardContentId) {
  if (typeof dashboardContentId !== 'string' || !dashboardContentId) return null
  try {
    const identities = ['en', 'pt-BR'].map(lang => bundleIdentity(installationBundle(lang, engineRoot).map(([name, bytes]) =>
      [name, name === join('scripts', 'dashboard.html')
        ? Buffer.from(bytes.toString().replace(/(const defaultLanguage = )"(?:en|pt-BR)"/, (_, prefix) => prefix + JSON.stringify(lang)))
        : bytes])))
    return identities.includes(dashboardContentId) ? null : { engineContentId: identities[0], dashboardContentId }
  } catch { return null }
}

export async function registeredDashboardDiagnostics({ home, fetch = globalThis.fetch, timeout = 3000 }) {
  let preference
  try { preference = JSON.parse(readFileSync(join(home, '.local', 'share', 'prumo', 'dashboard.json'), 'utf8')) }
  catch { return null }
  if (preference.enabled !== true || typeof preference.script !== 'string' || !isAbsolute(preference.script)) return null
  const controller = new AbortController(), replies = {}
  let timer
  // Um catálogo travado não pode impedir consultas nem execução; todos os endpoints compartilham o mesmo prazo.
  const deadline = new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve() }, timeout) })
  await Promise.race([deadline, Promise.all(['health', 'about', 'runs'].map(async endpoint => {
    try {
      const response = await fetch(`http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/api/${endpoint}`, { signal: controller.signal })
      if (response.ok) replies[endpoint] = await response.json()
    } catch { /* Falhas de observabilidade são avisos, nunca bloqueios do motor. */ }
  }))])
  clearTimeout(timer)
  const health = replies.health
  const trusted = health?.product === 'prumo' && health.mode === 'global' && health.readOnly === true
  return { available: trusted && Array.isArray(replies.runs?.runs), version: trusted ? health.version ?? null : null,
    about: trusted && replies.about?.product === 'prumo' ? replies.about : null, port: DEFAULT_DASHBOARD_PORT }
}

export async function registeredDashboardIdentity({ home, fetch = globalThis.fetch, diagnostic }) {
  let preference
  try { preference = JSON.parse(readFileSync(join(home, '.local', 'share', 'prumo', 'dashboard.json'), 'utf8')) }
  catch { return null }
  if (preference.enabled !== true || typeof preference.script !== 'string' || !isAbsolute(preference.script)) return null
  try {
    if (diagnostic !== undefined) {
      if (typeof diagnostic?.about?.contentId === 'string') return diagnostic.about.contentId
      throw new Error('Diagnóstico sem identidade disponível')
    }
    const response = await fetch(`http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/api/health`, { signal: AbortSignal.timeout(1200) })
    const health = response.ok ? await response.json() : null
    if (health?.product !== 'prumo' || health.mode !== 'global' || health.readOnly !== true) return null
    const details = await fetch(`http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/api/about`, { signal: AbortSignal.timeout(1200) })
    const about = details.ok ? await details.json() : null
    return about?.product === 'prumo' && typeof about.contentId === 'string' ? about.contentId : null
  } catch {
    // Sem resposta saudável, a cópia registrada ainda permite comparar o próximo dashboard usado.
    try { return contentId(preference.lang === 'pt-BR' ? 'pt-BR' : 'en', { packageRoot: dirname(dirname(preference.script)) }) }
    catch { return null }
  }
}
