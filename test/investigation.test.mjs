import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixtures/approved-graph.mjs'
import { falseAlarm, inconclusive, investigate, proven, record } from './fixtures/investigation.mjs'

const ENV = 'http://localhost:3000'
const read = (f, ...args) => JSON.parse(f.ok(...args))
const save = (f, name, value) => { const path = join(f.home, name); writeFileSync(path, JSON.stringify(value)); return path }
const ask = (role, attempt, findings) => ['investigate-request', '--role', role, '--attempt', String(attempt), '--findings', findings, '--confirmed-by-user']

function delivered(t) {
  const f = fixture(t)
  f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'builder')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'The approved behavior passes.')
  f.ok('done', 'T1')
  return f
}
function qaReport(f, ids, finish = true) {
  const contract = join(f.home, 'qa-contract.json')
  f.ok('qa-propose', '--environment', 'Isolated fixture', '--out', contract)
  f.ok('qa-start', '--contract', contract, '--agent', 'qa', '--confirmed-by-user')
  const { delivery, scenarios } = JSON.parse(readFileSync(contract, 'utf8'))
  const report = save(f, 'qa-report.json', { attempt: 1, delivery, summary: 'Divergences recorded.',
    results: scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: ids.map(id => ({ id, title: 'Correct ' + id, expected: 'One confirmation', observed: 'Two confirmations', severity: 'medium', evidence: 'Synthetic order', scenarios: scenarios.map(item => item.id) })) })
  const end = () => f.ok('qa-finish', '--report', report)
  if (finish) end()
  return end
}
function securityReport(f, ids, finish = true) {
  const contract = join(f.home, 'audit-contract.json')
  f.ok('audit-propose', '--environment', ENV, '--out', contract)
  f.ok('audit-start', '--contract', contract, '--agent', 'auditor', '--environment', ENV, '--confirmed-by-user')
  const report = save(f, 'audit-report.json', { summary: 'Local audit completed', environment: ENV, findings: ids.map(id => ({ id, severity: 'low', title: 'Missing header ' + id, cwe: 'CWE-693',
    taskRefs: ['T1'], attackPath: 'Inspect the response', evidence: 'Header absent', reproduction: 'Read the response', remediation: 'Send the header' })) })
  const end = () => f.ok('audit-finish', '--report', report)
  if (finish) end()
  return end
}
function correct(f, role, name) {
  const out = join(f.home, name)
  f.ok(role === 'qa' ? 'qa-fix-plan' : 'audit-fix-plan', '--attempt', '1', '--out', out)
  f.ok('sync-plan', '--plan', out, '--propose', role === 'qa' ? '--complete-qa' : '--complete-audit', '1', '--confirmed-by-user')
}

