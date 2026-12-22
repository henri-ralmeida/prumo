import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const service = fileURLToPath(new URL('../scripts/dashboard-service.mjs', import.meta.url))
import { stopRequestedSince } from '../scripts/dashboard-supervisor.mjs'
import * as autostart from '../lib/autostart.mjs'
import { legacyAbsentApi } from './fixtures/legacy-absent.mjs'

const { dashboardNeedsRepair, readDashboardEvents, runDashboardForeground } = autostart
const { dashboardHealth, dashboardStatus, disableDashboard, enableDashboard, restartDashboard, stopDashboardForUpdate } = legacyAbsentApi(autostart)

test('readiness never reserves the startup port and protects occupied or uncertain ports', async t => {
  for (const [event, code, expected] of [['error', 'ECONNREFUSED', 'stopped'], ['connect', null, 'conflict'], ['error', 'ETIMEDOUT', 'conflict']]) {
    await t.test(expected + ' ' + (code ?? event), async t => {
      t.mock.method(net.Server.prototype, 'listen', () => { throw new Error('a readiness probe must not bind the dashboard port') })
      t.mock.method(net, 'createConnection', options => {
        assert.deepEqual(options, { port: 4949, host: '127.0.0.1' })
        const socket = new EventEmitter()
        socket.destroy = () => {}
        socket.unref = () => {}
        socket.setTimeout = () => {}
        queueMicrotask(() => socket.emit(event, { code }))
        return socket
      })
      const health = await dashboardHealth({ fetch: async () => { throw new Error('not ready') }, delay: async () => {} })
      assert.equal(health.state, expected)
    })
  }
})

test('prontidão aguarda entre tentativas limitadas sem assumir controle de uma porta ocupada', async t => {
  let probes = 0
  const f = fixture(t, 'win32', {
    fetch: async () => { probes++; throw new Error('Identidade temporariamente indisponível') },
    portAvailable: async () => false,
    delay: undefined,
    readinessInterval: 5,
  })
  const start = performance.now()
  const result = await dashboardHealth(f.options)
  assert.equal(result.state, 'conflict')
  assert.equal(probes, 3)
  assert.ok(performance.now() - start >= 5)
  assert.deepEqual(f.calls, [])
})

function fixture(t, platform, extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'prumo autostart-'))
  t.after(() => {
    assert.ok(home.startsWith(join(tmpdir(), 'prumo autostart-')))
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const calls = []
  let task = false
  let running = false
  const contentId = extra.contentId ?? 'fixture-content'
  const node = join(home, 'Node JS', platform === 'win32' ? 'node.exe' : 'node')
  const script = join(home, 'Prumo Package', 'scripts', 'serve.mjs')
  const options = {
    platform, home, node, script, version: '1.3.0', contentId, env: {}, lang: extra.lang, uid: () => 1234,
    portAvailable: async () => true,
    listProcessIds: () => [],
    delay: async () => {},
    readinessAttempts: 3,
    spawn: () => ({ pid: null }),
    exec(file, args) {
      calls.push([file, args])
      if (file === 'schtasks' && args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (file === 'schtasks' && args[0] === '/Create') task = true
      if (file === 'schtasks' && args[0] === '/Run') running = true
      if (file === 'schtasks' && args[0] === '/End') running = false
      if (file === 'schtasks' && args[0] === '/Delete') { task = false; running = false }
      if (file === 'launchctl' && args[0] === 'kickstart') running = true
      if (file === 'launchctl' && args[0] === 'bootout') running = false
      if (file === 'systemctl' && args[1] === 'show-environment') return { status: 0, stdout: '' }
      if (file === 'systemctl' && args.join(' ') === '--user enable --now prumo-dashboard.service') running = true
      if (file === 'systemctl' && args.join(' ') === '--user disable --now prumo-dashboard.service') running = false
      return { status: 0, stdout: '' }
    },
    ...extra,
    fetch: async (url, init) => {
      if (String(url).endsWith('/api/about')) {
        if (extra.fetchAbout) return extra.fetchAbout(url, init)
        return { ok: true, json: async () => ({ product: 'prumo', version: '1.3.0', origin: 'global', contentId: options.contentId, path: home }) }
      }
      if (extra.fetch) return extra.fetch(url, init)
      if (!running) throw new Error('not running')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
  }
  return { home, node, script, calls, options }
}

const preference = home => JSON.parse(readFileSync(join(home, '.local', 'share', 'prumo', 'dashboard.json'), 'utf8'))

for (const action of [enableDashboard, restartDashboard]) for (const stage of ['login', 'launch', 'unresponsive', 'foreign']) {
  test(`${action.name}: porta ocupada ${stage} aguarda identidade e protege seu ocupante`, async t => {
    let occupied = stage !== 'launch', probes = 0, pid = 7100
    const spawned = [], killed = []
    const f = fixture(t, 'win32', {
      lang: 'pt-BR', exec: () => ({ status: 1 }),
      portAvailable: async () => !occupied,
      fetch: async () => {
        if (!occupied) throw new Error('parado')
        if (stage === 'foreign') return { ok: true, json: async () => ({ product: 'outro' }) }
        if (++probes <= 6 || stage === 'unresponsive') throw Object.assign(new Error('iniciando'), { name: 'TimeoutError' })
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid }) }
      },
      readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--lang', 'pt-BR'],
      spawn(_node, args) { spawned.push(args); occupied = true; probes = 0; return { pid: ++pid } },
      kill(value) { killed.push(value); occupied = false },
    })
    f.options.env.APPDATA = join(f.home, 'AppData')
    const data = join(f.home, '.local/share/prumo')
    mkdirSync(data, { recursive: true })
    const before = { enabled: true, mechanism: 'windows-startup', node: f.node, script: f.script, pid, lang: 'pt-BR' }
    writeFileSync(join(data, 'dashboard.json'), JSON.stringify(before))
    const result = await action(f.options)
    const ready = stage === 'login' || stage === 'launch'
    assert.equal(result.ok, ready)
    assert.equal(result.process, ready ? 'running' : stage === 'unresponsive' ? 'unresponsive' : 'conflict')
    if (ready) {
      assert.equal(result.error, undefined)
      assert.equal(preference(f.home).pid, pid, 'o registro conserva o PID do servidor comprovado')
      assert.equal(spawned.length, action === enableDashboard && stage === 'login' ? 0 : 1)
      assert.deepEqual(killed, action === restartDashboard && stage === 'login' ? [7100] : [])
    } else {
      assert.equal(spawned.length, 0)
      assert.deepEqual(killed, [])
      assert.deepEqual(preference(f.home), before)
    }
  })
}

for (const occupant of ['prumo', 'other']) {
  test(`enable confirma ${occupant} iniciado durante o registro antes de criar outro processo`, async t => {
    let occupied = false
    const f = fixture(t, 'win32', {
      exec: () => { occupied = true; return { status: 1 } },
      portAvailable: async () => !occupied,
      fetch: async () => {
        if (!occupied) throw new Error('parado')
        return { ok: true, json: async () => ({ product: occupant, mode: 'global', readOnly: true, version: '1.3.0', pid: 7200 }) }
      },
      readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949'],
      spawn: () => assert.fail('nao deve disputar a porta ocupada'),
      kill: () => assert.fail('nao deve encerrar o ocupante'),
    })
    f.options.env.APPDATA = join(f.home, 'AppData')
    const result = await enableDashboard(f.options)
    assert.equal(result.ok, occupant === 'prumo')
    assert.equal(result.process, occupant === 'prumo' ? 'running' : 'conflict')
    if (occupant === 'prumo') assert.equal(preference(f.home).pid, 7200)
  })
}

