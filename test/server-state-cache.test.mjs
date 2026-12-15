import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'

const serve = join(dirname(dirname(fileURLToPath(import.meta.url))), 'scripts', 'serve.mjs')
const sha256 = text => createHash('sha256').update(text).digest('hex')

/** Workspace isolado; os servidores encerram antes de os arquivos serem removidos. */
function workspace(t, prefix) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), prefix))
  const stops = []
  t.after(async () => {
    await Promise.allSettled(stops.map(stop => stop()))
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const root = join(home, 'project'), graph = join(root, '.specs', 'graph')
  mkdirSync(graph, { recursive: true })
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: join(home, 'central') }
  delete env.PRUMO_LANG
  const start = async ({ args = [], nodeArgs = [], extraEnv = {} } = {}) => {
    const child = spawn(process.execPath, [...nodeArgs, serve, '--port', '0', ...args], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    const closed = new Promise(resolve => child.on('close', resolve))
    stops.push(async () => { if (child.exitCode === null) child.kill(); await closed })
    const deadline = Date.now() + 60000
    while (!/localhost:\d+/.test(output) && child.exitCode === null && Date.now() < deadline) await setTimeout(30)
    const port = output.match(/localhost:(\d+)/)?.[1]
    assert.ok(port, output)
    return (path, headers = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers, signal: AbortSignal.timeout(60000) })
  }
  return { home, root, graph, central: join(home, 'central'), start }
}

// A decisão arquivada responde à pergunta bloqueante de T1; sem o arquivo íntegro, a execução volta a pedir resposta.
const archived = JSON.stringify({ discovery: { decisions: [{ resolvesQuestion: 'Q1', answer: 'Sim' },
  { question: 'Qual pasta de saída?', answer: 'Usar reports' }] } }, null, 2)
const reference = `discoveries/${sha256(archived)}.json`

function fixtureState(name = 'Cache do painel') {
  return {
    plan: { name, planningMode: 'task' },
    run: 'cache',
    qaReview: { attempts: [{ n: 1, agent: 'qa-1', startedAt: '2026-01-02T00:00:00Z', contract: {} }] },
    tasks: {
      T1: { id: 'T1', title: 'Pergunta respondida', state: 'pending', deps: [], phase: 'F1', attempts: [],
        taskPlan: { openQuestions: [{ question: 'Pode seguir?', blocking: true, questionRef: 'Q1' }] },
        discussionAttempts: [{ roundId: 'r1', endedAt: '2026-01-01T00:00:00Z', discoveryArtifact: reference }] },
      T2: { id: 'T2', title: 'Entrega com linha de base', state: 'done', deps: [], phase: 'F1', attempts: [
        { n: 1, agent: 'executor-1', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:10:00Z',
          deliveryBaseline: { files: { 'a.txt': 'x'.repeat(64) } }, scopeBaseline: { method: 'git', cwd: '/repo', files: {} }, result: 'failed' },
        { n: 2, agent: 'executor-1', startedAt: '2026-01-01T00:20:00Z', endedAt: '2026-01-01T00:30:00Z', result: 'done' },
        null] },
      T3: { id: 'T3', title: 'Sem tentativas', state: 'done', deps: [], phase: 'F1' },
      // A primeira resposta repete a decisão arquivada; a segunda é proposta do planejador e aguarda o usuário.
      T4: { id: 'T4', title: 'Respostas do plano', state: 'pending', deps: [], phase: 'F1', attempts: [],
        taskPlan: { userNowAnswerRule: 'user-verified', openQuestions: [
          { question: 'Qual pasta de saída?', answer: 'Usar reports', decideBy: 'user-now' },
          { question: 'Qual formato?', answer: 'CSV', decideBy: 'user-now' }] },
        discussionAttempts: [{ roundId: 'r1', endedAt: '2026-01-01T00:00:00Z', discoveryArtifact: reference }] },
    },
  }
}

function writeRun(graph, run, state) {
  const directory = join(graph, run)
  mkdirSync(join(directory, 'discoveries'), { recursive: true })
  writeFileSync(join(directory, reference), archived)
  writeFileSync(join(directory, 'state.json'), JSON.stringify(state))
  return directory
}

const withoutBaselines = state => {
  const copy = structuredClone(state)
  for (const task of Object.values(copy.tasks)) for (const attempt of task.attempts ?? []) {
    if (attempt) { delete attempt.deliveryBaseline; delete attempt.scopeBaseline }
  }
  return copy
}
const reasons = body => body.derived.T1.executionReadiness.reasons.map(reason => reason.code)

