import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { disableDashboardBoot, extractDashboardScript, injectDashboardLanguage, runDashboardScript } from './fixtures/dashboard-vm.mjs'

test('cards preservam o título completo e seleção de QA fica vinculada ao relatório atual', async () => {
  const source = extractDashboardScript(readFileSync(new URL('../scripts/dashboard.html', import.meta.url), 'utf8'))
  const nodes = new Map()
  const element = () => ({ innerHTML: '', textContent: '', dataset: {}, style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    addEventListener() {}, setAttribute() {}, getAttribute() { return null }, removeAttribute() {},
    showModal() { this.open = true }, select() { this.selected = true },
    querySelectorAll() { return [] }, querySelector() { return element() },
    getBoundingClientRect() { return { width: 1000, height: 700, left: 0, top: 0 } } })
  const sandbox = {
    document: { documentElement: element(), querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element())
      return nodes.get(selector)
    }, querySelectorAll() { return [] }, addEventListener() {} },
    location: { search: '', origin: 'http://localhost', href: 'http://localhost/' },
    history: { state: null, replaceState() {} },
    localStorage: { getItem() { return null }, setItem() {} },
    sessionStorage: { getItem() { return null }, setItem() {} },
    URL, URLSearchParams, innerWidth: 1330, innerHeight: 800,
    navigator: { clipboard: { async writeText(text) { sandbox.copied = text } } },
    performance: { now() { return 0 } }, CSS: { escape: text => text },
    addEventListener() {}, requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {},
  }
  sandbox.window = sandbox
  const ui = runDashboardScript(disableDashboardBoot(injectDashboardLanguage(source, 'pt-BR')), sandbox, { sourceScript: source })
  const title = 'Sincronizar "cartao" <aprovado> & conta'
  const state = { run: 'cartoes', createdAt: '2026-01-01T00:00:00Z', plan: { name: 'Cartoes', phases: [] },
    tasks: { T1: { id: 'T1', title, label: 'Cartões', summary: 'Atualizar o status aprovado.', state: 'pending',
      deps: [], tags: [], touches: [], attempts: [], validations: [], notes: [] } },
    derived: { T1: { effective: 'ready', blockedBy: [] } } }
  ui.run('STATE = input; render(STATE, [])', { input: state })
  const markup = nodes.get('#nodes').innerHTML
  assert.match(markup, /<span class="nt">Cartões<\/span>/)
  const tooltip = markup.match(/<div class="node"[^>]* title="([^"]*)"/)
  assert.ok(tooltip, markup)
  assert.ok(tooltip[1].includes('Sincronizar &quot;cartao&quot; &lt;aprovado&gt; &amp; conta'), tooltip[1])
  assert.match(nodes.get('#hubPaths').innerHTML, /class="s-frame" data-connection="qa" style="stroke:#522c46"/, 'Em repouso a linha já tem a cor do especialista')
  assert.doesNotMatch(nodes.get('#hubPaths').innerHTML, /class="s-flow" data-role="qa"/)
  state.qaReviewView = { state: 'running', attempt: 1 }
  ui.run('render(STATE, [])')
  assert.match(nodes.get('#hubPaths').innerHTML, /class="s-flow" data-role="qa" style="stroke:var\(--qa-accent\)"/)
  state.qaReviewView = { state: 'ready', attempt: 1, finishedAt: '2026-12-08T12:00:00Z', summary: 'Revisão concluída',
    results: [{ outcome: 'limited', behavior: 'Aviso externo', evidence: 'Caixa simulada' }],
    findings: ['Q1', 'Q2'].map(id => ({ id, title: 'Reserva <confirmada>', severity: 'medium', observed: 'Duas', expected: 'Uma', evidence: 'Pedido sintético' })) }
  ui.run('STATE_RUN_KEY = "demo\\0agenda"; render(STATE, []); openQaReview()')
  assert.equal(nodes.get('#qaDialog').open, true)
  assert.equal(nodes.get('#qaSub').textContent, 'relatório pronto')
  assert.match(nodes.get('#qaReviewContent').innerHTML, /Reserva &lt;confirmada&gt;/)
  assert.match(nodes.get('#qaReviewContent').innerHTML, /Caixa simulada/)
  assert.equal(nodes.get('#copyQaPrompt').disabled, true)
  const select = (id, checked) => ui.run('updateQaSelection({ target: { dataset: { qaFinding: id }, checked } })', { id, checked })
  select('Q1', true); select('Q99', true); select('Q2', true); select('Q2', false)
  assert.equal(nodes.get('#copyQaPrompt').disabled, false)
  ui.run('tick = async () => {}')
  let request
  sandbox.fetch = async (url, options) => {
    request = JSON.parse(options.body)
    return { ok: true, json: async () => ({ phase: 'FQA', tasks: [{ id: 'T2', tags: ['qa-finding:1:Q1'] }] }) }
  }
  await ui.run('createAndCopyCorrections("qa")')
  assert.deepEqual(request, { role: 'qa', attempt: 1, findings: ['Q1'] }, 'Só o achado marcado do relatório atual vira tarefa')
  assert.match(sandbox.copied, /^Prumo · (Spec QA corrections|correções Spec QA) · \S+ "agenda" · \S+ FQA\n/, 'O marcador inicial faz o chat principal reconhecer o pedido do Prumo')
  assert.match(sandbox.copied, /"agenda".*"demo".*T2 \(Q1\)/)
  assert.doesNotMatch(sandbox.copied, /Q2|Q99/)
  await ui.run('navigator.clipboard.writeText = async () => { throw new Error("unavailable") }; createAndCopyCorrections("qa")')
  assert.equal(nodes.get('#qaPrompt').selected, true)
  ui.run('STATE_RUN_KEY = "demo\\0outra-agenda"; paintQaReview()')
  assert.equal(nodes.get('#copyQaPrompt').disabled, true)
  state.qaReviewView.state = 'outdated'
  ui.run('paintQaReview()')
  assert.equal(nodes.get('#qaPromptSection').hidden, true)
  assert.doesNotMatch(nodes.get('#qaReviewContent').innerHTML, /type="checkbox"/)
  request = null
  await ui.run('createAndCopyCorrections("qa")')
  assert.equal(request, null, 'Um relatório desatualizado não cria correções')
})