test('status identifica resposta lenta do Prumo sem declarar parada ou encerrar o processo', async t => {
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const f = fixture(t, 'win32', {
    fetch: async () => {
      clock += 2400
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    spawn: () => assert.fail('uma resposta lenta não autoriza criar outro processo'),
    kill: () => assert.fail('uma resposta lenta não autoriza encerrar o processo'),
  })
  const result = await dashboardStatus(f.options)
  assert.equal(result.process, 'running')
  assert.equal(result.conflict, false)
  assert.equal(result.slow, true)
  assert.equal(result.responseMs, 2400)
  assert.ok(f.calls.every(([, args]) => args[0] === '/Query'), 'o status pode consultar o registro, sem alterá-lo')
})

test('consulta lenta em porta ocupada respeita o prazo total sem encerrar o ocupante', async t => {
  let clock = 0, probes = 0
  t.mock.method(Date, 'now', () => { clock += 1000; return clock })
  const f = fixture(t, 'win32', {
    readinessAttempts: 30, readinessInterval: 10,
    fetch: async () => { probes++; throw new Error('sem resposta') },
    portAvailable: async () => false,
    spawn: () => assert.fail('nao deve criar outro processo'),
    kill: () => assert.fail('nao deve encerrar o ocupante'),
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.process, 'unresponsive')
  assert.equal(probes, 9, 'uma consulta inicial, uma rodada dentro do prazo e a leitura final do status')
})

for (const outcome of ['stopped', 'unverified', 'kill-failed', 'still-running']) {
  test(`update para somente o dashboard comprovado e preserva preferencias: ${outcome}`, async t => {
    let running = true
    const killed = []
    const f = fixture(t, 'win32', {
      fetch: async () => {
        if (!running) throw new Error('stopped')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, pid: 777 }) }
      },
      readProcessCommand: () => outcome === 'unverified' ? ['other'] : [f.node, f.script, '--global', '--port', '4949'],
      kill: pid => {
        killed.push(pid)
        if (outcome === 'kill-failed') throw new Error('denied')
        if (outcome !== 'still-running') running = false
      },
    })
    const path = join(f.home, '.local/share/prumo/dashboard.json')
    mkdirSync(join(f.home, '.local/share/prumo'), { recursive: true })
    const before = { enabled: true, mechanism: 'windows-startup', node: f.node, script: f.script }
    writeFileSync(path, JSON.stringify(before))
    const result = await stopDashboardForUpdate(f.options)
    assert.equal(result.ok, outcome === 'stopped')
    assert.deepEqual(killed, outcome === 'unverified' ? [] : [777])
    assert.equal(stopRequestedSince(f.home, 0), result.ok, 'Somente uma parada realizada deve impedir a recuperação posterior')
    assert.deepEqual(preference(f.home), before)
    assert.deepEqual(f.calls, [], 'parar para atualizar nao altera o registro de login')
  })
}

test('update preserva programa alheio e aceita dashboard ja parado', async t => {
  const f = fixture(t, 'win32', {
    fetch: async () => ({ ok: true, json: async () => ({ product: 'other' }) }),
    kill: () => { throw new Error('nao deve encerrar') },
  })
  assert.equal((await stopDashboardForUpdate(f.options)).ok, false)
  assert.deepEqual(await stopDashboardForUpdate({ ...f.options, fetch: async () => { throw new Error('stopped') } }), { ok: true, stopped: false })
  assert.deepEqual(f.calls, [])
})

for (const [platform, mechanism] of [['linux', 'systemd'], ['darwin', 'launchd']]) {
  test(`update suspende ${mechanism} sem desabilitar o registro`, async t => {
    let running = true
    const f = fixture(t, platform, {
      exec: (file, args) => { f.calls.push([file, args]); running = false; return { status: 0 } },
      fetch: async () => {
        if (!running) throw new Error('stopped')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true }) }
      },
      kill: () => { throw new Error('o servico usa seu gerenciador') },
    })
    const path = join(f.home, '.local/share/prumo/dashboard.json')
    mkdirSync(join(f.home, '.local/share/prumo'), { recursive: true })
    const before = { enabled: true, mechanism, node: f.node, script: f.script }
    writeFileSync(path, JSON.stringify(before))
    assert.deepEqual(await stopDashboardForUpdate(f.options), { ok: true, stopped: true })
    assert.deepEqual(preference(f.home), before)
    assert.equal(f.calls.length, 1)
    assert.ok(f.calls[0][1].includes(platform === 'linux' ? 'stop' : 'bootout'))
    // O lançador do dashboard não recria o processo que a atualização encerra de propósito.
    assert.ok(readDashboardEvents({ home: f.home }).some(event => event.event === 'stop-requested' && event.mechanism === mechanism))
  })
}

test('porta ocupada com consulta temporariamente indisponível confirma o dashboard antes de agir', async t => {
  let probes = 0, delays = 0
  const f = fixture(t, 'win32', {
    portAvailable: async () => false,
    delay: async () => { delays += 1 },
    fetch: async () => {
      probes += 1
      if (probes < 3) throw Object.assign(new Error('Consulta temporariamente indisponível'), { name: 'TimeoutError' })
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
  })
  assert.equal((await dashboardHealth(f.options)).state, 'running')
  assert.equal(probes, 3)
  assert.equal(delays, 2)
  assert.deepEqual(f.calls, [])
})

test('porta ocupada sem identidade continua protegida após consultas limitadas', async t => {
  let probes = 0, delays = 0
  const f = fixture(t, 'win32', {
    portAvailable: async () => false,
    delay: async () => { delays += 1 },
    fetch: async () => { probes += 1; throw new Error('Sem resposta') },
  })
  assert.equal((await dashboardHealth(f.options)).state, 'conflict')
  assert.equal(probes, 3)
  assert.equal(delays, 2)
  assert.deepEqual(f.calls, [])
})

test('resposta de outro programa recusa a operação sem novas consultas', async t => {
  let probes = 0, delays = 0
  const f = fixture(t, 'win32', {
    delay: async () => { delays += 1 },
    fetch: async () => { probes += 1; return { ok: true, json: async () => ({ product: 'outro' }) } },
  })
  assert.equal((await dashboardHealth(f.options)).state, 'conflict')
  assert.equal(probes, 1)
  assert.equal(delays, 0)
  assert.deepEqual(f.calls, [])
})

test('reinício recupera consulta indisponível e encerra somente o processo comprovado', async t => {
  let probes = 0, running = true, activePid = 5200
  const killed = [], spawned = []
  const f = fixture(t, 'linux', {
    lang: 'en', exec: () => ({ status: 1 }), portAvailable: async () => !running,
    fetch: async () => {
      probes += 1
      if (probes <= 2 || !running) throw new Error('Consulta indisponível')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid: activePid }) }
    },
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--lang', 'en'],
    kill(pid) { killed.push(pid); running = false },
    spawn(node, args) { spawned.push([node, args]); running = true; activePid = 5201; return { pid: activePid } },
  })
  const data = join(f.home, '.local/share/prumo')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify({ enabled: true, mechanism: 'xdg', node: f.node, script: f.script, pid: 5200, lang: 'en' }))
  assert.equal((await restartDashboard(f.options)).ok, true)
  assert.deepEqual(killed, [5200])
  assert.equal(spawned.length, 1)
  assert.equal(preference(f.home).pid, 5201)
})