test('/api/state em cache equivale à leitura direta, omite só as linhas de base e responde 304 ao ETag idêntico', async t => {
  const { graph, start } = workspace(t, 'prumo-state-cache-')
  const state = fixtureState()
  writeRun(graph, 'cache', state)
  writeFileSync(join(graph, 'CURRENT'), 'cache')
  const request = await start()

  const first = await request('/api/state')
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('cache-control'), 'no-store')
  assert.equal(first.headers.get('content-type'), 'application/json')
  const etag = first.headers.get('etag')
  assert.match(etag, /^"[0-9a-f]{64}"$/)
  const text = await first.text()
  const body = JSON.parse(text)
  // Mesmo estado, mesma ordem de chaves; só as linhas de base das tentativas saem.
  const expected = withoutBaselines(state)
  assert.equal(JSON.stringify(Object.fromEntries(Object.keys(state).map(key => [key, body[key]]))), JSON.stringify(expected))
  assert.equal(Object.hasOwn(body.tasks.T2.attempts[0], 'deliveryBaseline'), false)
  assert.equal(Object.hasOwn(body.tasks.T2.attempts[0], 'scopeBaseline'), false)
  assert.equal(body.tasks.T2.attempts[0].agent, 'executor-1')
  // O painel depende de cada campo calculado: a lista é fixa, para que a falta de um deles não passe despercebida.
  assert.deepEqual(Object.keys(body), [...Object.keys(state), 'userAnswerPending', 'derived', 'securityAuditView',
    'qaReviewView', 'agentUsage', 'agentControlToken', 'commandMetrics'])
  assert.deepEqual(body.userAnswerPending, { T4: [1] })
  assert.deepEqual(body.qaReviewView, { state: 'running', attempt: 1, agent: 'qa-1', startedAt: '2026-01-02T00:00:00Z' })
  // O estado derivado é calculado com o estado hidratado completo.
  assert.equal(reasons(body).includes('questions'), false)
  assert.equal(etag, `"${sha256(text)}"`)

  const second = await request('/api/state')
  assert.equal(await second.text(), text)
  assert.equal(second.headers.get('etag'), etag)

  const notModified = await request('/api/state', { 'If-None-Match': etag })
  assert.equal(notModified.status, 304)
  assert.equal(await notModified.text(), '')
  assert.equal(notModified.headers.get('etag'), etag)
  assert.equal(notModified.headers.get('cache-control'), 'no-store')
  for (const header of [`W/${etag}`, '"outro"', `${etag}, "outro"`]) {
    const full = await request('/api/state', { 'If-None-Match': header })
    assert.equal(full.status, 200, header)
    assert.equal(await full.text(), text)
  }

  const runs = await request('/api/runs')
  const runsText = await runs.text()
  assert.equal(runs.headers.get('etag'), `"${sha256(runsText)}"`)
  assert.equal(runs.headers.get('cache-control'), 'no-store')
  const runsAgain = await request('/api/runs', { 'If-None-Match': runs.headers.get('etag') })
  assert.equal(runsAgain.status, 304)
  assert.equal(await runsAgain.text(), '')

  // Um processo novo calcula sem cache: o corpo é o mesmo, exceto o token do processo, que também muda o ETag.
  const fresh = await (await start())('/api/state')
  const freshBody = await fresh.json()
  assert.notEqual(fresh.headers.get('etag'), etag)
  assert.notEqual(freshBody.agentControlToken, body.agentControlToken)
  assert.deepEqual({ ...freshBody, agentControlToken: null }, { ...body, agentControlToken: null })

  // Erros continuam sem ETag.
  const missing = await request('/api/state?run=inexistente')
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('etag'), null)
})

