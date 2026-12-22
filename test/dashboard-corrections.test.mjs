import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixtures/approved-graph.mjs'
import { isolation, proven } from './fixtures/investigation.mjs'
import { newCorrections } from '../scripts/specialist-findings.mjs'

const server = fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url))
const ENV = 'http://localhost:3000'

async function dashboard(f, use, env = {}) {
  const child = spawn(process.execPath, [server, '--port', '0'], { cwd: f.project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: f.home, USERPROFILE: f.home, PRUMO_ROOT: f.root, PRUMO_HOME: f.home, PRUMO_LANG: 'pt-BR', ...env } })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
  const closed = new Promise(resolve => child.once('close', resolve))
  // O servidor encerra antes da limpeza, porque a pasta temporária só pode ser apagada depois que ele a libera.
  try {
  const deadline = Date.now() + 20000
  while (!/localhost:\d+/.test(output) && child.exitCode === null && Date.now() < deadline) await wait(30)
  const origin = 'http://127.0.0.1:' + (output.match(/localhost:(\d+)/)?.[1] ?? assert.fail(output))
  const state = async () => (await fetch(origin + '/api/state')).json()
  const token = (await state()).agentControlToken
  const create = async (body, headers = {}) => {
    const response = await fetch(origin + '/api/corrections', { method: 'POST', body: JSON.stringify(body),
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Prumo-Control': token, ...headers } })
    return { status: response.status, body: await response.json() }
  }
  await use({ state, create })
  } finally { if (child.exitCode === null) child.kill(); await closed }
}

function delivered(f) {
  f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'builder')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'The approved behavior passes.')
  f.ok('done', 'T1')
}
const file = (f, name, value) => { const path = join(f.home, name); writeFileSync(path, JSON.stringify(value)); return path }

function qaReport(f, name, ids) {
  const contractPath = join(f.home, name + '-contract.json')
  f.ok('qa-propose', '--environment', 'Isolated fixture', '--out', contractPath)
  f.ok('qa-start', '--contract', contractPath, '--agent', 'qa', '--confirmed-by-user')
  const contract = JSON.parse(readFileSync(contractPath, 'utf8'))
  f.ok('qa-finish', '--report', file(f, name + '-report.json', {
    attempt: f.state().qaReview.attempts.at(-1).n, delivery: contract.delivery, summary: 'Divergences recorded.', isolation,
    results: contract.scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: ids.map(id => ({ id, title: 'Correct ' + id, expected: 'One confirmation', observed: 'Two confirmations', severity: 'medium',
      evidence: 'Synthetic order', scenarios: contract.scenarios.map(item => item.id), proof: proven })),
  }))
}

test('o clique no painel cria as correções do Spec QA na fase FQA sem autorizar nem iniciar a execução', { timeout: 180000 }, async t => {
  const f = fixture(t)
  delivered(f)
  qaReport(f, 'first', ['Q1', 'Q2'])
  await dashboard(f, async ui => {
  const before = f.state()
  const request = { role: 'qa', attempt: 1, findings: ['Q2'] }
  assert.equal((await ui.create(request, { 'X-Prumo-Control': 'outro-token' })).status, 403)
  assert.equal((await ui.create(request, { Origin: 'http://example.invalid' })).status, 403)
  for (const invalid of [{ ...request, role: 'executor' }, { ...request, attempt: '1' }, { ...request, findings: [] }, { ...request, findings: ['--out'] }])
    assert.equal((await ui.create(invalid)).status, 400)
  const unknown = await ui.create({ ...request, findings: ['Q9'] })
  assert.equal(unknown.status, 409)
  assert.match(unknown.body.error, /Q|achados/)
  // Num plano grande, o pedido cita centenas de tarefas que vão esperar; ele precisa chegar ao motor, que decide.
  const waiting = count => Array.from({ length: count }, (_, i) => 'T' + (i + 1000))
  const large = await ui.create({ ...request, before: waiting(1000) })
  assert.equal(large.status, 409, JSON.stringify(large.body))
  assert.match(large.body.error, /--before/)
  assert.equal((await ui.create({ ...request, before: waiting(5000) })).status, 413, 'O tamanho continua limitado')
  assert.deepEqual(f.state(), before, 'Uma recusa não altera o plano')

  const created = await ui.create(request)
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const state = await ui.state()
  assert.deepEqual(state.plan.phases.map(({ id, title }) => [id, title]), [['FQA', 'Correções de QA']], 'A fase nasce no idioma do painel')
  assert.deepEqual(Object.keys(state.tasks), ['T1', 'T2'])
  assert.equal(state.tasks.T2.phase, 'FQA')
  assert.equal(state.tasks.T2.state, 'pending')
  assert.equal(state.tasks.T2.requireReview, true)
  assert.match(state.tasks.T2.summary, /Causa comprovada: src\/flow\.js:10/, 'A correção parte da prova')
  assert.match(state.tasks.T2.summary, /confirme que o problema ainda acontece/, 'Um alarme falso para antes de alterar o código')
  assert.equal(state.tasks.T2.executionAuthorization, undefined)
  assert.equal(state.qaReviewView.state, 'corrections')
  assert.equal((await ui.create(request)).status, 409, 'Repetir o clique não duplica as tarefas')
  assert.equal(Object.keys(f.state().tasks).length, 2)
  f.rejects(/exact user acceptance/, 'start', 'T2', '--agent', 'fixer')
  f.ok('authorize', '--scope', 'phase:FQA', '--mode', 'auto', '--confirmed-by-user')
  assert.equal(f.state().tasks.T2.executionAuthorization.mode, 'auto')

  })
})