for (const startupDelay of [80, Infinity]) {
  test(`reinício no Windows aguarda inicialização ${startupDelay === Infinity ? 'indisponível com limite' : 'após cinco segundos'}`, async t => {
    let running = true, launched = false, ticks = 0, pid = 5300
    const killed = [], launches = []
    const f = fixture(t, 'win32', {
      readinessAttempts: undefined, lang: 'en',
      portAvailable: async () => !running,
      delay: async () => { if (launched && ++ticks >= startupDelay) running = true },
      fetch: async () => {
        if (!running) throw new Error('Inicialização pendente')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid }) }
      },
      spawn(node, args) { launched = true; pid = 5301; launches.push(args); return { pid } },
      readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--lang', 'en'],
      kill(value) { killed.push(value); running = false },
    })
    const data = join(f.home, '.local/share/prumo')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'dashboard.json'), JSON.stringify({ enabled: true, mechanism: 'windows-startup', node: f.node, script: f.script, pid: 5300, lang: 'en' }))
    const result = await restartDashboard(f.options)
    assert.equal(result.ok, startupDelay !== Infinity, 'o prazo deve aceitar início lento e recusar um serviço que nunca inicia')
    assert.deepEqual(killed, [5300])
    assert.equal(launches.length, 1)
    if (startupDelay !== Infinity) assert.equal(preference(f.home).pid, 5301)
    else { assert.equal(ticks, 299); assert.equal(preference(f.home).pid, 5301) }
  })
}

for (const platform of ['linux', 'win32']) for (const previousLang of ['en', 'pt-BR']) {
  test(`${platform}: desativação recusada conserva identidade ${previousLang} para uma nova tentativa`, async t => {
    let running = true
    const killed = [], lang = previousLang === 'en' ? 'pt-BR' : 'en'
    const f = fixture(t, platform, {
      lang, exec: () => ({ status: 1 }),
      fetch: async () => {
        if (!running) throw new Error('stopped')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid: 4311 }) }
      },
      readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--lang', previousLang],
      kill(pid) {
        killed.push(pid)
        if (killed.length === 1) throw Object.assign(new Error('Acesso recusado'), { code: 'EPERM' })
        running = false
      },
    })
    f.options.env.APPDATA = join(f.home, 'AppData')
    const data = join(f.home, '.local/share/prumo')
    mkdirSync(data, { recursive: true })
    const before = { enabled: true, mechanism: platform === 'win32' ? 'windows-startup' : 'xdg',
      node: f.node, script: f.script, pid: 4311, lang: previousLang }
    writeFileSync(join(data, 'dashboard.json'), JSON.stringify(before))
    assert.equal((await disableDashboard(f.options)).ok, false)
    assert.deepEqual(preference(f.home), { ...before, enabled: false })
    assert.equal((await disableDashboard(f.options)).ok, true)
    assert.deepEqual(killed, [4311, 4311])
    assert.equal(preference(f.home).pid, undefined)
    assert.equal(preference(f.home).enabled, false)
  })
}

for (const platform of ['linux', 'win32']) for (const previousLang of ['en', 'pt-BR']) {
  test(`${platform}: falha no registro preserva PID e idioma ${previousLang} do dashboard atual`, async t => {
    const lang = previousLang === 'en' ? 'pt-BR' : 'en', killed = []
    let running = true
    const f = fixture(t, platform, {
      lang, exec: () => ({ status: 1 }),
      fetch: async () => {
        if (!running) throw new Error('stopped')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid: 4301 }) }
      },
      readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--lang', previousLang],
      kill(pid) { killed.push(pid); running = false },
    })
    f.options.env.APPDATA = join(f.home, 'AppData')
    const data = join(f.home, '.local/share/prumo')
    mkdirSync(data, { recursive: true })
    const before = { enabled: true, mechanism: platform === 'win32' ? 'windows-startup' : 'xdg',
      node: f.node, script: f.script, pid: 4301, lang: previousLang }
    writeFileSync(join(data, 'dashboard.json'), JSON.stringify(before))
    const entry = platform === 'win32'
      ? join(f.options.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup/Prumo Dashboard.vbs')
      : join(f.home, '.config/autostart/prumo-dashboard.desktop')
    mkdirSync(entry, { recursive: true })
    const result = await enableDashboard(f.options)
    assert.equal(result.ok, false)
    assert.match(result.error, /Startup registration failed/)
    assert.deepEqual(preference(f.home), before)
    assert.deepEqual(killed, [])
    rmdirSync(entry)
    const disabled = await disableDashboard(f.options)
    assert.equal(disabled.ok, true)
    assert.deepEqual(killed, [4301])
  })
}

for (const platform of ['linux', 'win32']) for (const previousLang of ['en', 'pt-BR']) for (const action of ['enable', 'restart']) {
  test(`${platform}: ${action} ao trocar idioma reconhece o processo gerenciado no idioma anterior ${previousLang}`, async t => {
    const lang = previousLang === 'en' ? 'pt-BR' : 'en', killed = []
    let running = true, liveLang = previousLang
    const f = fixture(t, platform, {
      lang,
      exec(file) {
        return { status: 1 }
      },
      spawn: () => { running = true; liveLang = lang; return { pid: 4301 } },
      fetchAbout: async () => ({ ok: true, json: async () => ({ product: 'prumo', version: '1.3.0', origin: 'global',
        contentId: liveLang === lang ? 'fixture-content' : 'previous-content', path: f.home }) }),
      fetch: async () => {
        if (!running) throw new Error('stopped')
        return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0', pid: 4301 }) }
      },
      readProcessCommand: () => {
        const args = [f.node, f.script, '--global', '--port', '4949', '--lang', liveLang]
        return platform === 'win32' ? { executable: f.node, commandLine: args.map(arg => `"${arg}"`).join(' ') } : args
      },
      kill(pid) { killed.push(pid); running = false },
    })
    f.options.env.APPDATA = join(f.home, 'AppData')
    const data = join(f.home, '.local/share/prumo')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'dashboard.json'), JSON.stringify({ enabled: true, mechanism: platform === 'win32' ? 'windows-startup' : 'xdg',
      node: f.node, script: f.script, pid: 4301, lang: previousLang }))
    const result = await (action === 'enable' ? enableDashboard : restartDashboard)(f.options)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.deepEqual(killed, [4301])
    assert.equal(preference(f.home).lang, lang)
    assert.equal(liveLang, lang)
  })
}

for (const lang of [undefined, 'en', 'pt-BR']) test(`reinício recusado preserva preferência de idioma ${String(lang)}`, async t => {
  const f = fixture(t, 'win32', {
    lang: 'pt-BR',
    fetch: async () => ({ ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }),
    kill: () => assert.fail('Processo sem identidade não pode ser encerrado'),
  })
  f.options.env.APPDATA = join(f.home, 'AppData')
  const data = join(f.home, '.local/share/prumo')
  mkdirSync(data, { recursive: true })
  const before = { enabled: true, mechanism: 'windows-startup', pid: 424242, node: f.node, script: f.script,
    ...(lang === undefined ? {} : { lang }) }
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify(before))
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, false)
  assert.match(result.error, /ownership verification failed/)
  assert.deepEqual(preference(f.home), before)
})