test('/api/state e /api/runs nunca servem cache antigo quando estado, descoberta, preferência ou métricas mudam', async t => {
  const { graph, central, start } = workspace(t, 'prumo-state-stale-')
  const state = fixtureState()
  const directory = writeRun(graph, 'cache', state)
  writeFileSync(join(graph, 'CURRENT'), 'cache')
  const request = await start()
  const read = async path => { const response = await request(path); return { etag: response.headers.get('etag'), body: await response.json() } }

  const initial = await read('/api/state')
  assert.equal(initial.body.agentUsage.maxAgents, 3)
  assert.equal((await read('/api/runs')).body.runs[0].plan, 'Cache do painel')

  state.plan.name = 'Plano renomeado no arquivo'
  writeFileSync(join(directory, 'state.json'), JSON.stringify(state))
  const renamed = await read('/api/state')
  assert.equal(renamed.body.plan.name, 'Plano renomeado no arquivo')
  assert.notEqual(renamed.etag, initial.etag)
  assert.equal((await request('/api/state', { 'If-None-Match': initial.etag })).status, 200)
  assert.equal((await read('/api/runs')).body.runs[0].plan, 'Plano renomeado no arquivo')

  // Edição no lugar quebra o sha256 do arquivo de descoberta: a decisão deixa de valer na hora.
  writeFileSync(join(directory, reference), archived + '\n')
  const tampered = (await read('/api/state')).body
  assert.equal(reasons(tampered).includes('questions'), true)
  assert.deepEqual(tampered.userAnswerPending, { T4: [0, 1] })
  writeFileSync(join(directory, reference), archived)
  const restored = (await read('/api/state')).body
  assert.equal(reasons(restored).includes('questions'), false)
  assert.deepEqual(restored.userAnswerPending, { T4: [1] })

  // A visão da revisão de QA acompanha a troca de rodada no estado.
  state.qaReview.attempts[0].endedAt = '2026-01-02T01:00:00Z'
  state.qaReview.attempts.push({ n: 2, agent: 'qa-2', startedAt: '2026-01-03T00:00:00Z', contract: { partial: true } })
  writeFileSync(join(directory, 'state.json'), JSON.stringify(state))
  assert.deepEqual((await read('/api/state')).body.qaReviewView,
    { state: 'running', attempt: 2, agent: 'qa-2', startedAt: '2026-01-03T00:00:00Z', partial: true })

  rmSync(join(directory, reference))
  assert.equal(reasons((await read('/api/state')).body).includes('questions'), true)
  writeFileSync(join(directory, reference), archived)
  assert.equal(reasons((await read('/api/state')).body).includes('questions'), false)

  mkdirSync(central, { recursive: true })
  writeFileSync(join(central, 'agent-preferences.json'), JSON.stringify({ maxAgents: 7 }))
  assert.equal((await read('/api/state')).body.agentUsage.maxAgents, 7)

  const before = (await read('/api/state')).body.commandMetrics.total
  appendFileSync(join(directory, '.command-metrics.ndjson'), JSON.stringify({ id: '11111111-1111-4111-8111-111111111111',
    command: 'init', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:01Z', exitCode: 0 }) + '\n')
  assert.equal((await read('/api/state')).body.commandMetrics.total, before + 1)

  // A troca atômica (novo arquivo renomeado por cima) também é percebida.
  state.tasks.T3.title = 'Trocado por renomeação'
  writeFileSync(join(directory, 'state.next'), JSON.stringify(state))
  renameSync(join(directory, 'state.next'), join(directory, 'state.json'))
  assert.equal((await read('/api/state')).body.tasks.T3.title, 'Trocado por renomeação')
})

test('cache limitado reconstrói execuções descartadas e preserva formatos de estado incomuns', async t => {
  const { graph, start } = workspace(t, 'prumo-state-evict-')
  for (let index = 0; index < 18; index++) writeRun(graph, `run${index}`, { ...fixtureState(`Plano ${index}`), run: `run${index}` })
  writeRun(graph, 'lista', { plan: { name: 'Lista' }, run: 'lista', tasks: [] })
  writeRun(graph, 'nulo', null)
  writeFileSync(join(graph, 'CURRENT'), 'run0')
  const request = await start()
  const first = await (await request('/api/state?run=run0')).text()
  for (let index = 1; index < 18; index++) assert.equal((await request(`/api/state?run=run${index}`)).status, 200)
  assert.equal(await (await request('/api/state?run=run0')).text(), first)

  const list = await request('/api/state?run=lista')
  assert.equal(list.status, 200)
  assert.deepEqual((await list.json()).tasks, [])
  // state.json com null continua recusado em todas as rotas, com e sem cache.
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await request('/api/state?run=nulo')).status, 500)
    assert.equal((await request('/api/events?run=nulo')).status, 500)
  }
  assert.equal((await (await request('/api/runs')).json()).runs.some(run => run.run === 'nulo'), false)
})

