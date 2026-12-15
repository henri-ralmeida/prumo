import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { disableDashboardBoot, extractDashboardScript, injectDashboardLanguage, runDashboardScript } from './fixtures/dashboard-vm.mjs'

function dashboard() {
  const source = extractDashboardScript(readFileSync(new URL('../scripts/dashboard.html', import.meta.url), 'utf8'))
  const nodes = new Map()
  const element = () => ({ innerHTML: '', textContent: '', dataset: {}, style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    addEventListener() {}, setAttribute() {}, getAttribute() { return null }, removeAttribute() {},
    querySelectorAll() { return [] }, querySelector() { return element() },
    getBoundingClientRect() { return { width: 1000, height: 700, left: 0, top: 0 } } })
  const sandbox = { document: { documentElement: element(), querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector)
  }, querySelectorAll() { return [] }, addEventListener() {} },
  location: { search: '', origin: 'http://localhost', href: 'http://localhost/' },
  history: { state: null, replaceState() {} }, localStorage: { getItem() { return null }, setItem() {} },
  sessionStorage: { getItem() { return null }, setItem() {} }, URL, URLSearchParams, innerWidth: 1330, innerHeight: 800,
  performance: { now() { return 0 } }, CSS: { escape: text => text }, addEventListener() {}, requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {} }
  sandbox.window = sandbox
  return { nodes, ui: runDashboardScript(disableDashboardBoot(injectDashboardLanguage(source, 'en')), sandbox, { sourceScript: source }) }
}

function state(withBaselines) {
  const baselines = withBaselines ? { deliveryBaseline: { files: { 'src/a.mjs': 'f'.repeat(64) } }, scopeBaseline: { method: 'git', cwd: '/repo', files: {} } } : {}
  return { run: 'entrega', plan: { name: 'Entrega', phases: [] }, tasks: {
    T1: { id: 'T1', title: 'Entrega revisada', state: 'done', phase: null, deps: [], tags: [], touches: [], validations: [], notes: [],
      summary: 'Arquivo entregue e revisado', attempts: [
        { n: 1, agent: 'executor-1', reviewer: 'reviewer-1', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:10:00Z',
          reviewStartedAt: '2026-01-01T00:10:00Z', reviewEndedAt: '2026-01-01T00:15:00Z', result: 'done', ...baselines },
      ] } },
    derived: { T1: { effective: 'done', blockedBy: [] } } }
}

// O servidor deixa de enviar as linhas de base das tentativas; o painel precisa exibir a entrega exatamente igual sem elas.
test('painel exibe a entrega da tarefa igual com e sem as linhas de base das tentativas', () => {
  const screens = [true, false].map(withBaselines => {
    const { ui, nodes } = dashboard()
    ui.run('STATE = input; render(STATE, []); fillPop("T1")', { input: state(withBaselines) })
    return [...nodes.entries()].map(([selector, node]) => `${selector}\n${node.innerHTML}\n${node.textContent}`).join('\n')
  })
  assert.equal(screens[1], screens[0])
  assert.match(screens[1], /Entrega revisada/)
  assert.match(screens[1], /executor-1/)
})