test('disable remove o Startup criado por um restart que falhou na identificação do processo', async t => {
  const f = fixture(t, 'win32', {
    fetch: async () => ({ ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }),
    exec: () => ({ status: 1, stderr: 'Access denied' }),
    kill: () => assert.fail('Não pode encerrar processo sem identidade comprovada'),
  })
  f.options.env.APPDATA = join(f.home, 'AppData')
  const data = join(f.home, '.local/share/prumo')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify({ enabled: true, mechanism: 'schtasks', node: f.node, script: f.script }))
  const startup = join(f.options.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup/Prumo Dashboard.vbs')
  const restarted = await restartDashboard(f.options)
  assert.equal(restarted.ok, false)
  assert.match(restarted.error, /ownership verification failed/)
  assert.ok(existsSync(startup))
  assert.equal(preference(f.home).mechanism, 'windows-startup')
  const disabled = await disableDashboard(f.options)
  assert.equal(existsSync(startup), false)
  assert.equal(preference(f.home).enabled, false)
  assert.equal(disabled.ok, false, 'O processo desconhecido continua ativo e deve ser informado')
})

test('doctor policy distinguishes opt-out from missing, stopped and conflicting services', () => {
  assert.equal(dashboardNeedsRepair({ disabled: true, registered: false, process: 'stopped', conflict: false }), false)
  assert.equal(dashboardNeedsRepair({ disabled: false, registered: false, process: 'stopped', conflict: false }), true)
  assert.equal(dashboardNeedsRepair({ disabled: false, registered: true, process: 'stopped', conflict: false }), true)
  assert.equal(dashboardNeedsRepair({ disabled: false, registered: true, process: 'conflict', conflict: true }), true)
  assert.equal(dashboardNeedsRepair({ disabled: false, registered: true, process: 'running', conflict: false }), false)
  assert.equal(dashboardNeedsRepair({ disabled: false, registered: true, process: 'running', conflict: false, contentCurrent: false }), true)
})

test('status registra uma única observação quando o processo habilitado desaparece', async t => {
  const f = fixture(t, 'linux', { exec: () => ({ status: 1, stdout: '' }) })
  const data = join(f.home, '.local/share/prumo')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify({
    enabled: true, mechanism: 'xdg', pid: 9876, node: f.node, script: f.script,
  }))
  await dashboardStatus(f.options)
  await dashboardStatus(f.options)
  const observations = readDashboardEvents({ home: f.home }).filter(event => event.event === 'stale-process')
  assert.equal(observations.length, 1)
  assert.equal(observations[0].pid, 9876)
})

test('ações de controle ficam registradas antes de alterar o processo', async t => {
  const f = fixture(t, 'linux', { exec: () => ({ status: 1, stdout: '' }) })
  const data = join(f.home, '.local/share/prumo')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify({
    enabled: false, mechanism: 'xdg', pid: 4321, node: f.node, script: f.script,
  }))
  await restartDashboard(f.options)
  await disableDashboard(f.options)
  const events = readDashboardEvents({ home: f.home }).map(event => event.event)
  assert.deepEqual(events, ['restart-requested', 'disable-requested'])
})

test('Windows creates one ONLOGON task with absolute quoted paths and persists opt-out', async t => {
  const f = fixture(t, 'win32')
  const enabled = await enableDashboard(f.options)
  assert.equal(enabled.ok, true)
  const create = f.calls.find(([file, args]) => file === 'schtasks' && args[0] === '/Create')[1]
  assert.deepEqual(create.slice(0, 6), ['/Create', '/F', '/SC', 'ONLOGON', '/TN', 'Prumo Dashboard'])
  assert.match(create.at(-1), /^".*node\.exe" ".*dashboard-service\.mjs" ".*serve\.mjs" "--global" "--port" "4949"$/)
  assert.ok(f.calls.some(([file, args]) => file === 'schtasks' && args[0] === '/Run'))
  assert.equal((await dashboardStatus(f.options)).registered, true)
  await enableDashboard(f.options)
  assert.equal(f.calls.filter(([file, args]) => file === 'schtasks' && args[0] === '/Create').length, 2, 'replace, never duplicate')
  const disabled = await disableDashboard(f.options)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.registered, false)
  assert.equal(preference(f.home).enabled, false)
  await disableDashboard(f.options)
  assert.equal(preference(f.home).enabled, false)
})

test('O idioma escolhido para o dashboard continua após reiniciar, mantendo a interface na preferência salva', async t => {
  const f = fixture(t, 'win32', { lang: 'pt-BR' })
  const enabled = await enableDashboard(f.options)
  assert.equal(enabled.ok, true)
  assert.equal(preference(f.home).lang, 'pt-BR')

  const task = f.calls.find(([file, args]) => file === 'schtasks' && args[0] === '/Create')[1].at(-1)
  assert.match(task, /"--lang" "pt-BR"$/)

  const options = { ...f.options }
  delete options.lang
  let invocation
  runDashboardForeground({ ...options, spawnSync(file, args) { invocation = args; return { status: 0 } } })
  assert.deepEqual(invocation, [service, f.script, '--global', '--port', '4949', '--lang', 'pt-BR'])
})

