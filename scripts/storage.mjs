import { existsSync, readFileSync, readdirSync, mkdirSync } from 'node:fs'
import { writeAtomicState } from './atomic-state.mjs'
import { homedir } from 'node:os'
import { dirname, join, resolve, relative, isAbsolute, sep, basename } from 'node:path'

export function inside(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

// Conclua o trabalho antigo já iniciado antes de alterar seu ciclo de planejamento.
export function legacyExecutionPending(state) {
  return !['phase', 'task'].includes(state.plan?.planningMode) && Object.values(state.tasks ?? {}).some(task =>
    !['done', 'skipped'].includes(task.state) && (task.attempts?.length || !['pending', 'failed'].includes(task.state)))
}

export function storageHome(env = process.env, home = homedir()) {
  if (env.PRUMO_HOME) return resolve(env.PRUMO_HOME)
  return resolve(join(home, '.local', 'share', 'prumo'))
}

// A preferência pertence a esta instalação; novos usuários continuam com três agentes.
export function personalAgentLimit(env = process.env, home = homedir()) {
  const file = join(storageHome(env, home), 'agent-preferences.json')
  if (!existsSync(file)) return 3
  const { maxAgents } = JSON.parse(readFileSync(file, 'utf8'))
  if (!Number.isSafeInteger(maxAgents) || maxAgents < 1) throw new Error('Invalid personal agent limit')
  return maxAgents
}

export function savePersonalAgentLimit(maxAgents, env = process.env, home = homedir()) {
  if (!Number.isSafeInteger(maxAgents) || maxAgents < 1) throw new Error('Invalid personal agent limit')
  const directory = storageHome(env, home)
  mkdirSync(directory, { recursive: true })
  writeAtomicState(join(directory, 'agent-preferences.json'), JSON.stringify({ maxAgents }) + '\n')
}

export function findRoot(env = process.env, cwd = process.cwd(), home = homedir()) {
  const central = storageHome(env, home)
  const explicit = env.PRUMO_ROOT || env.GRAPH_ROOT
  if (explicit) {
    const root = resolve(explicit)
    // Sessões antigas conservam GRAPH_ROOT/PRUMO_ROOT após uma mudança de instalação verificada.
    const legacy = resolve(env.GRAPH_FOREMAN_HOME || join(home, '.local', 'share', 'graph-foreman'))
    const migrated = join(central, basename(root))
    if (!existsSync(join(root, '.specs', 'graph')) && relative(legacy, dirname(root)) === '' && existsSync(join(migrated, '.specs', 'graph'))) return migrated
    if (!existsSync(root)) throw new Error(`PRUMO_ROOT points to "${root}", which does not exist`)
    if (relative(central, dirname(root)) === '' || existsSync(join(root, '.specs', 'graph'))) return root
    throw new Error(`PRUMO_ROOT must be a central workspace inside "${central}" or an existing legacy workspace`)
  }
  cwd = resolve(cwd)
  if (relative(central, cwd) !== '' && inside(central, cwd)) return join(central, relative(central, cwd).split(sep)[0])
  // Execuções existentes no projeto continuam utilizáveis; não crie novos estados locais no projeto.
  for (let current = cwd; ; current = dirname(current)) {
    if (existsSync(join(current, '.specs', 'graph'))) return current
    if (dirname(current) === current) break
  }
  let workspaces
  try {
    workspaces = readdirSync(central, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name) && existsSync(join(central, entry.name, '.specs', 'graph')))
      .map(entry => entry.name).sort()
  } catch { /* A seleção continua recusada mesmo quando o diretório não pode ser listado. */ }
  if (!workspaces) throw new Error(`Select a workspace inside "${central}" with PRUMO_ROOT, or enter an existing legacy workspace; --run selects a run, not a workspace. PRUMO_HOME selects the storage directory. Workspaces could not be listed`)
  throw new Error(`Select a workspace inside "${central}" with PRUMO_ROOT, or enter an existing legacy workspace; --run selects a run, not a workspace. PRUMO_HOME selects the storage directory. Available workspaces: ${workspaces.join(', ') || '-'}`)
}

export function graphRoots(root, central) {
  // O workspace antigo selecionado conserva o nome da URL mesmo quando um workspace central
  // possui o mesmo nome de diretório. A outra raiz recebe um identificador de exibição estável.
  const roots = new Map([[root, { name: basename(root), path: root, graphDir: join(root, '.specs', 'graph') }]])
  const names = new Set([basename(root)])
  if (existsSync(central)) for (const entry of readdirSync(central, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) continue
    const path = join(central, entry.name)
    if (relative(root, path) === '' || !existsSync(join(path, '.specs', 'graph'))) continue
    let name = entry.name
    for (let suffix = 2; names.has(name); suffix++) name = `${entry.name}-${suffix}`
    names.add(name)
    roots.set(path, { name, path, graphDir: join(path, '.specs', 'graph') })
  }
  return [...roots.values()]
}

export function globalGraphRoots(env = process.env, home = homedir()) {
  const warnings = []
  const paths = new Map()
  const key = path => process.platform === 'win32' ? path.toLowerCase() : path
  const add = path => {
    path = resolve(path)
    if (existsSync(join(path, '.specs', 'graph'))) paths.set(key(path), path)
  }

  const centrals = [...new Set([
    env.PRUMO_HOME,
    join(home, '.local', 'share', 'prumo'),
  ].filter(Boolean).map(path => resolve(path)))]
  for (const central of centrals) {
    if (!existsSync(central)) continue
    try {
      for (const entry of readdirSync(central, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) add(join(central, entry.name))
      }
    } catch { warnings.push(`Could not read workspace directory: ${central}`) }
  }

  const registry = join(home, '.local', 'share', 'prumo', 'installations.json')
  if (existsSync(registry)) {
    try {
      const entries = JSON.parse(readFileSync(registry, 'utf8'))
      if (!Array.isArray(entries)) throw new Error('expected an array')
      for (const entry of entries) {
        if (!entry || !Array.isArray(entry.projects)) {
          warnings.push('Ignored an invalid installation registry entry')
          continue
        }
        for (const project of entry.projects) {
          if (typeof project !== 'string' || !isAbsolute(project) || !existsSync(join(resolve(project), '.specs', 'graph'))) {
            warnings.push(`Ignored unavailable registered project: ${String(project)}`)
            continue
          }
          add(project)
        }
      }
    } catch { warnings.push(`Could not read installation registry: ${registry}`) }
  }

  const names = new Set()
  const roots = [...paths.values()].sort((a, b) => a.localeCompare(b)).map(path => {
    const base = basename(path)
    let name = base
    for (let suffix = 2; names.has(name); suffix++) name = `${base}-${suffix}`
    names.add(name)
    return { name, path, graphDir: join(path, '.specs', 'graph') }
  })
  return { roots, warnings: [...new Set(warnings)] }
}
