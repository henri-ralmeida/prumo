import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixtures/approved-graph.mjs'
import { falseAlarm, inconclusive, isolation, proven } from './fixtures/investigation.mjs'

const ENV = 'http://localhost:3000'
const read = (f, ...args) => JSON.parse(f.ok(...args))
const save = (f, name, value) => { const path = join(f.home, name); writeFileSync(path, JSON.stringify(value)); return path }

function delivered(t) {
  const f = fixture(t)
  f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'builder')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'The approved behavior passes.')
  f.ok('done', 'T1')
  return f
}
/** Inicia a revisão e devolve como terminar: o relatório já leva a prova de cada achado. */
function startQa(f) {
  const contract = join(f.home, 'qa-contract.json')
  f.ok('qa-propose', '--environment', 'Isolated fixture', '--out', contract)
  f.ok('qa-start', '--contract', contract, '--agent', 'qa', '--confirmed-by-user')
  const { delivery, scenarios } = JSON.parse(readFileSync(contract, 'utf8'))
  const report = (proofs, extra) => ({ attempt: 1, delivery, summary: 'Divergences recorded.', isolation,
    results: scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
    findings: Object.entries(proofs).map(([id, proof]) => ({ id, title: 'Correct ' + id, expected: 'One confirmation', observed: 'Two confirmations', severity: 'medium', evidence: 'Synthetic order', scenarios: scenarios.map(item => item.id), proof })), ...extra })
  return { report, finish: proofs => f.ok('qa-finish', '--report', save(f, 'qa-report.json', report(proofs))) }
}
function startSecurity(f) {
  const contract = join(f.home, 'audit-contract.json')
  f.ok('audit-propose', '--environment', ENV, '--out', contract)
  f.ok('audit-start', '--contract', contract, '--agent', 'auditor', '--environment', ENV, '--confirmed-by-user')
  return { finish: proofs => f.ok('audit-finish', '--report', save(f, 'audit-report.json', { summary: 'Local audit completed', environment: ENV, isolation,
    findings: Object.entries(proofs).map(([id, proof]) => ({ id, severity: 'low', title: 'Missing header ' + id, cwe: 'CWE-693',
      taskRefs: ['T1'], attackPath: 'Inspect the response', evidence: 'Header absent', reproduction: 'Read the response', remediation: 'Send the header', proof })) })) }
}
function correct(f, role, name) {
  const out = join(f.home, name)
  f.ok(role === 'qa' ? 'qa-fix-plan' : 'audit-fix-plan', '--attempt', '1', '--out', out)
  f.ok('sync-plan', '--plan', out, '--propose', role === 'qa' ? '--complete-qa' : '--complete-audit', '1', '--confirmed-by-user')
}

