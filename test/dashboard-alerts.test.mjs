import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { disableDashboardBoot, extractDashboardScript, injectDashboardLanguage, runDashboardScript } from './fixtures/dashboard-vm.mjs'

const source = extractDashboardScript(readFileSync(new URL('../scripts/dashboard.html', import.meta.url), 'utf8'))

function dashboard({ permission = 'default', answer = 'granted', supported = true } = {}) {
  const nodes = new Map(), stored = new Map(), alerts = [], timers = []
  const element = () => ({ innerHTML: '', textContent: '', dataset: {}, style: { setProperty() {} }, attributes: {}, hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } }, addEventListener() {},
    setAttribute(name, value) { this.attributes[name] = value }, getAttribute(name) { return this.attributes[name] ?? null }, removeAttribute() {},
    querySelectorAll() { return [] }, querySelector() { return element() },
    getBoundingClientRect() { return { width: 1000, height: 700, left: 0, top: 0 } } })
  const node = selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector) }
  class Notification {
    static permission = permission
    static async requestPermission() { return Notification.permission = answer }
    constructor(title, options) { Object.assign(this, { title, ...options }); alerts.push(this) }
    close() { this.closed = true }
  }
  const sandbox = {
    document: { hidden: false, focused: false, hasFocus() { return this.focused }, documentElement: element(), querySelector: node,
      querySelectorAll() { return [] }, addEventListener() {} },
    location: { search: '', origin: 'http://localhost', href: 'http://localhost/' }, history: { state: null, replaceState() {} },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    sessionStorage: { getItem() { return null }, setItem() {} }, URL, URLSearchParams, AbortSignal, innerWidth: 1330, innerHeight: 800, navigator: {},
    performance: { now() { return 0 } }, CSS: { escape: text => text }, focus() {}, addEventListener() {}, requestAnimationFrame() {},
    setTimeout(_callback, delay) { timers.push(delay); return timers.length }, clearTimeout() {},
    ...(supported ? { Notification } : {}),
  }
  sandbox.window = sandbox
  const ui = runDashboardScript(disableDashboardBoot(injectDashboardLanguage(source, 'pt-BR')), sandbox, { sourceScript: source })
  /** Entrega ao painel o estado de uma consulta, como o servidor faria. */
  const receive = (tasks, key = 'raiz\0agenda') => ui.run('STATE = input; STATE_RUN_KEY = key; announceChanges(key)', { key, input: { run: 'agenda', plan: { name: 'Agenda', phases: [] },
    tasks: Object.fromEntries(Object.entries(tasks).map(([id, task]) => [id, { id, title: 'Tarefa ' + id, attempts: [], ...task }])),
    derived: Object.fromEntries(Object.entries(tasks).map(([id, task]) => [id, { effective: task.state }])) } })
  return { ui, node, alerts, timers, receive, stored, document: sandbox.document }
}
const failed = (reason, failedFrom = 'reviewing') => ({ state: 'failed', attempts: [{ result: 'failed', reason, failedFrom }] })

test('avisos começam desligados e só ligam com a permissão do navegador', async () => {
  const page = dashboard()
  page.receive({ T1: { state: 'running' } })
  page.receive({ T1: { state: 'blocked', blockQuestion: 'Qual o prazo?' } })
  assert.equal(page.alerts.length, 0, 'Sem a pessoa ligar, nenhum aviso aparece')
  await page.ui.run('toggleAlerts()')
  assert.equal(page.node('#alertsButton').getAttribute('aria-pressed'), 'true')
  assert.equal(page.node('#alertsButton').title, 'Avisos ligados neste navegador')
  await page.ui.run('toggleAlerts()')
  assert.equal(page.node('#alertsButton').getAttribute('aria-pressed'), 'false')
  assert.equal(page.stored.get('prumoAlerts'), 'off')

  const denied = dashboard({ answer: 'denied' })
  denied.node('#correctionsNotice').hidden = true
  await denied.ui.run('toggleAlerts()')
  assert.equal(denied.ui.run('alertsOn()'), false)
  assert.equal(denied.node('#correctionsNotice').hidden, false, 'A recusa do navegador é explicada na tela')
  assert.match(denied.node('#correctionsNoticeText').textContent, /está bloqueando os avisos/)

  const old = dashboard({ supported: false })
  old.ui.run('syncAlertsButton()')
  assert.equal(old.node('#alertsButton').hidden, true, 'Navegador sem avisos não mostra um botão que não funciona')
})

