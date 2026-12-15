import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeAtomicState, writingPath } from './atomic-state.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const owners = state => [...Object.values(state.phaseWorkflows ?? {}), ...Object.values(state.tasks ?? {})]

const ARCHIVE_REFERENCE = /^discoveries\/[a-f0-9]{64}\.json$/

// As referências são relativas à execução; conteúdo alterado ou ausente nunca valida planos históricos.
function readArchive(directory, reference) {
  if (!ARCHIVE_REFERENCE.test(reference)) throw new Error('Invalid discovery archive reference')
  const contents = readFileSync(join(directory, reference), 'utf8')
  if (digest(contents) !== reference.slice(12, -5)) throw new Error('Discovery archive digest mismatch')
  return JSON.parse(contents)
}

// Arquivos que a hidratação leria; quem reaproveita um estado já lido confere que nenhum deles mudou.
export function discoveryArchivePaths(state, directory) {
  return owners(state).flatMap(owner => (owner.discussionAttempts ?? []).map(round => round.discoveryArtifact))
    .filter(reference => typeof reference === 'string' && ARCHIVE_REFERENCE.test(reference)).map(reference => join(directory, reference))
}

// Só um arquivo comum cujo conteúdo confere com o sha256 do nome dispensa a regravação; um link é substituído como antes.
function archiveIntact(directory, reference, verified) {
  try { return lstatSync(join(directory, reference)).isFile() && (verified || (readArchive(directory, reference), true)) } catch { return false }
}

// A hidratação é somente em memória: leitores não migram nem reescrevem o estado.
export function hydrateDiscoveries(state, directory) {
  for (const owner of owners(state)) for (const round of owner.discussionAttempts ?? []) {
    if (!round.discoveryArtifact) continue
    try {
      const archived = readArchive(directory, round.discoveryArtifact)
      for (const key of ['discovery', 'discoveries']) if (archived[key])
        Object.defineProperty(round, key, { value: archived[key], writable: true, configurable: true })
    } catch { /* Referência indisponível mantém a validação histórica fechada. */ }
  }
  return state
}

// Grave o artefato antes da troca atômica do estado; uma falha mantém o estado anterior recuperável.
export function compactDiscoveries(state, directory) {
  for (const owner of owners(state)) for (const round of owner.discussionAttempts ?? []) {
    if (!round.endedAt) continue
    if (round.discoveryArtifact) readArchive(directory, round.discoveryArtifact)
    const discovery = round.discovery ?? (owner.discovery?.roundId === round.roundId ? owner.discovery : undefined)
    const discoveries = round.discoveries
    if (!discovery && !discoveries) continue
    const contents = JSON.stringify({ ...(discovery ? { discovery } : {}), ...(discoveries ? { discoveries } : {}) }, null, 2)
    const reference = `discoveries/${digest(contents)}.json`
    // O nome do arquivo é o sha256 do conteúdo: um arquivo existente que confere com o nome já guarda exatamente
    // este conteúdo e não precisa ser regravado a cada gravação do estado; ausente ou corrompido, é gravado de novo.
    // A referência atual já foi conferida por readArchive acima; outra referência é lida e conferida aqui.
    if (!archiveIntact(directory, reference, reference === round.discoveryArtifact)) {
      writingPath(join(directory, 'discoveries'), () => mkdirSync(join(directory, 'discoveries'), { recursive: true }))
      writeAtomicState(join(directory, reference), contents)
    }
    round.discoveryArtifact = reference
    if (discovery?.digest) round.discoveryDigest = discovery.digest
    delete round.discovery
    delete round.discoveries
  }
  return state
}