test('no Windows, o atalho de login é aberto pelo Explorer para o painel não morrer junto com quem o religou', async t => {
  // Um processo iniciado direto fica no grupo de processos de quem o chamou; quando esse aplicativo fecha ou se
  // atualiza, o Windows encerra o grupo inteiro e o painel cai sem erro. O Explorer abre o atalho como no login.
  let running = false, currentPid = null
  const appData = join(tmpdir(), `Prumo Shell ${process.pid}-${Date.now()}`)
  const startup = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Prumo Dashboard.vbs')
  const f = fixture(t, 'win32', {
    env: { APPDATA: appData },
    openStartupWithShell: true,
    signedInStartup: startup,
    exec(file, args) {
      if (file === 'schtasks' && args[0] === '/Create') return { status: 5, stderr: 'denied' }
      return { status: file === 'schtasks' && args[0] === '/Query' ? 1 : 0, stdout: '' }
    },
    spawn(file, args, settings) { f.calls.push([file, args, settings]); running = true; currentPid = 6100; return { pid: 999 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: () => currentPid ? [currentPid] : [],
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949'],
    kill() { running = false; currentPid = null },
  })
  t.after(() => rmSync(appData, { recursive: true, force: true }))

  const enabled = await enableDashboard(f.options)
  assert.equal(enabled.ok, true)
  assert.deepEqual(f.calls.filter(([file]) => file !== 'schtasks').map(([file, args]) => [file, args]), [['explorer.exe', [startup]]])
  assert.equal(f.calls.some(([file]) => file === f.node), false, 'o painel não é iniciado direto por quem o religou')
  assert.equal(preference(f.home).pid, 6100, 'o PID registrado é o do painel, descoberto depois, e não o do Explorer')

  const restarted = await restartDashboard(f.options)
  assert.equal(restarted.ok, true)
  assert.deepEqual(f.calls.filter(([file]) => file === 'explorer.exe').length, 2)


  // Um atalho fora da pasta Inicializar do perfil logado (como o de uma instalação isolada) nunca vai para o Explorer,
  // para o Windows não rodar um atalho que ele não rodaria no login.
  const other = fixture(t, 'win32', { env: { APPDATA: appData }, openStartupWithShell: true, signedInStartup: join(appData, 'outro.vbs'),
    exec: f.options.exec, spawn(file, args, settings) { other.calls.push([file, args, settings]); running = true; currentPid = 6100; return { pid: 6100 } },
    fetch: f.options.fetch, listProcessIds: f.options.listProcessIds, readProcessCommand: () => [other.node, other.script, '--global', '--port', '4949'], kill: f.options.kill })
  running = false; currentPid = null
  assert.equal((await enableDashboard(other.options)).ok, true)
  assert.equal(other.calls.some(([file]) => file === 'explorer.exe'), false)
  assert.equal(other.calls.some(([file]) => file === other.node), true)

  // Com a pasta de dados redirecionada pela empresa, vale a pasta Inicializar que o próprio Windows informa.
  const redirected = fixture(t, 'win32', { env: { APPDATA: appData }, openStartupWithShell: true, signedInStartup: join(appData, 'outro.vbs'),
    exec: (file, args) => file === 'reg' ? { status: 0, stdout: `\r\nHKEY_CURRENT_USER\\Shell Folders\r\n    Startup    REG_SZ    ${dirname(startup)}\r\n\r\n` } : f.options.exec(file, args),
    spawn(file, args, settings) { redirected.calls.push([file, args, settings]); running = true; currentPid = 6100; return { pid: 6100 } },
    fetch: f.options.fetch, listProcessIds: f.options.listProcessIds, readProcessCommand: () => [redirected.node, redirected.script, '--global', '--port', '4949'], kill: f.options.kill })
  running = false; currentPid = null
  assert.equal((await enableDashboard(redirected.options)).ok, true)
  assert.deepEqual(redirected.calls.filter(([file]) => file === 'explorer.exe').map(([, args]) => args), [[startup]])
  assert.equal(redirected.calls.some(([file]) => file === redirected.node), false)
})

test('Windows falls back to one hidden per-user Startup entry when task creation is unavailable', async t => {
  let running = false
  let nextPid = 4300
  let currentPid = null
  const killed = []
  const appData = join(tmpdir(), `Prumo Roaming ${process.pid}-${Date.now()}`)
  const f = fixture(t, 'win32', {
    env: { APPDATA: appData },
    exec(file, args) {
      f.calls.push([file, args])
      if (file === 'schtasks' && args[0] === '/Query') return { status: 1, stdout: '' }
      if (file === 'schtasks' && args[0] === '/Create') return { status: 5, stderr: 'localized denial' }
      return { status: 0, stdout: '' }
    },
    spawn(node, args, settings) { f.calls.push([node, args, settings]); running = true; currentPid = ++nextPid; return { pid: currentPid } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: () => currentPid ? [currentPid] : [],
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949'],
    kill(pid) { killed.push(pid); running = false },
  })
  t.after(() => rmSync(appData, { recursive: true, force: true }))

  const enabled = await enableDashboard(f.options)
  const startup = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Prumo Dashboard.vbs')
  assert.equal(enabled.ok, true)
  assert.equal(enabled.mechanism, 'windows-startup')
  assert.equal(preference(f.home).mechanism, 'windows-startup')
  assert.equal(f.calls.filter(([file, args]) => file === 'schtasks' && args[0] === '/Create').length, 1)
  assert.equal(existsSync(join(f.home, '.local', 'share', 'prumo')), true)
  assert.deepEqual(f.calls.find(([file]) => file === f.node), [f.node, [service, f.script, '--global', '--port', '4949'], {
    cwd: join(f.home, '.local/share/prumo'), env: f.options.env, detached: true, stdio: 'ignore', windowsHide: true,
  }])
  assert.equal(f.calls.some(([file]) => file === 'wscript.exe'), false)
  assert.match(readFileSync(startup, 'utf8'), /^CreateObject\("WScript\.Shell"\)\.Run """.*node\.exe"" "".*dashboard-service\.mjs"" "".*serve\.mjs"" ""--global"" ""--port"" ""4949""", 0, False\r?\n$/)

  assert.equal((await dashboardStatus(f.options)).registered, true)
  assert.equal((await enableDashboard(f.options)).ok, true)
  assert.equal(f.calls.filter(([file]) => file === f.node).length, 1, 're-enable honors the persisted fallback and reuses its process')
  assert.equal(f.calls.filter(([file, args]) => file === 'schtasks' && args[0] === '/Create').length, 1)

  const restarted = await restartDashboard(f.options)
  assert.equal(restarted.ok, true)
  assert.equal(f.calls.filter(([file]) => file === f.node).length, 2)
  assert.deepEqual(killed, [4301])

  const disabled = await disableDashboard(f.options)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.registered, false)
  assert.deepEqual(killed, [4301, 4302])
  assert.equal(existsSync(startup), false)
  assert.equal(preference(f.home).enabled, false)
})

test('Windows Startup discovers a later login process and refuses similar foreign commands', async t => {
  let running = false
  let loginPid = 8800
  let exact = true
  const killed = []
  const appData = join(tmpdir(), `Prumo Login ${process.pid}-${Date.now()}`)
  const f = fixture(t, 'win32', {
    env: { APPDATA: appData },
    exec(file, args) {
      f.calls.push([file, args])
      return { status: file === 'schtasks' && args[0] === '/Create' ? 1 : 0, stdout: '' }
    },
    spawn: () => { running = true; return { pid: 7700 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: script => { assert.equal(script, f.script); return [loginPid] },
    readProcessCommand(pid) {
      if (pid === 7700) throw new Error('previous session ended')
      return exact
        ? { executable: f.node.toUpperCase(), commandLine: `"${f.node}"  "${f.script.replaceAll('\\', '/')}"\t"--global" "--port" "4949"` }
        : { executable: f.node, commandLine: `"${f.node}" "${f.script}" "--global" "--port" "4949" "--sync-plan"` }
    },
    kill(pid) { killed.push(pid); running = false },
  })
  t.after(() => rmSync(appData, { recursive: true, force: true }))

  await enableDashboard(f.options)
  running = true
  assert.equal((await enableDashboard(f.options)).ok, true)
  assert.equal(preference(f.home).pid, loginPid)
  exact = false
  const disabled = await disableDashboard(f.options)
  assert.equal(disabled.ok, false)
  assert.deepEqual(killed, [])
  assert.equal(disabled.registered, false, 'the managed entry is removed even when process ownership is not proven')
})

test('Windows restart recovers a stale saved script and waits for the old process to stop', async t => {
  let running = false
  let pendingStop = false
  let nextPid = 7700
  let desiredSearches = 0
  const killed = [], searches = []
  const f = fixture(t, 'win32', {
    env: { APPDATA: join(tmpdir(), `Prumo stale ${process.pid}-${Date.now()}`) },
    exec: (file, args) => {
      return { status: file === 'schtasks' && args[0] === '/Create' ? 1 : 0, stdout: '' }
    },
    spawn: () => { running = true; return { pid: 8800 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: script => {
      searches.push(script)
      return script === f.script && ++desiredSearches > 1 ? [8800] : []
    },
    readProcessCommand: pid => ({ executable: f.node, commandLine: `"${f.node}" "${f.script}" "--global" "--port" "4949"` }),
    kill(pid) { killed.push(pid); pendingStop = true },
    delay: async () => { if (pendingStop) { running = false; pendingStop = false } },
  })
  t.after(() => rmSync(f.options.env.APPDATA, { recursive: true, force: true }))
  await enableDashboard(f.options)
  writeFileSync(join(f.home, '.local/share/prumo/dashboard.json'), JSON.stringify({
    enabled: true, mechanism: 'windows-startup', pid: null, node: f.node, script: join(f.home, 'old', 'serve.mjs'),
  }))
  running = true
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(searches.includes(f.script))
  assert.ok(killed.includes(8800))
  assert.equal(preference(f.home).script, f.script)
  assert.equal(preference(f.home).pid, 8800)
})

test('Windows Startup reports incomplete setup when its per-user registration cannot be written', async t => {
  const blocked = join(tmpdir(), `Prumo blocked APPDATA ${process.pid}-${Date.now()}`)
  writeFileSync(blocked, 'not a directory')
  t.after(() => rmSync(blocked, { force: true }))
  const f = fixture(t, 'win32', {
    env: { APPDATA: blocked },
    exec(file, args) {
      f.calls.push([file, args])
      return file === 'schtasks' && args[0] === '/Create'
        ? { status: 5, stdout: '', stderr: 'Access denied by policy' }
        : { status: 0, stdout: '' }
    },
  })

  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.mechanism, 'windows-startup')
  assert.equal(result.registered, false)
  assert.equal(result.process, 'stopped')
  assert.equal(preference(f.home).enabled, true)
  assert.match(result.error, /schtasks \/Create failed with status 5: Access denied by policy/)
  assert.match(result.error, /Startup registration failed:.*(?:directory|ENOTDIR)/i)
})

test('restart replaces an enabled registration without losing its preference', async t => {
  const f = fixture(t, 'win32')
  await enableDashboard(f.options)
  const restarted = await restartDashboard(f.options)
  assert.equal(restarted.ok, true)
  assert.equal(preference(f.home).enabled, true)
  assert.ok(f.calls.some(([file, args]) => file === 'schtasks' && args[0] === '/End'))
  assert.equal(f.calls.filter(([file, args]) => file === 'schtasks' && args[0] === '/Create').length, 2)
  await disableDashboard(f.options)
  const count = f.calls.length
  const skipped = await restartDashboard(f.options)
  assert.equal(skipped.skipped, true)
  assert.equal(f.calls.slice(count).some(([, args]) => ['/Create', '/Run'].includes(args[0])), false)
})

test('enable restarts a stale service that starts after the initial health probe', async t => {
  let running = false
  let liveVersion = '1.2.0'
  const f = fixture(t, 'linux', {
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: liveVersion }) }
    },
    exec(file, args) {
      f.calls.push([file, args])
      const command = args.join(' ')
      if (file === 'systemctl' && command === '--user enable --now prumo-dashboard.service') running = true
      if (file === 'systemctl' && command === '--user restart prumo-dashboard.service') {
        running = true
        liveVersion = '1.3.0'
      }
      return { status: 0, stdout: '' }
    },
  })

  const result = await enableDashboard(f.options)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.version, '1.3.0')
  assert.ok(f.calls.some(([file, args]) => file === 'systemctl' && args.join(' ') === '--user restart prumo-dashboard.service'))
})