test('catálogo com mais de 256 execuções não relê os estados que não mudaram', async t => {
  const { home, graph, start } = workspace(t, 'prumo-catalog-large-')
  const total = 260
  for (let index = 0; index < total; index++) {
    mkdirSync(join(graph, `run${index}`))
    writeFileSync(join(graph, `run${index}`, 'state.json'), JSON.stringify({ plan: { name: `Plano ${index}` }, tasks: {} }))
  }
  writeFileSync(join(graph, 'CURRENT'), 'run0')
  // Registra cada leitura de state.json feita pelo processo do servidor.
  const readsLog = join(home, 'reads.log'), probe = join(home, 'probe.mjs')
  writeFileSync(readsLog, '')
  writeFileSync(probe, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const read = fs.readFileSync
fs.readFileSync = (path, ...rest) => {
  if (String(path).endsWith('state.json')) fs.appendFileSync(process.env.READS_LOG, path + '\\n')
  return read(path, ...rest)
}
syncBuiltinESMExports()
`)
  const request = await start({ nodeArgs: ['--import', pathToFileURL(probe).href], extraEnv: { READS_LOG: readsLog } })
  const reads = () => readFileSync(readsLog, 'utf8').split('\n').filter(Boolean)
  const list = async () => (await (await request('/api/runs')).json()).runs
  assert.equal((await list()).length, total)
  assert.equal(reads().length, total)
  assert.equal((await list()).length, total)
  assert.equal(reads().length, total)
  writeFileSync(join(graph, 'run7', 'state.json'), JSON.stringify({ plan: { name: 'Plano alterado' }, tasks: {} }))
  assert.equal((await list()).find(run => run.run === 'run7').plan, 'Plano alterado')
  assert.deepEqual(reads().slice(total), [join(graph, 'run7', 'state.json')])
})

test('modo global ignora, com aviso, um CURRENT recente que aponta para uma execução danificada', async t => {
  const { home, central, start } = workspace(t, 'prumo-global-damaged-')
  const healthy = join(central, 'saudavel', '.specs', 'graph'), damaged = join(central, 'danificado', '.specs', 'graph')
  writeRun(healthy, 'cache', fixtureState())
  writeRun(damaged, 'nulo', null)
  writeFileSync(join(healthy, 'CURRENT'), 'cache')
  utimesSync(join(healthy, 'CURRENT'), new Date('2026-01-01'), new Date('2026-01-01'))
  writeFileSync(join(damaged, 'CURRENT'), 'nulo')
  const request = await start({ args: ['--global'], extraEnv: { PRUMO_ROOT: '', HOME: home, USERPROFILE: home } })
  for (let attempt = 0; attempt < 2; attempt++) {
    const runs = await (await request('/api/runs')).json()
    assert.equal(runs.currentRoot, 'saudavel')
    assert.ok(runs.warnings.some(warning => warning.includes('Ignored invalid CURRENT') && warning.includes('danificado')))
    const selected = await request('/api/state')
    assert.equal(selected.status, 200)
    assert.equal((await selected.json()).plan.name, 'Cache do painel')
  }
})

test('/api/events reaproveita o estado lido e ainda valida o caminho do histórico a cada consulta', async t => {
  const { graph, start } = workspace(t, 'prumo-events-cache-')
  const backup = 'task-id-backups/11111111-1111-4111-8111-111111111111'
  const state = { ...fixtureState(), eventLog: `${backup}/events.ndjson` }
  const directory = writeRun(graph, 'cache', state)
  writeRun(graph, 'sem-eventos', { ...fixtureState(), run: 'sem-eventos' })
  mkdirSync(join(directory, backup), { recursive: true })
  writeFileSync(join(directory, backup, 'events.ndjson'), JSON.stringify({ type: 'task_note', task: 'T1' }) + '\n')
  writeFileSync(join(graph, 'CURRENT'), 'cache')
  const request = await start()

  // Com root e run explícitos o catálogo não é lido: o próprio /api/events lê o estado uma vez e reaproveita a leitura.
  for (let attempt = 0; attempt < 2; attempt++) {
    const direct = await request('/api/events?root=project&run=sem-eventos&after=0')
    assert.equal(direct.status, 200)
    assert.deepEqual((await direct.json()).events, [])
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await (await request('/api/events')).json(), { events: [{ type: 'task_note', task: 'T1' }] })
    const empty = await request('/api/events?run=sem-eventos&after=0')
    assert.equal(empty.status, 200)
    assert.deepEqual((await empty.json()).events, [])
  }
  // Sem tocar no state.json, um link no caminho do histórico passa a ser recusado.
  const real = join(directory, 'task-id-backups', 'real')
  renameSync(join(directory, backup), real)
  symlinkSync(real, join(directory, backup), process.platform === 'win32' ? 'junction' : 'dir')
  for (let attempt = 0; attempt < 2; attempt++) {
    const refused = await request('/api/events')
    assert.equal(refused.status, 500)
    assert.match((await refused.json()).error, /linked paths/)
  }
  // Trocar o campo eventLog no estado troca a fonte do histórico.
  delete state.eventLog
  writeFileSync(join(directory, 'state.json'), JSON.stringify(state))
  writeFileSync(join(directory, 'events.ndjson'), JSON.stringify({ type: 'task_note', task: 'T2' }) + '\n')
  assert.deepEqual(await (await request('/api/events?root=project&run=cache')).json(), { events: [{ type: 'task_note', task: 'T2' }] })
  assert.deepEqual(await (await request('/api/events')).json(), { events: [{ type: 'task_note', task: 'T2' }] })
  assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), JSON.stringify(state))
})
