import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixtures/approved-graph.mjs'
import { proven, record } from './fixtures/investigation.mjs'

const server = fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url))

async function dashboard(f, use) {
  const child = spawn(process.execPath, [server, '--port', '0'], { cwd: f.project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: f.home, USERPROFILE: f.home, PRUMO_ROOT: f.root, PRUMO_HOME: f.home, PRUMO_LANG: 'pt-BR' } })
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
    const response = await fetch(origin + '/api/investigations', { method: 'POST', body: JSON.stringify(body),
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
    attempt: f.state().qaReview.attempts.at(-1).n, delivery: contract.delivery, summary: 'Divergences recorded.',
    results: contract.scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: ids.map(id => ({ id, title: 'Correct ' + id, expected: 'One confirmation', observed: 'Two confirmations', severity: 'medium',
      evidence: 'Synthetic order', scenarios: contract.scenarios.map(item => item.id) })),
  }))
}

test('o clique no painel só registra os achados a investigar, e a correção nasce depois da prova', { timeout: 240000 }, async t => {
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
  assert.match(unknown.body.error, /achados abertos/)
  assert.deepEqual(f.state(), before, 'Uma recusa não altera o plano')

  const requested = await ui.create(request)
  assert.equal(requested.status, 200, JSON.stringify(requested.body))
  assert.deepEqual(requested.body, { findings: ['Q2'] })
  assert.deepEqual(f.state().tasks, before.tasks, 'O clique não cria tarefa')
  assert.deepEqual((await ui.state()).qaReviewView.investigation.selected, ['Q2'])
  f.ok('investigate-start', '--role', 'qa', '--agent', 'prover')
  assert.equal((await ui.create(request)).status, 409, 'Repetir o clique não reinicia a investigação')
  record(f, 'qa', 1, [proven('Q2')])
  const out = join(f.home, 'fixes.json')
  f.ok('qa-fix-plan', '--attempt', '1', '--out', out, '--lang', 'pt-BR')
  f.ok('sync-plan', '--plan', out, '--propose', '--complete-qa', '1', '--confirmed-by-user')
  const state = await ui.state()
  assert.deepEqual(state.plan.phases.map(({ id, title }) => [id, title]), [['FQA', 'Correções de QA']])
  assert.match(state.tasks.T2.summary, /Causa comprovada: src\/flow\.js:10/)
  assert.match(state.tasks.T2.summary, /confirme que o problema ainda acontece/)
  assert.equal(state.qaReviewView.state, 'corrections')
  f.rejects(/exact user acceptance/, 'start', 'T2', '--agent', 'fixer')
  f.ok('authorize', '--scope', 'phase:FQA', '--mode', 'auto', '--confirmed-by-user')
  assert.equal(f.state().tasks.T2.executionAuthorization.mode, 'auto')
  })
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