test('cada mudança que precisa da pessoa gera um aviso só', async () => {
  const page = dashboard({ permission: 'granted' })
  await page.ui.run('toggleAlerts()')
  page.receive({ T1: failed('Motivo antigo'), T2: { state: 'running' }, T3: { state: 'reviewing' }, T4: { state: 'running' } })
  assert.equal(page.alerts.length, 0, 'Abrir o plano não repete o que já tinha acontecido')
  const now = { T1: failed('Motivo antigo'), T2: { state: 'blocked', blockQuestion: 'Qual o prazo\npara avisar?' }, T3: failed('Gera outro horário'), T4: { state: 'blocked', blockReason: 'Sem acesso' } }
  page.receive(now)
  page.receive(now)
  assert.deepEqual(page.alerts.map(alert => [alert.title, alert.body]), [
    ['T2 espera sua resposta', 'Qual o prazo para avisar? · Agenda'],
    ['T3 foi reprovada na revisão', 'Gera outro horário · Agenda'],
    ['T4 está bloqueada', 'Sem acesso · Agenda']])
  page.alerts.length = 0
  // Falhou e já recomeçou entre duas consultas: o aviso não pode se perder.
  page.receive({ ...now, T3: { state: 'running', attempts: [...now.T3.attempts, { result: 'failed', reason: 'Parou', failedFrom: 'running' }, {}] } })
  assert.deepEqual(page.alerts.map(alert => alert.title), ['T3 falhou'])
  page.alerts.length = 0
  page.receive({ T1: { state: 'done' }, T2: { state: 'done' }, T3: { state: 'skipped' }, T4: { state: 'done' } }, 'raiz\0outra')
  assert.equal(page.alerts.length, 0, 'Trocar para um plano já concluído não avisa')
})

test('a conclusão do plano avisa e quem está olhando o painel não é interrompido', async () => {
  const page = dashboard({ permission: 'granted' })
  await page.ui.run('toggleAlerts()')
  page.receive({ T1: { state: 'done' }, T2: { state: 'running' } })
  page.receive({ T1: { state: 'done' }, T2: { state: 'done' } })
  assert.deepEqual(page.alerts.map(alert => [alert.title, alert.body]), [['Plano concluído', '2 tarefas encerradas · Agenda']])
  page.document.focused = true
  page.receive({ T1: { state: 'done' }, T2: { state: 'blocked', blockReason: 'Sem acesso' } })
  assert.equal(page.alerts.length, 1)
})

test('clicar no aviso abre a tarefa dele', async () => {
  const page = dashboard({ permission: 'granted' })
  await page.ui.run('toggleAlerts(); openPop = (id, pinned) => { OPENED = [id, pinned] }; focusTask = () => {}; var OPENED = null')
  page.receive({ T1: { state: 'running' } })
  page.receive({ T1: { state: 'blocked', blockQuestion: 'Qual o prazo?' } })
  page.alerts[0].onclick()
  assert.equal(page.alerts[0].closed, true)
  assert.equal(JSON.stringify(page.ui.run('OPENED')), '["T1",true]')
})

test('a aba oculta só continua consultando quando os avisos estão ligados', async () => {
  const page = dashboard({ permission: 'granted' })
  let requests = 0
  page.document.hidden = true
  page.ui.run('SELECTED_ROOT = "raiz"; SELECTED_RUN = "agenda"; fetch = input', { input: async url => { requests++; return { ok: true, status: 200, json: async () =>
    String(url).includes('/api/runs') ? { currentRoot: 'raiz', current: 'agenda', runs: [] } :
      String(url).includes('/api/events') ? { events: [], next: 0, total: 0, complete: true, revision: 'a' } :
        { run: 'agenda', createdAt: '2026-01-01T00:00:00Z', plan: { name: 'Agenda', phases: [] }, tasks: {}, derived: {} } } } })
  await page.ui.run('tick()')
  assert.equal(requests, 0)
  await page.ui.run('toggleAlerts()')
  page.timers.length = 0
  await page.ui.run('tick()')
  assert.ok(requests >= 2)
  assert.ok(page.timers.includes(15000), 'Escondida, a aba consulta em ritmo mais lento')
})