test('um pedido recusado não responde sucesso com as tarefas que um pedido simultâneo criou', { timeout: 180000 }, async t => {
  const f = fixture(t)
  delivered(f)
  qaReport(f, 'first', ['Q1', 'Q2'])
  await dashboard(f, async ({ create }) => {
    const choose = id => create({ role: 'qa', attempt: 1, findings: [id] })
    const answers = await Promise.all(['Q1', 'Q2'].map(async id => ({ id, ...(await choose(id)) })))
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409], JSON.stringify(answers))
    const accepted = answers.find(answer => answer.status === 200)
    assert.deepEqual(accepted.body.tasks.flatMap(task => task.tags).filter(tag => tag.startsWith('qa-finding:')), ['qa-finding:1:' + accepted.id])
  })
})

test('o clique no painel cria as correções do Spec Segurança na fase FS', { timeout: 120000 }, async t => {
  const f = fixture(t)
  delivered(f)
  const contract = join(f.home, 'audit-contract.json')
  f.ok('audit-propose', '--environment', ENV, '--out', contract)
  f.ok('audit-start', '--contract', contract, '--agent', 'auditor', '--environment', ENV, '--confirmed-by-user')
  const finding = { severity: 'low', title: 'Missing header', cwe: 'CWE-693', taskRefs: ['T1'], attackPath: 'Inspect the response',
    evidence: 'Header absent', reproduction: 'Read the response', remediation: 'Send the header', proof: proven }
  f.ok('audit-finish', '--report', file(f, 'audit-report.json', { summary: 'Local audit completed', environment: ENV, isolation,
    findings: [{ id: 'F1', ...finding }, { id: 'F2', ...finding }] }))
  await dashboard(f, async ui => {
  assert.equal((await ui.create({ role: 'security', attempt: 2, findings: ['F1'] })).status, 409)
  const created = await ui.create({ role: 'security', attempt: 1, findings: ['F1'] })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const state = f.state()
  assert.deepEqual(state.plan.phases.map(({ id, title }) => [id, title]), [['FS', 'Correções de segurança']])
  assert.equal(state.tasks.T2.title, 'Corrigir Missing header (CWE-693)')
  assert.match(state.tasks.T2.summary, /confirme que o problema ainda acontece/, 'Um alarme falso para antes de alterar o código')
  assert.equal(state.tasks.T2.phase, 'FS')
  assert.deepEqual(state.securityAudit.correctionDecision.tasks, ['T2'])
  assert.deepEqual((await ui.state()).securityAuditView.findings.map(item => item.fixTask ?? null), ['T2', null], 'O achado mostra a tarefa que o corrige')
  const plans = join(f.root, '.specs', 'graph', 'plans')
  assert.ok(existsSync(plans))
  assert.equal(readdirSync(plans).length, 1, 'Só a proposta aplicada fica guardada')
  })
})

test('o prompt de correção leva só as correções do especialista escolhido, mesmo que outro agente acrescente tarefas ao plano', () => {
  const before = { T1: { id: 'T1' }, T2: { id: 'T2', tags: ['qa-finding:1:Q1'] } }
  const tasks = { ...before, T3: { id: 'T3', tags: ['qa-finding:2:Q1'] }, T4: { id: 'T4' }, T5: { id: 'T5', tags: ['security-finding:1:F1'] } }
  assert.deepEqual(newCorrections('qa', before, tasks).map(task => task.id), ['T3'])
  assert.deepEqual(newCorrections('security', before, tasks).map(task => task.id), ['T5'])
  assert.deepEqual(newCorrections('qa', before, { ...before, T4: { id: 'T4' } }), [])
})