test('enable repairs a same-version dashboard whose content identifier is stale', async t => {
  let liveContent = 'old-content'
  const f = fixture(t, 'linux', {
    contentId: 'new-content',
    fetch: async () => ({ ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }),
    fetchAbout: async () => ({ ok: true, json: async () => ({ product: 'prumo', version: '1.3.0', origin: 'global', contentId: liveContent, path: f.script }) }),
    exec(file, args) {
      f.calls.push([file, args])
      if (file === 'systemctl' && args.join(' ') === '--user restart prumo-dashboard.service') {
        liveContent = 'new-content'
      }
      return { status: 0, stdout: '' }
    },
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.version, '1.3.0')
  assert.equal(result.contentId, 'new-content')
  assert.equal(result.contentCurrent, true)
  assert.ok(f.calls.some(([file, args]) => file === 'systemctl' && args.join(' ') === '--user restart prumo-dashboard.service'))
})

test('Windows restart waits for the scheduled process to release the port', async t => {
  let task = false
  let running = true
  let stopping = false
  let ranAfterStop = false
  const f = fixture(t, 'win32', {
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    exec(file, args) {
      f.calls.push([file, args])
      if (file !== 'schtasks') return { status: 0, stdout: '' }
      if (args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (args[0] === '/Create') task = true
      if (args[0] === '/End') stopping = true
      if (args[0] === '/Run') {
        ranAfterStop = !running
        running = true
      }
      return { status: 0, stdout: '' }
    },
    delay: async () => {
      if (stopping) {
        running = false
        stopping = false
      }
    },
  })

  await enableDashboard(f.options)
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(ranAfterStop, true)
})

test('Windows restart replaces a missing scheduler entry without duplicating the live process', async t => {
  let task = false
  let running = true
  let liveVersion = '1.2.0'
  const killed = []
  const f = fixture(t, 'win32', {
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: liveVersion, pid: 5432 }) }
    },
    exec(file, args) {
      f.calls.push([file, args])
      if (file !== 'schtasks') return { status: 0, stdout: '' }
      if (args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (args[0] === '/Create') task = true
      if (args[0] === '/Run') { running = true; liveVersion = '1.3.0' }
      return { status: 0, stdout: '' }
    },
    readProcessCommand: () => ({ executable: f.node, commandLine: `"${f.node}" "${f.script}" "--global" "--port" "4949"` }),
    kill(pid) { killed.push(pid); running = false },
  })

  await enableDashboard(f.options)
  task = false
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(killed, [5432])
})

test('adopting an older running dashboard restarts it before claiming activation succeeded', async t => {
  let running = true
  let liveVersion = '1.2.0'
  let registered = false
  const f = fixture(t, 'win32', {
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: liveVersion }) }
    },
    exec(file, args) {
      f.calls.push([file, args])
      if (args[0] === '/Query') return { status: registered ? 0 : 1 }
      if (args[0] === '/Create') registered = true
      if (args[0] === '/End') running = false
      if (args[0] === '/Run') { running = true; liveVersion = '1.3.0' }
      return { status: 0 }
    },
  })
  const enabled = await enableDashboard(f.options)
  assert.equal(enabled.ok, true)
  assert.equal(enabled.version, '1.3.0')
  assert.equal(f.calls.filter(([, args]) => args[0] === '/Run').length, 1)
})

