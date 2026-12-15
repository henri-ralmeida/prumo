import test from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compactDiscoveries, discoveryArchivePaths, hydrateDiscoveries } from '../scripts/discovery-history.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'prumo-discovery-history-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('compactacao conserva pesquisa, perguntas, decisoes e ondas apos tres reaberturas', t => {
  const directory = fixture(t)
  const owner = { discussionAttempts: [], planningHistory: [{ round: 1, decision: 'Preservar contrato' }] }
  const state = { phaseWorkflows: { F1: owner } }
  const originals = []
  for (let n = 0; n < 4; n++) {
    hydrateDiscoveries(state, directory)
    const discovery = { roundId: `D${n}`, digest: `digest${n}`, research: [{ findings: 'evidencia' }],
      questions: [{ answer: 'sim' }], decisions: [{ answer: `regra ${n}` }] }
    originals.push(discovery)
    owner.discovery = discovery
    owner.discussionAttempts.push({ roundId: discovery.roundId, endedAt: '2026-01-01', discovery, discoveries: [discovery] })
    compactDiscoveries(state, directory)
    const persisted = JSON.parse(JSON.stringify(state))
    assert.equal(persisted.phaseWorkflows.F1.discussionAttempts.filter(round => round.discovery || round.discoveries).length, 0)
    assert.deepEqual(persisted.phaseWorkflows.F1.discovery, discovery)
  }
  const countPayloads = value => value && typeof value === 'object'
    ? Number(Array.isArray(value.research) && Array.isArray(value.questions) && Array.isArray(value.decisions)) +
      Object.values(value).reduce((total, item) => total + countPayloads(item), 0)
    : 0
  assert.equal(countPayloads(JSON.parse(JSON.stringify(state))), 1,
    'o JSON inteiro mantém uma única descoberta integral após três reaberturas')
  const persisted = JSON.stringify(state)
  hydrateDiscoveries(state, directory)
  assert.equal(JSON.stringify(state), persisted)
  assert.deepEqual(owner.discussionAttempts.map(round => round.discovery), originals)
  assert.deepEqual(owner.discussionAttempts[0].discoveries, [originals[0]])
  assert.deepEqual(owner.planningHistory, [{ round: 1, decision: 'Preservar contrato' }])
})

test('migracao conservadora cobre tarefas legadas e rodadas sem descobertas', t => {
  const directory = fixture(t)
  const discovery = { roundId: 'D1', digest: 'digest', decisions: ['sim'] }
  const state = { tasks: { T1: { discovery, discussionAttempts: [{ roundId: 'D1', endedAt: 'fim' }, { roundId: 'aberta' }, { roundId: 'cancelada', endedAt: 'fim' }] } } }
  compactDiscoveries(state, directory)
  assert.ok(state.tasks.T1.discussionAttempts[0].discoveryArtifact)
  assert.equal(state.tasks.T1.discussionAttempts[1].discoveryArtifact, undefined)
  hydrateDiscoveries(state, directory)
  assert.deepEqual(state.tasks.T1.discussionAttempts[0].discovery, discovery)
  compactDiscoveries({}, directory)
  hydrateDiscoveries({}, directory)
  const waves = { tasks: { T1: { discussionAttempts: [{ endedAt: 'fim', discoveries: [] }, {}] } } }
  compactDiscoveries(waves, directory)
  hydrateDiscoveries(waves, directory)
  assert.deepEqual(waves.tasks.T1.discussionAttempts[0].discoveries, [])
})

test('referencia ausente, adulterada ou fora da execucao fecha validacao e impede escrita', t => {
  const directory = fixture(t)
  for (const reference of ['../../secret.json', `discoveries/${'a'.repeat(64)}.json`, `discoveries/${'b'.repeat(64)}.json`]) {
    if (reference.includes('bbbb')) { mkdirSync(join(directory, 'discoveries'), { recursive: true }); writeFileSync(join(directory, reference), '{}') }
    const state = { phaseWorkflows: { F1: { discussionAttempts: [{ endedAt: 'fim', discoveryArtifact: reference }, {}] } } }
    const before = JSON.stringify(state)
    hydrateDiscoveries(state, directory)
    assert.equal(state.phaseWorkflows.F1.discussionAttempts[0].discovery, undefined)
    assert.equal(JSON.stringify(state), before)
    assert.throws(() => compactDiscoveries(state, directory))
    assert.equal(JSON.stringify(state), before)
  }
})