test('os nomes FQA e FS são reservados às correções vinculadas a achados', async () => {
  const { phaseIdentifierProblem } = await import('../scripts/task-identifiers.mjs')
  const phase = id => [{ id: 'F1' }, { id }]
  const tagged = (id, tag) => [{ id: 'T2', phase: id, tags: [tag] }]
  assert.equal(phaseIdentifierProblem(phase('FQA'), ['F1'], tagged('FQA', 'qa-finding:1:Q1')), null)
  assert.equal(phaseIdentifierProblem(phase('FS'), ['F1'], tagged('FS', 'security-finding:1:F1')), null)
  assert.equal(phaseIdentifierProblem([...phase('FQA'), { id: 'FQA2' }], ['F1', 'FQA'], tagged('FQA2', 'qa-finding:2:Q1')), null)
  for (const [id, tasks] of [['FQA', []], ['FQA', [{ phase: 'FQA' }]], ['FS', tagged('FS', 'qa-finding:1:Q1')], ['FQA3', tagged('FQA3', 'qa-finding:1:Q1')]])
    assert.match(phaseIdentifierProblem(phase(id), ['F1'], tasks).message, /next sequential identifier/)
  assert.equal(phaseIdentifierProblem([{ id: 'F1' }, { id: 'FQA' }, { id: 'F2' }], ['F1', 'FQA']), null, 'A numeração comum ignora as fases dos especialistas')
})

test('no painel, a correção entra antes da publicação, mesmo com a fase dela já discutida', { timeout: 180000 }, async t => {
  const f = fixture(t, { phase: true, tasks: [{ id: 'T1', phase: 'F1' }, { id: 'T2', phase: 'F2', deps: ['T1'] }] })
  delivered(f)
  f.ok('begin-phase-discussion', 'F2')
  f.ok('finish-phase-discussion', 'F2', '--context', f.discovery('F2'))
  const contractPath = join(f.home, 'early-contract.json')
  f.ok('qa-propose', '--environment', 'Isolated fixture', '--allow-in-progress', '--out', contractPath)
  f.ok('qa-start', '--contract', contractPath, '--agent', 'qa', '--confirmed-by-user')
  const contract = JSON.parse(readFileSync(contractPath, 'utf8'))
  f.ok('qa-finish', '--report', file(f, 'early-report.json', { attempt: 1, delivery: contract.delivery, summary: 'Divergence recorded.', isolation,
    results: contract.scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: [{ id: 'Q1', title: 'Correct Q1', expected: 'One confirmation', observed: 'Two confirmations', severity: 'medium',
      evidence: 'Synthetic order', scenarios: contract.scenarios.map(item => item.id), proof: proven }] }))
  await dashboard(f, async ({ create }) => {
    const choice = { role: 'qa', attempt: 1, findings: ['Q1'] }
    assert.equal((await create({ ...choice, before: 'T2' })).status, 400)
    assert.equal((await create({ ...choice, before: ['T1'] })).status, 409, 'O que já foi entregue não espera')
    assert.equal(Object.keys(f.state().tasks).length, 2)
    const created = await create({ ...choice, before: ['T2'] })
    assert.equal(created.status, 200, JSON.stringify(created.body))
    const { tasks } = f.state()
    assert.deepEqual(tasks.T2.deps, ['T1', created.body.tasks[0].id])
    assert.equal(tasks.T2.state, 'pending')
    assert.equal(tasks.T1.state, 'done')
  })
})

test('quando criar as correções passa do tempo, o painel diz que nada foi criado em vez de falhar calado', { timeout: 120000 }, async t => {
  const f = fixture(t)
  delivered(f)
  const contract = join(f.home, 'audit-contract.json')
  f.ok('audit-propose', '--environment', ENV, '--out', contract)
  f.ok('audit-start', '--contract', contract, '--agent', 'auditor', '--environment', ENV, '--confirmed-by-user')
  f.ok('audit-finish', '--report', file(f, 'audit-report.json', { summary: 'Local audit completed', environment: ENV, isolation,
    findings: [{ id: 'F1', severity: 'low', title: 'Missing header', cwe: 'CWE-693', taskRefs: ['T1'], attackPath: 'Inspect the response',
      evidence: 'Header absent', reproduction: 'Read the response', remediation: 'Send the header', proof: proven }] }))
  await dashboard(f, async ui => {
    const created = await ui.create({ role: 'security', attempt: 1, findings: ['F1'] })
    assert.equal(created.status, 409)
    assert.equal(created.body.error, 'Creating the correction tasks took too long and was stopped. Nothing was created: try again.')
    assert.deepEqual(Object.keys(f.state().tasks), ['T1'])
  }, { PRUMO_CORRECTIONS_TIMEOUT_MS: '1' })
  // O prazo maior é o que permite um plano grande terminar: o mesmo pedido, sem o prazo curto, cria a correção.
  await dashboard(f, async ui => assert.equal((await ui.create({ role: 'security', attempt: 1, findings: ['F1'] })).status, 200))
})