test('o Spec investiga na própria rodada: sem prova não há relatório, e só o comprovado vira correção', { timeout: 300000 }, t => {
  const f = delivered(t), qa = startQa(f), brief = read(f, 'brief', '--role', 'qa')
  assert.ok(!brief.investigation.isolation.directory.startsWith(f.project), 'A prova não usa a pasta do projeto')
  assert.equal(brief.investigation.isolation.directory, f.state().qaReview.attempts[0].isolation)

  const { runs, ...unrepeated } = proven
  for (const [proof, reason] of [[undefined, /needs a proof/], [{ verdict: 'likely' }, /needs a proof/], [unrepeated, /runs/], [{ ...proven, runs: 1 }, /runs/], [{ ...proven, control: ' ' }, /control/],
    [{ ...proven, steps: [] }, /steps/], [{ ...falseAlarm, reason: '' }, /reason/], [{ ...inconclusive, missing: '' }, /missing/]])
    f.rejects(reason, 'qa-finish', '--report', save(f, 'invalid.json', qa.report({ Q8: proven, Q1: proof })))
  f.rejects(/isolation/, 'qa-finish', '--report', save(f, 'invalid.json', qa.report({ Q1: proven }, { isolation: ' ' })))
  f.rejects(/Every failed QA scenario/, 'qa-finish', '--report', save(f, 'invalid.json', qa.report({ Q1: falseAlarm })))
  assert.equal(read(f, 'qa-status').state, 'running', 'Uma recusa mantém a investigação em andamento')

  qa.finish({ Q1: proven, Q2: falseAlarm, Q3: inconclusive })
  assert.deepEqual(read(f, 'qa-status').findings.map(item => item.proof.verdict), ['proven', 'false-alarm', 'inconclusive'])
  assert.deepEqual(Object.keys(f.state().tasks), ['T1'], 'O relatório não cria tarefa')
  f.rejects(/Only proven findings.*Q2, Q3/, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1,Q2,Q3')

  let files = 0
  const settle = (finding, proof, extra = {}) => Object.entries({ role: 'qa', attempt: '1', finding, decision: 'One confirmation per order', proof: save(f, `proof-${++files}.json`, { isolation, proof }), ...extra }).flatMap(([name, value]) => ['--' + name, value])
  f.rejects(/--confirmed-by-user/, 'finding-resolve', ...settle('Q3', proven))
  f.rejects(/--role qa or/, 'finding-resolve', ...settle('Q3', proven, { role: 'executor' }), '--confirmed-by-user')
  for (const [args, reason] of [[settle('Q1', falseAlarm), /Select an inconclusive/], [settle('Q3', proven, { attempt: '2' }), /Select an inconclusive/], [settle('Q3', proven, { decision: ' ' }), /--decision/],
    [settle('Q3', inconclusive), /still inconclusive/], [settle('Q3', { ...proven, runs: 1 }), /runs/]]) f.rejects(reason, 'finding-resolve', ...args, '--confirmed-by-user')
  assert.equal(read(f, 'qa-status').findings[2].proof.verdict, 'inconclusive', 'Uma recusa mantém a dúvida em aberto')
  f.rejects(/Settle these inconclusive findings.*Q3/, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1')
  const { proof: unused, ...aside } = { role: 'qa', attempt: '1', finding: 'Q3', decision: 'No rule yet' }, setAside = [...Object.entries(aside).flatMap(([name, value]) => ['--' + name, value]), '--set-aside', '--confirmed-by-user']
  f.ok('finding-resolve', ...setAside)
  assert.equal(read(f, 'qa-status').findings[2].proof.setAside, 'No rule yet')
  f.ok('qa-fix-plan', '--attempt', '1', '--findings', 'Q1')
  f.ok('finding-resolve', ...settle('Q3', proven), '--confirmed-by-user')
  const settlement = f.state().qaReview.attempts[0].settlements.at(-1)
  assert.deepEqual([settlement.finding, settlement.previous.missing, settlement.decision], ['Q3', inconclusive.missing, 'One confirmation per order'], 'O histórico guarda a dúvida e a resposta')
  assert.deepEqual(Object.keys(f.state().tasks), ['T1'], 'Resolver a dúvida não cria tarefa')
  correct(f, 'qa', 'fixes.json')
  const { T2, T3 } = f.state().tasks
  assert.deepEqual([T2, T3].map(task => task.tags[0]), ['qa-finding:1:Q1', 'qa-finding:1:Q3'], 'A dúvida resolvida como problema também pode ser corrigida')
  f.rejects(/Select an inconclusive/, 'finding-resolve', ...settle('Q2', proven), '--confirmed-by-user')
  assert.match(T2.summary, /Proven cause: src\/flow\.js:10/)
  assert.match(T2.validation[0].expect, /fails without the correction passes: The retry keeps a single result/)
  assert.equal(read(f, 'brief', 'T2', '--role', 'executor').provenFinding.proof.control, 'A nearby request worked')
  assert.equal(read(f, 'brief', 'T2', '--role', 'executor').provenFinding.weakness, undefined, 'A divergência de QA não tem ficha de falha de segurança')
})

test('QA e Segurança investigam e corrigem ao mesmo tempo sem invalidar um ao outro', { timeout: 300000 }, t => {
  const f = delivered(t), qa = startQa(f), security = startSecurity(f)
  const folders = ['qa', 'security'].map(role => read(f, 'brief', '--role', role).investigation.isolation.directory)
  assert.notEqual(folders[0], folders[1], 'Cada um trabalha na própria pasta')

  security.finish({ F1: proven, F2: falseAlarm })
  correct(f, 'security', 'security-fixes.json')
  for (const role of ['executor', 'reviewer']) {
    const { weakness } = read(f, 'brief', 'T2', '--role', role).provenFinding
    assert.ok(weakness.code === 'CWE-693' && weakness.definition && weakness.confirmOnlyIf, 'Quem corrige e quem revisa recebem a ficha, para fechar o problema certo')
  }
  f.ok('authorize', '--scope', 'phase:FS', '--mode', 'auto', '--confirmed-by-user')
  const accepted = f.state().tasks.T2.executionAuthorization
  qa.finish({ Q1: proven })
  assert.equal(read(f, 'qa-status').state, 'ready', 'As correções de Segurança não desatualizam a revisão de QA')
  correct(f, 'qa', 'qa-fixes.json')
  assert.deepEqual(Object.values(f.state().tasks).map(task => task.phase ?? null).slice(1), ['FS', 'FQA'])
  assert.deepEqual(f.state().tasks.T2.executionAuthorization, accepted, 'A correção já aceita continua aceita')
  assert.deepEqual(read(f, 'audit-status').findings.map(item => item.proof.verdict), ['proven', 'false-alarm'], 'As correções de QA não escondem o relatório de Segurança')
})

test('o relatório fica desatualizado quando a entrega muda, e os anteriores à comprovação mantêm o caminho direto', { timeout: 300000 }, t => {
  const f = delivered(t), path = () => join(f.root, '.specs', 'graph', f.state().run, 'state.json')
  startQa(f).finish({ Q1: proven })
  const current = f.state(), legacy = structuredClone(current), [attempt] = legacy.qaReview.attempts
  current.tasks.T1.title = 'Another delivery'
  writeFileSync(path(), JSON.stringify(current))
  assert.equal(read(f, 'qa-status').state, 'outdated')
  f.rejects(/current finished QA review/, 'qa-fix-plan', '--attempt', '1')
  delete attempt.provesFindings; delete attempt.isolation; delete attempt.report.proofs; delete attempt.report.isolation
  writeFileSync(path(), JSON.stringify(legacy))
  assert.equal(read(f, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1').tasks.at(-1).tags[0], 'qa-finding:1:Q1')
})

test('as provas de exemplo das skills passam pela mesma validação do motor', async () => {
  const { readFindingProofs } = await import('../scripts/investigation.mjs')
  for (const name of ['spec-qa', 'spec-security']) {
    const text = readFileSync(new URL(`../references/${name}/SKILL.md`, import.meta.url), 'utf8')
    const report = JSON.parse([...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].at(-1)[1])
    assert.equal(readFindingProofs(report, message => assert.fail(message))[0].verdict, 'proven')
  }
})

test('um alarme falso grave não bloqueia a entrega, e o achado comprovado continua bloqueando', async () => {
  const { blockingFindings, completeAuditCorrections, recordAuditReport, securityAuditView, securityFixPlan, settleAuditFinding } = await import('../scripts/security-audit.mjs')
  const { provenFinding } = await import('../scripts/specialist-findings.mjs')
  const finding = (id, proof) => ({ id, severity: 'critical', title: id, cwe: 'CWE-1', taskRefs: ['T1'], attackPath: 'a', evidence: 'e', reproduction: 'r', remediation: 'm', proof })
  const audited = proofs => {
    const findings = Object.entries(proofs).map(([id, proof]) => finding(id, proof)), attempt = { n: 1, agent: 'auditor', environment: ENV, startedAt: 'x', taskIds: ['T1'], provesFindings: true }
    const state = { run: 'loja', plan: { name: 'Loja', maxAgents: 3 }, taskIdAliases: {}, tasks: { T1: { id: 'T1', state: 'done', title: 'Entrega', validation: [{ kind: 'functional', run: 'node --test' }] } }, securityAudit: { state: 'running', attempts: [attempt] } }
    recordAuditReport(state, attempt, { report: { summary: 's', isolation, environment: ENV, findings }, findings, path: 'r', digest: 'd', at: 'y' })
    return state
  }
  assert.equal(audited({ F1: falseAlarm }).securityAudit.state, 'done')
  const state = audited({ F1: proven, F2: falseAlarm, F3: inconclusive })
  assert.equal(state.securityAudit.state, 'blocked')
  assert.deepEqual(blockingFindings(state.securityAudit.attempts[0]).map(item => item.id), ['F1', 'F3'], 'O que não foi descartado continua exigindo decisão')
  assert.equal(securityAuditView(state).findings.find(item => item.id === 'F2').resolution, undefined)
  assert.deepEqual(securityFixPlan(state).tasks.slice(1).map(task => task.securityFinding.id), ['F1'], 'Só o comprovado vira correção')

  const doubt = audited({ F1: inconclusive }), answer = { attempt: '1', finding: 'F1', decision: 'Prices come from the table', at: 'z', report: { isolation, proof: falseAlarm } }
  assert.throws(() => settleAuditFinding({ ...doubt, tasks: { T1: { id: 'T1', state: 'running' } } }, answer), /Select an inconclusive/)
  settleAuditFinding(doubt, answer)
  assert.equal(doubt.securityAudit.state, 'done', 'Descartar a única suspeita grave libera a entrega')

  state.securityAudit.advisory = true
  const added = { ...structuredClone(state), tasks: { ...state.tasks, T2: { id: 'T2', tags: ['security-finding:1:F2'] } } }
  assert.throws(() => completeAuditCorrections(added, state, ['T2'], { attempt: '1', confirmedByUser: true }), /not proven: F2/)
  assert.equal(provenFinding(state, added.tasks.T2), null)
  assert.equal(provenFinding(state, { tags: ['security-finding:1:F1'] }).proof.runs, 2)
  assert.equal(provenFinding(state, {}), null)
})

test('só o QA entra em homologação, só quando o contrato aprovado a cita, e ninguém toca em produção', async () => {
  const { investigationGuide } = await import('../scripts/investigation.mjs')
  const rules = role => investigationGuide(role, { isolation: 'copy', n: 1 }).rules.join('\n')
  assert.match(rules('qa'), /When the approved contract names a shared test environment[\s\S]*only the records the contract allows[\s\S]*Without that name in the contract, shared services stay out of reach/)
  assert.match(rules('qa'), /Real people may appear in shared data\. Leave them out of the report/)
  assert.match(rules('security'), /never a shared environment or service/, 'Um ataque simulado não pode atrapalhar quem usa homologação')
  assert.doesNotMatch(rules('security'), /such as staging/)
  for (const role of ['qa', 'security']) assert.match(rules(role), /never touch production/)
  // O painel mostra o relatório como foi escrito: sem a regra, homologação chegava como "homologacao".
  for (const role of ['qa', 'security']) assert.match(rules(role), /normal spelling and accents \(in Portuguese: homologação/)
})