test('só achado comprovado vira correção; alarme falso e inconclusivo não geram tarefa', { timeout: 300000 }, t => {
  const f = delivered(t)
  qaReport(f, ['Q1', 'Q2', 'Q3'])
  f.rejects(/Only proven findings become corrections.*Q1/, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1')
  f.rejects(/nothing to correct/, 'qa-fix-plan', '--attempt', '1')
  f.rejects(/--confirmed-by-user/, ...ask('qa', 1, 'Q1').slice(0, -1))
  f.rejects(/--role qa or --role security/, ...ask('executor', 1, 'Q1'))
  for (const [attempt, ids] of [[2, 'Q1'], [1, 'Q9'], [1, 'Q1,Q1']]) f.rejects(/unique open findings/, ...ask('qa', attempt, ids))
  f.rejects(/has not selected findings/, 'investigate-start', '--role', 'qa', '--agent', 'prover')

  f.ok(...ask('qa', 1, 'Q1'))
  f.ok(...ask('qa', 1, 'Q1,Q2,Q3'))
  assert.equal(f.state().qaReview.attempts[0].investigations.length, 1, 'Escolher de novo antes do início troca a seleção')
  assert.deepEqual(Object.keys(f.state().tasks), ['T1'], 'A seleção não cria tarefa')
  for (const agent of ['builder', 'Reviewer', 'qa']) f.rejects(/must be independent/, 'investigate-start', '--role', 'qa', '--agent', agent)
  f.ok('investigate-start', '--role', 'qa', '--agent', 'prover')
  f.rejects(/already being investigated/, ...ask('qa', 1, 'Q1'))
  const brief = read(f, 'brief', '--role', 'qa')
  assert.equal(brief.stage, 'investigation')
  assert.deepEqual(brief.findings.map(item => item.id), ['Q1', 'Q2', 'Q3'])
  assert.ok(!brief.isolation.directory.startsWith(f.project), 'A prova não usa a pasta do projeto')

  const { runs, ...unrepeated } = proven('Q1')
  for (const [invalid, reason] of [[[unrepeated], /runs/], [[{ ...proven('Q1'), runs: 1 }], /runs/], [[{ ...proven('Q1'), control: ' ' }], /control/], [[{ ...proven('Q1'), steps: [] }], /steps/],
    [[{ ...falseAlarm('Q1'), reason: '' }], /reason/], [[{ ...inconclusive('Q1'), missing: '' }], /missing/], [[proven('Q1')], /each selected finding once/], [[{ id: 'Q1', verdict: 'likely' }], /each selected finding once/]]) {
    const path = save(f, 'invalid.json', { attempt: 1, round: 1, summary: 'x', isolation: 'x', results: invalid })
    f.rejects(reason, 'investigate-finish', '--role', 'qa', '--report', path)
  }
  assert.match(record(f, 'qa', 1, [proven('Q1'), falseAlarm('Q2'), inconclusive('Q3')]), /Proven: Q1; false alarms: Q2; inconclusive: Q3/)
  f.rejects(/unique open findings/, ...ask('qa', 1, 'Q2'))
  f.rejects(/Only proven findings.*Q2, Q3/, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1,Q2,Q3')
  investigate(f, 'qa', 1, [proven('Q3')])
  correct(f, 'qa', 'fixes.json')
  const { T2, T3 } = f.state().tasks
  assert.deepEqual([T2, T3].map(task => task.tags[0]), ['qa-finding:1:Q1', 'qa-finding:1:Q3'], 'O inconclusivo comprovado depois também é corrigido')
  assert.match(T2.summary, /Proven cause: src\/flow\.js:10/)
  assert.match(T2.validation[0].expect, /fails without the correction passes: The retry keeps a single result/)
  assert.equal(read(f, 'brief', 'T2', '--role', 'executor').provenFinding.proof.control, 'A nearby request worked')
})

test('QA e Segurança investigam e corrigem ao mesmo tempo sem invalidar um ao outro', { timeout: 300000 }, t => {
  const f = delivered(t)
  qaReport(f, ['Q1', 'Q2'])
  securityReport(f, ['F1', 'F2'])
  for (const [role, ids] of [['qa', 'Q1'], ['security', 'F1,F2']]) f.ok(...ask(role, 1, ids))
  f.ok('investigate-start', '--role', 'qa', '--agent', 'prover-qa')
  f.rejects(/must be independent/, 'investigate-start', '--role', 'security', '--agent', 'prover-qa')
  f.ok('investigate-start', '--role', 'security', '--agent', 'prover-security')
  const folders = ['qa', 'security'].map(role => read(f, 'brief', '--role', role).isolation.directory)
  assert.notEqual(folders[0], folders[1], 'Cada um trabalha na própria pasta')

  record(f, 'qa', 1, [proven('Q1')])
  correct(f, 'qa', 'qa-fixes.json')
  const acceptance = () => f.state().tasks.T2.executionAuthorization
  f.ok('authorize', '--scope', 'phase:FQA', '--mode', 'auto', '--confirmed-by-user')
  const accepted = acceptance()
  record(f, 'security', 1, [proven('F1'), falseAlarm('F2')])
  const view = read(f, 'audit-status')
  assert.equal(view.state, 'done')
  assert.deepEqual(view.findings.map(item => item.investigation.verdict), ['proven', 'false-alarm'], 'As correções de QA não escondem o relatório de Segurança')
  correct(f, 'security', 'security-fixes.json')
  assert.deepEqual(Object.values(f.state().tasks).map(task => task.phase ?? null).slice(1), ['FQA', 'FS'])
  assert.deepEqual(acceptance(), accepted, 'A correção de QA já aceita continua aceita')
  assert.equal(read(f, 'qa-status').state, 'corrections')
  assert.match(f.state().tasks.T3.summary, /Proven cause/)
})

test('o relatório de QA continua atual quando a Segurança cria correções antes dele, mas não quando a entrega muda', { timeout: 300000 }, t => {
  const f = delivered(t)
  const finishQa = qaReport(f, ['Q1'], false)
  const finishSecurity = securityReport(f, ['F1'], false)
  finishSecurity()
  investigate(f, 'security', 1, [proven('F1')])
  correct(f, 'security', 'security-fixes.json')
  finishQa()
  assert.equal(read(f, 'qa-status').state, 'ready')
  investigate(f, 'qa', 1, [proven('Q1')])
  const state = f.state()
  state.tasks.T1.title = 'Another delivery'
  writeFileSync(join(f.root, '.specs', 'graph', state.run, 'state.json'), JSON.stringify(state))
  assert.equal(read(f, 'qa-status').state, 'outdated')
  f.rejects(/current finished QA review/, 'qa-fix-plan', '--attempt', '1')
})

test('cancelar libera a seleção e relatórios anteriores à comprovação mantêm o caminho direto', { timeout: 300000 }, t => {
  const f = delivered(t)
  qaReport(f, ['Q1'])
  f.ok(...ask('qa', 1, 'Q1'))
  f.ok('investigate-start', '--role', 'qa', '--agent', 'prover')
  f.rejects(/still being investigated/, 'qa-start', '--contract', join(f.home, 'qa-contract.json'), '--agent', 'qa2', '--confirmed-by-user')
  f.rejects(/--confirmed-by-user/, 'investigate-cancel', '--role', 'qa', '--reason', 'Machine restarted')
  f.ok('investigate-cancel', '--role', 'qa', '--reason', 'Machine restarted', '--confirmed-by-user')
  f.rejects(/no open investigation/, 'investigate-cancel', '--role', 'qa', '--reason', 'Again', '--confirmed-by-user')
  f.rejects(/no running investigation/, 'investigate-finish', '--role', 'qa', '--report', save(f, 'late.json', {}))
  assert.equal(read(f, 'qa-status').investigation.state, 'cancelled')

  const state = f.state(), [attempt] = state.qaReview.attempts
  delete attempt.proofRequired; delete attempt.investigations
  writeFileSync(join(f.root, '.specs', 'graph', state.run, 'state.json'), JSON.stringify(state))
  assert.equal(read(f, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1').tasks.at(-1).tags[0], 'qa-finding:1:Q1')
})

test('os relatórios de exemplo das skills passam pela mesma validação do investigate-finish', async () => {
  const { finishInvestigation } = await import('../scripts/investigation.mjs')
  for (const [name, role] of [['spec-qa', 'qa'], ['spec-security', 'security']]) {
    const text = readFileSync(new URL(`../references/${name}/SKILL.md`, import.meta.url), 'utf8')
    const report = JSON.parse([...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].at(-1)[1])
    const attempts = [{ n: 1, investigations: [{ n: 1, startedAt: 'x', selected: report.results.map(item => item.id) }] }]
    const { investigation } = finishInvestigation(role === 'qa' ? { qaReview: { attempts } } : { securityAudit: { attempts } }, { role, report, at: 'y' })
    assert.equal(investigation.results[0].verdict, 'proven')
  }
})

test('a comprovação respeita vagas, nomes e auditorias que bloqueiam a entrega', async () => {
  const { requestInvestigation, startInvestigation, finishInvestigation, investigableFindings, investigationBrief } = await import('../scripts/investigation.mjs')
  const { occupancy } = await import('../scripts/execution-readiness.mjs')
  const { provenFinding } = await import('../scripts/specialist-findings.mjs')
  const { completeAuditCorrections, securityFixPlan, startAudit } = await import('../scripts/security-audit.mjs')
  const finding = (id, severity) => ({ id, severity, title: id, cwe: 'CWE-1', taskRefs: ['T1'], attackPath: 'a', evidence: 'e', reproduction: 'r', remediation: 'm' })
  const state = { run: 'loja', plan: { name: 'Loja', maxAgents: 3 }, taskIdAliases: {}, tasks: { T1: { id: 'T1', state: 'done', title: 'Entrega', validation: [{ kind: 'functional', run: 'node --test' }] } },
    securityAudit: { state: 'blocked', attempts: [{ n: 1, agent: 'auditor', environment: ENV, endedAt: 'x', taskIds: ['T1'], report: { findings: [finding('F1', 'high'), finding('F2', 'low'), finding('F3', 'critical')] } }] } }
  const start = extra => startInvestigation(state, { role: 'security', agent: 'prover', at: 'x', dispatchOwners: () => [], used: 0, cap: 3, ...extra })
  assert.deepEqual(investigableFindings({ tasks: {} }, 'qa'), [])
  assert.equal(investigationBrief(state, 'security'), null)
  assert.deepEqual(investigableFindings(state, 'security').map(item => item.id), ['F1', 'F3'], 'Quando a auditoria bloqueia, só os bloqueantes precisam de decisão')
  requestInvestigation(state, { role: 'security', attempt: 1, findings: 'F1,F3', at: 'x' })
  assert.throws(() => start({ agent: ' ' }), /--agent/)
  assert.throws(() => start({ used: 3 }), /no agent slot/)
  start()
  assert.equal(occupancy(state).busy.find(item => item.id === '@security-investigation').agent, 'prover')
  assert.throws(() => start(), /already being investigated/)
  assert.throws(() => startAudit(state, { agent: 'outro', environment: ENV, dispatchOwners: () => [], used: 0, cap: 3 }), /still being investigated/)
  const brief = investigationBrief(state, 'security', args => args.join(' '))
  assert.deepEqual([brief.scenarios, brief.delivery.tasks[0].id], [undefined, 'T1'])
  assert.throws(() => finishInvestigation(state, { role: 'security', report: null, at: 'y' }), /requires the current attempt/)
  finishInvestigation(state, { role: 'security', at: 'y', report: { attempt: 1, round: 1, summary: 's', isolation: 'i', results: [proven('F1'), falseAlarm('F3')] } })
  assert.deepEqual(securityFixPlan(state).tasks.slice(1).map(task => task.securityFinding.id), ['F1'], 'O alarme falso não vira correção')

  const audit = state.securityAudit
  audit.advisory = true
  const added = { ...structuredClone(state), tasks: { ...state.tasks, T2: { id: 'T2', tags: ['security-finding:1:F2'] } } }
  assert.throws(() => completeAuditCorrections(added, state, ['T2'], { attempt: '1', confirmedByUser: true }), /investigate first: F2/)
  assert.equal(provenFinding(state, added.tasks.T2), null)
  assert.equal(provenFinding(state, { tags: ['security-finding:1:F1'] }).proof.runs, 2)
  assert.equal(provenFinding(state, {}), null)
})