test('Windows restart switches to Startup when replacing its scheduler task becomes unavailable', async t => {
  let task = false
  let running = false
  let denyCreate = false
  const appData = join(tmpdir(), `Prumo Restart ${process.pid}-${Date.now()}`)
  const f = fixture(t, 'win32', {
    env: { APPDATA: appData },
    exec(file, args) {
      f.calls.push([file, args])
      if (file !== 'schtasks') return { status: 0, stdout: '' }
      if (args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (args[0] === '/Create') {
        if (denyCreate) return { status: 5, stderr: 'denied' }
        task = true
      }
      if (args[0] === '/Run') running = true
      if (args[0] === '/End') running = false
      if (args[0] === '/Delete') task = false
      return { status: 0, stdout: '' }
    },
    spawn(node, args) { f.calls.push([node, args]); running = true; return { pid: 5500 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949'],
    listProcessIds: () => running ? [5500] : [],
  })
  t.after(() => rmSync(appData, { recursive: true, force: true }))

  assert.equal((await enableDashboard(f.options)).mechanism, 'schtasks')
  denyCreate = true
  const restarted = await restartDashboard(f.options)
  assert.equal(restarted.ok, true)
  assert.equal(restarted.mechanism, 'windows-startup')
  assert.equal(preference(f.home).mechanism, 'windows-startup')
  assert.equal(task, false)
  assert.equal(f.calls.filter(([file]) => file === f.node).length, 1)
})

test('Windows restart reports scheduler denial plus unproven Startup ownership', async t => {
  let task = false
  let running = false
  let denyCreate = false
  const f = fixture(t, 'win32', {
    exec(file, args) {
      f.calls.push([file, args])
      if (file !== 'schtasks') return { status: 0, stdout: '' }
      if (args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (args[0] === '/Create') {
        if (denyCreate) return { status: 5, stderr: 'Access denied' }
        task = true
      }
      if (args[0] === '/Run') running = true
      return { status: 0, stdout: '' }
    },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: () => [6400],
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949', '--foreign'],
  })

  await enableDashboard(f.options)
  task = false
  denyCreate = true
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, false)
  assert.match(result.error, /schtasks \/Create failed with status 5: Access denied/)
  assert.match(result.error, /Startup ownership verification failed: managed process not found/)
})

test('Windows restart reports scheduler denial plus a failed managed Startup stop', async t => {
  let task = false
  let running = false
  let denyCreate = false
  const f = fixture(t, 'win32', {
    exec(file, args) {
      f.calls.push([file, args])
      if (file !== 'schtasks') return { status: 0, stdout: '' }
      if (args[0] === '/Query') return { status: task ? 0 : 1, stdout: '' }
      if (args[0] === '/Create') {
        if (denyCreate) return { status: 5, stderr: 'Access denied' }
        task = true
      }
      if (args[0] === '/Run') running = true
      return { status: 0, stdout: '' }
    },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    listProcessIds: () => [6500],
    readProcessCommand: () => [f.node, f.script, '--global', '--port', '4949'],
    kill: () => { throw new Error('operation refused') },
  })

  await enableDashboard(f.options)
  task = false
  denyCreate = true
  const result = await restartDashboard(f.options)
  assert.equal(result.ok, false)
  assert.match(result.error, /schtasks \/Create failed with status 5: Access denied/)
  assert.match(result.error, /Startup process stop failed: operation refused/)
})

test('macOS writes a per-user LaunchAgent and manages only its fixed label', async t => {
  const f = fixture(t, 'darwin')
  await enableDashboard(f.options)
  const plist = join(f.home, 'Library', 'LaunchAgents', 'dev.prumo.dashboard.plist')
  const content = readFileSync(plist, 'utf8')
  assert.match(content, /<key>RunAtLoad<\/key><true\/>/)
  assert.match(content, /<key>SuccessfulExit<\/key><false\/>/)
  assert.ok(content.includes(f.node) && content.includes(f.script))
  assert.ok(f.calls.some(([file, args]) => file === 'launchctl' && args[0] === 'bootstrap' && args[1] === 'gui/1234'))
  assert.ok(f.calls.some(([file, args]) => file === 'launchctl' && args[0] === 'kickstart'))
  await disableDashboard(f.options)
  assert.equal(existsSync(plist), false)
  assert.ok(f.calls.some(([file, args]) => file === 'launchctl' && args[0] === 'bootout'))
})

test('Linux uses a systemd user unit when the user manager is available', async t => {
  const f = fixture(t, 'linux')
  await enableDashboard(f.options)
  const unit = join(f.home, '.config', 'systemd', 'user', 'prumo-dashboard.service')
  const content = readFileSync(unit, 'utf8')
  assert.match(content, /Restart=on-failure/)
  assert.ok(content.includes(`"${f.node.replaceAll('\\', '\\\\')}" "${service.replaceAll('\\', '\\\\')}" "${f.script.replaceAll('\\', '\\\\')}" "--global" "--port" "4949"`))
  assert.ok(f.calls.some(([file, args]) => file === 'systemctl' && args.join(' ') === '--user enable --now prumo-dashboard.service'))
  await disableDashboard(f.options)
  assert.equal(existsSync(unit), false)
  assert.ok(f.calls.some(([file, args]) => file === 'systemctl' && args.join(' ') === '--user disable --now prumo-dashboard.service'))
})

test('Linux falls back to XDG, starts detached, and only stops a proven PID', async t => {
  const spawned = []
  const killed = []
  let running = false
  let options
  const f = fixture(t, 'linux', {
    exec(file, args) { f.calls.push([file, args]); return { status: file === 'systemctl' ? 1 : 0, stdout: '' } },
    spawn(file, args, settings) { spawned.push([file, args, settings]); running = true; return { pid: 4321 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    readProcessCommand: () => [f?.node, f?.script, '--global', '--port', '4949'],
    kill(pid) { killed.push(pid); running = false },
  })
  options = f.options
  await enableDashboard(options)
  const desktop = join(f.home, '.config', 'autostart', 'prumo-dashboard.desktop')
  assert.ok(readFileSync(desktop, 'utf8').includes(`Exec="${f.node.replaceAll('\\', '\\\\')}" "${service.replaceAll('\\', '\\\\')}" "${f.script.replaceAll('\\', '\\\\')}" "--global" "--port" "4949"`))
  assert.deepEqual(spawned, [[f.node, [service, f.script, '--global', '--port', '4949'], {
    cwd: join(f.home, '.local', 'share', 'prumo'), env: f.options.env, detached: true, stdio: 'ignore', windowsHide: true,
  }]])
  assert.equal(preference(f.home).pid, 4321)
  const reenabled = await enableDashboard(options)
  assert.equal(reenabled.ok, true)
  assert.equal(preference(f.home).pid, 4321)
  assert.equal(spawned.length, 1, 're-enable reuses the proven process')
  const disabled = await disableDashboard(options)
  assert.equal(disabled.ok, true)
  assert.deepEqual(killed, [4321])
  assert.equal(existsSync(desktop), false)
})

test('unverified occupied port blocks enable without commands or process changes', async t => {
  const f = fixture(t, 'win32', { portAvailable: async () => false })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.process, 'unresponsive')
  assert.equal(result.conflict, false)
  assert.equal(f.calls.some(([, args]) => args[0] === '/Create'), false)
  assert.equal(existsSync(join(f.home, '.local', 'share', 'prumo', 'dashboard.json')), false)
})

test('health identity reuses Prumo, rejects another product, and foreground stays read-only', async t => {
  const managed = fixture(t, 'linux', {
    fetch: async () => ({ ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }),
  })
  assert.equal((await dashboardHealth(managed.options)).state, 'running')
  const foreign = fixture(t, 'linux', {
    fetch: async () => ({ ok: true, json: async () => ({ product: 'other' }) }),
  })
  assert.equal((await dashboardHealth(foreign.options)).state, 'conflict')
  let invocation
  const code = runDashboardForeground({ ...managed.options, spawnSync(file, args, settings) { invocation = [file, args, settings]; return { status: 7 } } })
  assert.equal(code, 7)
  assert.deepEqual(invocation[1], [service, managed.script, '--global', '--port', '4949'])
  assert.equal(invocation[1].includes('--sync-plan'), false)
  // O início automático usa o mesmo lançador; só o comando em primeiro plano pede o servidor preso ao terminal.
  assert.equal(invocation[2].env.PRUMO_DASHBOARD_FOREGROUND, '1')
})

test('XDG disable refuses to signal an unverified process', async t => {
  let killed = false
  let running = false
  const f = fixture(t, 'linux', {
    exec: () => ({ status: 1, stdout: '' }),
    spawn: () => { running = true; return { pid: 9000 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    readProcessCommand: () => ['/usr/bin/node', '/foreign/server.mjs'],
    kill: () => { killed = true },
  })
  await enableDashboard(f.options)
  const result = await disableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(killed, false)
  assert.equal(preference(f.home).enabled, false)
})

test('enable waits for bounded health readiness', async t => {
  let probes = 0
  let delays = 0
  const f = fixture(t, 'win32', {
    fetch: async () => {
      probes += 1
      if (probes < 3) throw new Error('starting')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    delay: async () => { delays += 1 },
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, true)
  assert.equal(delays, 1)
  assert.ok(probes >= 3)
})

test('enable reports stopped after bounded probes and preserves registration', async t => {
  let probes = 0
  const f = fixture(t, 'win32', {
    fetch: async () => { probes += 1; throw new Error('stopped') },
    readinessAttempts: 2,
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.process, 'stopped')
  assert.equal(result.registered, true)
  assert.equal(preference(f.home).enabled, true)
  assert.ok(probes >= 3)
})

test('stopped XDG startup keeps its spawned PID for a later ownership check', async t => {
  const f = fixture(t, 'linux', {
    exec: () => ({ status: 1, stdout: '' }),
    spawn: () => ({ pid: 2468 }),
    fetch: async () => { throw new Error('stopped') },
    readinessAttempts: 1,
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.process, 'stopped')
  assert.equal(result.registered, true)
  assert.equal(preference(f.home).pid, 2468)
})

test('enable reports a post-start port conflict and preserves registration', async t => {
  let probes = 0
  const f = fixture(t, 'win32', {
    fetch: async () => {
      probes += 1
      if (probes === 1) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'another-product' }) }
    },
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.equal(result.conflict, true)
  assert.equal(result.registered, true)
  assert.equal(preference(f.home).enabled, true)
})

test('XDG recovers and persists a login-started process with the exact command', async t => {
  const f = fixture(t, 'linux', {
    exec: () => ({ status: 1, stdout: '' }),
    fetch: async () => ({ ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }),
    listProcessIds: () => [111, 7654],
    readProcessCommand(pid) {
      return pid === 7654 ? [f.node, f.script, '--global', '--port', '4949'] : ['/usr/bin/node', '/tmp/other.mjs']
    },
  })
  const result = await enableDashboard(f.options)
  assert.equal(result.ok, true)
  assert.equal(preference(f.home).pid, 7654)
})

test('XDG refuses a PID whose command has the managed argv plus extra arguments', async t => {
  let exact = true
  let running = false
  const killed = []
  const f = fixture(t, 'linux', {
    exec: () => ({ status: 1, stdout: '' }),
    spawn: () => { running = true; return { pid: 9876 } },
    fetch: async () => {
      if (!running) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    readProcessCommand: () => [
      f.node, f.script, '--global', '--port', '4949',
      ...(exact ? [] : ['--sync-plan']),
    ],
    kill(pid) { killed.push(pid); running = false },
  })

  assert.equal((await enableDashboard(f.options)).ok, true)
  exact = false
  const result = await disableDashboard(f.options)
  assert.equal(result.ok, false)
  assert.deepEqual(killed, [])
})

test('Linux keeps the persisted systemd or XDG mechanism when detection changes', async t => {
  let systemdAvailable = true
  let systemdRunning = false
  const systemd = fixture(t, 'linux', {
    exec(file, args) {
      systemd.calls.push([file, args])
      if (file === 'systemctl' && args[1] === 'show-environment') return { status: systemdAvailable ? 0 : 1, stdout: '' }
      if (file === 'systemctl' && args.join(' ') === '--user enable --now prumo-dashboard.service') systemdRunning = true
      if (file === 'systemctl' && args.join(' ') === '--user disable --now prumo-dashboard.service') systemdRunning = false
      return { status: 0, stdout: '' }
    },
    fetch: async () => {
      if (!systemdRunning) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
  })

  await enableDashboard(systemd.options)
  systemdAvailable = false
  assert.equal((await dashboardStatus(systemd.options)).mechanism, 'systemd')
  await disableDashboard(systemd.options)
  assert.equal(systemd.calls.filter(([file, args]) => file === 'systemctl' && args[1] === 'show-environment').length, 1)
  assert.equal(existsSync(join(systemd.home, '.config', 'autostart', 'prumo-dashboard.desktop')), false)

  let xdgSystemdAvailable = false
  let xdgRunning = false
  const killed = []
  const xdg = fixture(t, 'linux', {
    exec(file, args) {
      xdg.calls.push([file, args])
      if (file === 'systemctl' && args[1] === 'show-environment') return { status: xdgSystemdAvailable ? 0 : 1, stdout: '' }
      return { status: 0, stdout: '' }
    },
    spawn: () => { xdgRunning = true; return { pid: 6789 } },
    fetch: async () => {
      if (!xdgRunning) throw new Error('stopped')
      return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, version: '1.3.0' }) }
    },
    readProcessCommand: () => [xdg.node, xdg.script, '--global', '--port', '4949'],
    kill(pid) { killed.push(pid); xdgRunning = false },
  })

  await enableDashboard(xdg.options)
  xdgSystemdAvailable = true
  assert.equal((await dashboardStatus(xdg.options)).mechanism, 'xdg')
  await disableDashboard(xdg.options)
  assert.deepEqual(killed, [6789])
  assert.equal(xdg.calls.filter(([file, args]) => file === 'systemctl' && args[1] === 'show-environment').length, 1)
  assert.equal(existsSync(join(xdg.home, '.config', 'systemd', 'user', 'prumo-dashboard.service')), false)
})

for (const outcome of ['stopped', 'unknown', 'still-running', 'kill-failed']) test('desativação sem tarefa de logon verifica o processo: ' + outcome, async t => {
  let running = true
  const f = fixture(t, 'win32', {
    fetch: async () => { if (!running) throw Error('stopped'); return { ok: true, json: async () => ({ product: 'prumo', mode: 'global', readOnly: true, pid: 777 }) } },
    readProcessCommand: () => outcome === 'unknown' ? [] : [f.node, f.script, '--global', '--port', '4949'],
    kill: pid => { assert.equal(pid, 777); if (outcome === 'kill-failed') throw Error('denied'); running = outcome === 'still-running' },
  })
  const result = await disableDashboard(f.options)
  assert.equal(result.ok, outcome === 'stopped')
  assert.equal(result.process, running ? 'running' : 'stopped')
})
