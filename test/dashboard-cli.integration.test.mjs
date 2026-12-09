import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('CLI encaminha cada ação de dashboard e comunica sucesso, conflito e falha', async t => {
  const home = mkdtempSync(join(tmpdir(), 'prumo-dashboard-cli-')), copy = join(home, 'package')
  t.after(() => {
    assert.equal(dirname(home), resolve(tmpdir()))
    assert.ok(home.startsWith(join(resolve(tmpdir()), 'prumo-dashboard-cli-')))
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  for (const name of ['bin', 'lib', 'scripts', 'references', 'package.json', 'SKILL.md', 'README.md', 'README.pt-BR.md', 'CHANGELOG.md', 'LICENSE'])
    cpSync(join(source, name), join(copy, name), { recursive: true, filter: path => !path.endsWith('.test.mjs') && !path.endsWith('-smoke.mjs') })
  const log = join(home, 'actions.json')
  // O serviço é substituído apenas na cópia temporária; os testes reais cobrem a posse do processo.
  writeFileSync(join(copy, 'lib/autostart.mjs'), `
import { appendFileSync } from 'node:fs'
function result(action) {
  appendFileSync(process.env.PRUMO_TEST_ACTION_LOG, JSON.stringify(action) + '\\n')
  if (process.env.PRUMO_TEST_DASHBOARD_THROW) throw new Error('Falha de serviço simulada')
  return JSON.parse(process.env.PRUMO_TEST_DASHBOARD_RESULT)
}
export const DASHBOARD_URL = 'http://localhost:4949'
export const DASHBOARD_ALIAS_URL = 'http://prumo.localhost:4949'
export const dashboardNeedsRepair = () => false
export const dashboardStatus = async () => result('status')
export const enableDashboard = async () => result('enable')
export const disableDashboard = async () => result('disable')
export const stopDashboardForUpdate = async () => result('stop')
export const restartDashboard = async () => result('restart')
export const runDashboardForeground = () => result('foreground').code
export const readDashboardEvents = () => result('logs').events
`)
  const base = { ok: true, process: 'running', registered: true, enabled: true,
    version: '2.1.1', port: 4949, url: 'http://localhost:4949', contentId: 'isolado', code: 0, events: [] }
  const run = (args, result = base, throws = false, lang = 'en') => {
    rmSync(log, { force: true })
    const r = spawnSync(process.execPath, [join(copy, 'bin/prumo.mjs'), 'dashboard', ...args], {
      cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, PRUMO_HOME: home, PRUMO_LANG: lang,
        PRUMO_TEST_ACTION_LOG: log, PRUMO_TEST_DASHBOARD_RESULT: JSON.stringify(result), PRUMO_TEST_DASHBOARD_THROW: throws ? '1' : '' },
      encoding: 'utf8', timeout: 20000, windowsHide: true,
    })
    assert.ifError(r.error)
    const actions = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : []
    return { ...r, actions, output: r.stdout + r.stderr }
  }
  for (const action of ['enable', 'disable', 'status']) for (const kind of ['success', 'failure', 'conflict', 'throw']) {
    await t.test(`${action}: ${kind}`, () => {
      const result = { ...base, ...(kind === 'failure' ? { ok: false, error: 'Falha de serviço simulada' } : {}),
        ...(kind === 'conflict' ? { conflict: true } : {}) }
      const r = run([action], result, kind === 'throw')
      assert.equal(r.status, kind === 'success' ? 0 : kind === 'throw' ? 1 : 2, r.output)
      assert.deepEqual(r.actions, [action])
      if (['failure', 'throw'].includes(kind)) assert.match(r.stderr, /Falha de serviço simulada/)
      else assert.match(r.stdout, /Dashboard:/)
    })
  }
  for (const [lang, hint, legacyLine] of [
    ['en', /Also available at http:\/\/prumo\.localhost:4949 \(no hosts file needed in Chrome, Edge or Firefox\)/, /Previous dashboard still running on port 4950; run prumo update or prumo dashboard enable to move it to port 4949/],
    ['pt-BR', /Também disponível em http:\/\/prumo\.localhost:4949 \(sem arquivo hosts no Chrome, Edge ou Firefox\)/, /O dashboard anterior ainda está em execução na porta 4950; execute prumo update ou prumo dashboard enable para movê-lo para a porta 4949/],
  ]) await t.test(`dica do nome prumo.localhost e dashboard anterior na 4950 em ${lang}`, () => {
    for (const action of ['enable', 'status']) {
      const r = run([action], { ...base, legacy: action === 'status' }, false, lang)
      assert.equal(r.status, 0, r.output)
      assert.match(r.stdout, hint)
      assert.match(r.stdout, /http:\/\/localhost:4949/, 'a URL principal continua localhost')
      if (action === 'status') assert.match(r.stdout, legacyLine)
      else assert.doesNotMatch(r.stdout, legacyLine)
    }
    const disabled = run(['disable'], base, false, lang)
    assert.doesNotMatch(disabled.stdout, hint, 'disable não repete a dica')
  })
  for (const code of [0, 7]) await t.test(`execução em primeiro plano preserva saída ${code}`, () => {
    const r = run([], { ...base, code })
    assert.equal(r.status, code, r.output); assert.deepEqual(r.actions, ['foreground'])
  })
  for (const lang of ['en', 'pt-BR']) await t.test(`outro ambiente preservado é identificado sem recomendar encerramento em ${lang}`, () => {
    for (const origin of ['repository', undefined]) {
      const r = run(['enable'], { ...base, preservedDashboard: { port: 4950, origin, path: '/outro/ambiente' } }, false, lang)
      assert.equal(r.status, 0, r.output)
      assert.match(r.stdout, lang === 'en' ? /another environment and was preserved/ : /outro ambiente e foi preservado/)
      assert.match(r.stdout, /4950.*\/outro\/ambiente/)
      assert.doesNotMatch(r.stdout, /kill|Stop process|encerre|Stop the/)
    }
  })
  for (const [lang, line] of [['en', /was not stopped; version: 2\.11\.7; origin: global; path: \/outra\/instalacao/], ['pt-BR', /não foi encerrado; versão: 2\.11\.7; origem: global; caminho: \/outra\/instalacao/]])
    await t.test(`enable informa a instalação do processo que não foi encerrado em ${lang}`, () => {
      const r = run(['enable'], { ...base, ok: false, error: 'Falha de serviço simulada', occupant: { port: 4950, version: '2.11.7', origin: 'global', path: '/outra/instalacao' } }, false, lang)
      assert.equal(r.status, 2, r.output)
      assert.match(r.stdout, line)
    })
  for (const events of [[], [{ at: '2026-01-01T00:00:00Z', event: 'listening', pid: 4321 }]]) {
    await t.test(`logs mostra ${events.length} registro(s)`, () => {
      const r = run(['logs'], { ...base, events })
      assert.equal(r.status, 0, r.output); assert.deepEqual(r.actions, ['status', 'logs'])
      assert.match(r.stdout, events.length ? /listening.*pid=4321/ : /No dashboard events recorded/)
    })
  }
  for (const [lang, crashed, signalled] of [
    ['en', (time, code) => `Dashboard crashed at ${time} with code ${code}`, (time, signal) => `Dashboard crashed at ${time} with signal ${signal}`],
    ['pt-BR', (time, code) => `O dashboard caiu às ${time} com código ${code}`, (time, signal) => `O dashboard caiu às ${time} com sinal ${signal}`],
  ]) await t.test(`status mostra a queda quando o último ciclo do processo terminou em ${lang}`, () => {
    const at = '2026-10-16T12:34:56.000Z', when = new Date(at)
    const time = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
    const started = { at: '2026-10-16T12:00:00.000Z', event: 'process-started', pid: 11 }
    const exited = { at, event: 'process-exit', pid: 11, code: 3221226505 }
    const stopped = { ...base, process: 'stopped' }
    let r = run(['status'], { ...stopped, events: [started, exited, { at, event: 'restart-limit', message: 'Giving up' }] }, false, lang)
    assert.equal(r.status, 0, r.output)
    assert.match(r.stdout, new RegExp(crashed(time, 3221226505)))
    assert.deepEqual(r.actions, ['status', 'logs'])
    r = run(['status'], { ...stopped, events: [started, { ...exited, code: null, signal: 'SIGSEGV' }] }, false, lang)
    assert.match(r.stdout, new RegExp(signalled(time, 'SIGSEGV')))
    for (const [result, label] of [[{ ...stopped, events: [exited, started] }, 'reiniciado depois da queda'],
      [{ ...stopped, events: [started] }, 'sem saída registrada'], [{ ...stopped, events: [] }, 'sem eventos'],
      [{ ...base, events: [started, exited] }, 'em execução'], [{ ...stopped, enabled: false, disabled: true, events: [started, exited] }, 'desabilitado']]) {
      r = run(['status'], result, false, lang)
      assert.equal(r.status, 0, r.output)
      assert.doesNotMatch(r.stdout, /crashed|caiu/, label)
    }
  })
  for (const args of [['unknown'], ['enable', 'extra'], ['enable', '--dry-run']]) {
    await t.test(`entrada inválida ${args.join(' ')} não aciona serviço`, () => {
      const r = run(args); assert.equal(r.status, 1, r.output); assert.deepEqual(r.actions, [])
    })
  }
})