test('migracao ignora proprietarios vazios e conserva descoberta historica sem digest legado', t => {
  const directory = fixture(t)
  const state = { phaseWorkflows: { F1: {} }, tasks: { T1: { discovery: { roundId: 'other' },
    discussionAttempts: [{ roundId: 'old', endedAt: 'fim', discovery: { decisions: [] } },
      { roundId: 'empty', endedAt: 'fim' }, {}] } } }
  compactDiscoveries(state, directory)
  hydrateDiscoveries(state, directory)
  assert.deepEqual(state.tasks.T1.discussionAttempts[0].discovery, { decisions: [] })
})

// O cache do painel observa exatamente os arquivos que a hidratação leria; referências inválidas nunca são lidas.
test('caminhos de descoberta listam só referências válidas de fases e tarefas', () => {
  const valid = `discoveries/${'c'.repeat(64)}.json`, other = `discoveries/${'d'.repeat(64)}.json`
  const state = { phaseWorkflows: { F1: { discussionAttempts: [{ discoveryArtifact: valid }, { discoveryArtifact: '../../secret.json' }, {}] } },
    tasks: { T1: { discussionAttempts: [{ discoveryArtifact: other }] }, T2: {} } }
  assert.deepEqual(discoveryArchivePaths(state, 'run'), [join('run', valid), join('run', other)])
  assert.deepEqual(discoveryArchivePaths({}, 'run'), [])
})

const archived = (discovery, discoveries) => JSON.stringify({ ...(discovery ? { discovery } : {}), ...(discoveries ? { discoveries } : {}) }, null, 2)
const referenceOf = contents => `discoveries/${createHash('sha256').update(contents).digest('hex')}.json`

test('descoberta ja arquivada e intacta nao e regravada, e o estado persistido e o mesmo', t => {
  const directory = fixture(t)
  const discovery = { roundId: 'D1', digest: 'digest', decisions: ['sim'] }
  const state = { tasks: { T1: { discussionAttempts: [{ roundId: 'D1', endedAt: 'fim', discovery, discoveries: [discovery] }] },
    T2: { discussionAttempts: [{ roundId: 'D1', endedAt: 'fim', discovery, discoveries: [discovery] }] } } }
  compactDiscoveries(state, directory)
  const contents = archived(discovery, [discovery]), reference = referenceOf(contents), file = join(directory, reference)
  assert.equal(readFileSync(file, 'utf8'), contents)
  assert.deepEqual([state.tasks.T1, state.tasks.T2].map(task => task.discussionAttempts[0].discoveryArtifact), [reference, reference])
  const past = new Date('2020-01-01T00:00:00Z'); utimesSync(file, past, past)
  const persisted = JSON.stringify(state)
  // Cada gravação do estado hidrata e compacta de novo: o arquivo intacto permanece como estava.
  for (let save = 0; save < 2; save++) { hydrateDiscoveries(state, directory); compactDiscoveries(state, directory) }
  assert.equal(JSON.stringify(state), persisted)
  assert.equal(lstatSync(file).mtimeMs, past.getTime())
  assert.deepEqual(readdirSync(join(directory, 'discoveries')), [reference.slice(12)])
  assert.deepEqual(discoveryArchivePaths(state, directory), [file, file])
  assert.deepEqual(discoveryArchivePaths({ tasks: { T3: { discussionAttempts: [{ discoveryArtifact: '../fora.json' }, {}] }, T4: {} } }, directory), [])
})

test('descoberta nova e gravada quando o arquivo falta, esta corrompido ou e um link', t => {
  for (const damage of ['ausente', 'corrompido', 'link']) {
    const directory = fixture(t), discovery = { roundId: damage, decisions: ['nova'] }
    const contents = archived(discovery), reference = referenceOf(contents), file = join(directory, reference)
    mkdirSync(join(directory, 'discoveries'))
    if (damage === 'corrompido') writeFileSync(file, contents.slice(1))
    if (damage === 'link') {
      writeFileSync(join(directory, 'alvo.json'), contents)
      // Sem permissão para criar links no Windows, os outros casos continuam verificados.
      try { symlinkSync(join(directory, 'alvo.json'), file) } catch (error) { if (error.code === 'EPERM') continue; throw error }
    }
    const state = { tasks: { T1: { discussionAttempts: [{ roundId: damage, endedAt: 'fim', discovery }] } } }
    compactDiscoveries(state, directory)
    assert.equal(lstatSync(file).isFile(), true, damage)
    assert.equal(readFileSync(file, 'utf8'), contents, damage)
    assert.equal(state.tasks.T1.discussionAttempts[0].discoveryArtifact, reference, damage)
  }
})
