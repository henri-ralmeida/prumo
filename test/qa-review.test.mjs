import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixtures/approved-graph.mjs'
import { isolation, proven } from './fixtures/investigation.mjs'

test('Spec QA pode revisar uma demanda em andamento após o aceite do escopo parcial', t => {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const read = (...args) => JSON.parse(f.ok(...args))
  const propose = (...args) => ['qa-propose', '--environment', 'Isolated fixture', ...args]
  const contractPath = join(f.home, 'partial-contract.json')
  const reportPath = join(f.home, 'partial-report.json')
  const start = ['qa-start', '--contract', contractPath, '--agent', 'qa']
  f.skipTaskPlan()
  f.rejects(/at least one task in prumo/, ...propose('--allow-in-progress'))
  f.ok('start', 'T1', '--agent', 'builder')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--evidence', 'ok', '--summary', 'ok', '--cwd', f.project)
  f.ok('done', 'T1')
  const tasks = f.state().tasks
  f.rejects(/finished delivery/, ...propose())
  f.ok(...propose('--allow-in-progress', '--out', contractPath))
  const contract = JSON.parse(readFileSync(contractPath, 'utf8'))
  assert.equal(contract.partial, true)
  assert.deepEqual(contract.scenarios.map(scenario => scenario.tasks), [['T1']], 'Só o que está no Prumo é avaliado')
  assert.deepEqual(contract.scope.tasks.map(task => task.id), ['T1', 'T2'], 'O que está em aberto é reconhecido')
  f.rejects(/requires --confirmed-by-user/, ...start)
  f.ok(...start, '--confirmed-by-user')
  assert.equal(read('brief', '--role', 'qa').contract.partial, true)
  const report = {
    attempt: 1, delivery: contract.delivery, summary: 'Some checks depend on unfinished work.',
    results: contract.scenarios.map(item => ({ id: item.id, outcome: 'limited', evidence: 'The fixture has no completed implementation for this scenario.' })),
    findings: [],
  }
  writeFileSync(reportPath, JSON.stringify(report))
  assert.match(f.ok('qa-finish', '--report', reportPath), /Still open: T2.*recommend waiting/)
  assert.equal(read('qa-status').state, 'partial')
  assert.deepEqual(f.state().tasks, tasks)
  f.rejects(/unique findings recorded/, 'qa-fix-plan', '--attempt', '1', '--findings', 'Q1')
  f.ok('skip', 'T2', '--reason', 'Out of scope')
  f.rejects(/does not match/, ...start, '--confirmed-by-user')
  assert.equal(read('qa-status').state, 'partial', 'A tarefa verificada não mudou, então o relatório continua valendo')
})

test('Spec QA conserva a entrega e encaminha somente a correção selecionada até a revisão independente', t => {
  const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const contractPath = join(f.home, 'qa-contract.json')
  const reportPath = join(f.home, 'qa-report.json')
  const fixesPath = join(f.home, 'qa-fixes.json')
  const save = (path, value) => writeFileSync(path, JSON.stringify(value))
  const read = (...args) => JSON.parse(f.ok(...args))
  assert.equal(read('qa-status').state, 'idle')
  f.rejects(/finished delivery/, 'qa-propose', '--environment', 'Isolated fixture')
  f.skipTaskPlan()
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--cwd', f.project, '--evidence', 'The approved behavior passes for ordinary input.')
  f.ok('done', 'T1')
  f.ok('skip-stages', 'T2', '--stages', 'discussion,planning,execution,review', '--reason', 'Previously delivered behavior', '--confirmed-by-user')
  const delivered = f.state().tasks
  assert.equal(read('qa-status').state, 'available')

  f.ok('qa-propose', '--environment', 'Isolated fixture', '--out', contractPath)
  f.rejects(/already exists.*nothing was saved/, 'qa-propose', '--environment', 'Isolated fixture', '--out', contractPath)
  const contract = JSON.parse(readFileSync(contractPath, 'utf8'))
  contract.scenarios.push(
    { id: 'retry', tasks: ['T1', 'T2'], behavior: 'Confirmation after retry', expected: 'One confirmation per order' },
    { id: 'cancel', tasks: ['T1'], behavior: 'Availability after cancellation', expected: 'The released slot becomes available' },
    { id: 'provider', tasks: ['T2'], behavior: 'Provider outage', expected: 'The user can retry later' },
  )
  save(contractPath, { ...contract, delivery: 'a different delivery' })
  const start = (...args) => ['qa-start', '--contract', contractPath, '--agent', ...args]
  f.rejects(/does not match/, ...start('qa', '--confirmed-by-user'))
  save(contractPath, contract)
  f.rejects(/requires --confirmed-by-user/, ...start('qa'))
  f.rejects(/requires --contract/, 'qa-start', '--agent', 'qa', '--confirmed-by-user')
  f.rejects(/independent agent/, ...start(' REVIEWER ', '--confirmed-by-user'))
  f.ok(...start('qa', '--confirmed-by-user'))
  f.rejects(/already reviewing/, ...start('qa2', '--confirmed-by-user'))
  f.rejects(/active Spec QA review/, 'audit-start', '--agent', 'qa', '--confirmed-by-user')
  assert.deepEqual(f.state().tasks, delivered)
  const brief = read('brief', '--role', 'qa')
  assert.deepEqual(brief.contract, contract)
  assert.equal(read('qa-status').state, 'running')

  const example = { observed: 'The queue kept the previous value', severity: 'medium', evidence: 'Observed after retry with fixture order A', proof: proven }
  const report = {
    attempt: brief.attempt, delivery: contract.delivery, summary: 'Two confirmed divergences and one integration limitation.', isolation,
    results: contract.scenarios.map(item => ({
      id: item.id, outcome: ['retry', 'cancel'].includes(item.id) ? 'fail' : item.id === 'provider' ? 'limited' : 'pass',
      evidence: item.id === 'provider' ? 'External provider excluded from the test environment.' : 'Checked isolated synthetic records.',
    })),
    findings: [
      { id: 'Q1', title: 'Deduplicate confirmation', expected: 'One confirmation after retry', scenarios: ['retry'], ...example },
      { id: 'Q2', title: 'Release the slot', expected: 'A cancellation frees the slot', scenarios: ['cancel'], ...example },
    ],
  }
  save(reportPath, { ...report, findings: report.findings.slice(1) })
  f.rejects(/Every failed QA scenario/, 'qa-finish', '--report', reportPath)
  assert.equal(read('qa-status').state, 'running')
  save(reportPath, report)
  f.ok('qa-finish', '--report', reportPath)
  const view = read('qa-status')
  assert.equal(view.state, 'ready')
  assert.equal(view.results.find(item => item.id === 'provider').outcome, 'limited')
  assert.deepEqual(f.state().tasks, delivered)
  const propose = (...args) => ['qa-fix-plan', '--attempt', '1', '--test-command', 'node check.cjs', ...args]
  f.rejects(/unique findings/, ...propose('--findings', 'Q1,Q1'))
  f.rejects(/unique findings/, ...propose('--findings', 'Q1,Q99'))
  const fixes = read(...propose('--findings', 'Q2'))
  const sync = ['sync-plan', '--plan', fixesPath, '--propose']
  save(fixesPath, fixes)
  f.ok(...sync, '--dry-run')
  f.rejects(/explicit consent/, ...sync)
  const apply = [...sync, '--complete-qa', '1', '--confirmed-by-user']
  save(fixesPath, { ...fixes, tasks: fixes.tasks.map(item => item.id === 'T3' ? { ...item, requireReview: false } : item) })
  f.rejects(/correction proposal changed/, ...apply)
  save(fixesPath, fixes)
  assert.deepEqual(f.state().tasks, delivered)
  f.ok(...apply)
  assert.equal(f.state().tasks.T3.requireReview, true)
  assert.equal(f.state().tasks.T3.state, 'pending')
  assert.deepEqual(f.state().tasks.T1, delivered.T1)
  assert.deepEqual(f.state().tasks.T2, delivered.T2)
  assert.equal(f.state().plan.phases.at(-1).title, 'QA corrections')
  const applied = read('qa-status')
  assert.equal(applied.state, 'corrections')
  assert.deepEqual(applied.findings.map(item => item.correctionTask), [null, 'T3'])
  f.rejects(/current finished QA review/, ...apply)
  f.ok('sync-plan', '--plan', fixesPath)

  f.rejects(/exact user acceptance/, 'start', 'T3', '--agent', 'fix-executor')
  f.ok('begin-discussion', 'T3')
  const round = f.state().tasks.T3.discussionAttempts.at(-1)
  const discoveryPath = join(f.home, 'qa-correction-discovery.json')
  save(discoveryPath, {
    roundId: round.roundId, nonce: round.nonce,
    research: [{ source: 'QA report', findings: 'Cancellation leaves a slot unavailable.' }],
    coverage: { problem: 'A cancelled reservation still prevents reuse.', affected: 'People trying to reserve the slot.',
      outcome: 'A cancelled slot can be rebooked.', currentBehavior: 'The slot stays occupied.', desiredBehavior: 'The slot is released.',
      rules: 'Cancellation releases a reservation.', exceptions: 'Active reservations remain protected.',
      scope: 'The release of cancelled slots.', acceptance: 'The functional test verifies reuse after cancellation.' },
    questions: [{ question: 'Apply this correction and continue?', answer: 'Yes, correct the cancellation flow.',
      channel: 'chat-fallback', round: 1, roundId: round.roundId, confirmsContract: round.confirmsContract }],
    decisions: [], deferred: [], executionBoundary: { deferredToExecutor: ['T3'], prematureTaskWork: [] },
    closure: 'The correction contract is approved.',
  })
  f.ok('finish-discussion', 'T3', '--context', discoveryPath)
  f.ok('plan-task', 'T3', '--agent', 'fix-planner')
  const taskPlanPath = join(f.home, 'qa-correction-plan.json')
  save(taskPlanPath, { research: [{ source: 'QA finding', findings: 'The review documented the occupied slot.' }],
    decisions: [], steps: ['Release the slot on cancellation and verify rebooking.'], verification: [{ criterion: 'A cancellation frees the slot', check: 1 }],
    openQuestions: [] })
  f.ok('finish-planning', 'T3', '--plan', taskPlanPath)
  f.ok('authorize', '--scope', 'tasks:T3', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'fix-executor')
  f.rejects(/independent|different/, 'review', 'T3', '--agent', 'fix-executor')
  f.ok('review', 'T3', '--agent', 'fix-reviewer')
  f.ok('validate', 'T3', '--ok', '--cwd', f.project, '--evidence', 'The released slot can be booked again.')
  f.ok('done', 'T3')
  assert.ok(Object.values(f.state().tasks).every(task => task.state === 'done'))
  assert.equal(read('qa-status').findings[1].correctionTask, 'T3')

  f.ok('qa-propose', '--environment', 'Isolated fixture', '--out', join(f.home, 'new-qa-contract.json'))
  f.ok('qa-start', '--agent', 'qa', '--contract', join(f.home, 'new-qa-contract.json'), '--confirmed-by-user')
  f.rejects(/requires --confirmed-by-user/, 'qa-cancel', '--reason', 'Fixture review ended')
  f.ok('qa-cancel', '--reason', 'Fixture review ended', '--confirmed-by-user')
  assert.equal(f.state().qaReview.attempts.at(-1).cancellation.confirmedByUser, true)
})

test('as skills das entidades Spec só ensinam comandos e opções que o motor aceita', async () => {
  const { engineGeneralHelp, parseEngineArgs } = await import('../scripts/engine-args.mjs')
  // A skill orienta o agente: um comando ou uma opção inexistente faria o fluxo falhar na hora de executar.
  const known = new Set(engineGeneralHelp().map(item => item.command))
  const seen = []
  // Um comando de registro incompleto é recusado pelo motor, e o leitor de opções não acusa a falta de uma obrigatória.
  const required = {
    'audit-start': ['contract', 'agent', 'environment', 'confirmed-by-user'],
    'audit-skip': ['reason', 'confirmed-by-user'],
    'audit-accept': ['reason', 'confirmed-by-user'],
    'qa-start': ['contract', 'agent', 'confirmed-by-user'],
    'qa-finish': ['report'],
    'finding-resolve': ['role', 'attempt', 'finding', 'decision', 'confirmed-by-user'],
    'sync-plan': ['plan'],
  }
  for (const name of ['spec-qa', 'spec-security']) {
    const text = readFileSync(new URL(`../references/${name}/SKILL.md`, import.meta.url), 'utf8')
    for (const [, span] of text.matchAll(/`([a-z][a-z-]+(?: [^`]*)?)`/g)) {
      const [command, ...rest] = span.replace(/<[^>]*>/g, 'value').match(/"[^"]*"|\S+/g)
      if (!known.has(command)) continue
      seen.push(command)
      // Menções sem nenhuma opção citam o comando; com opções, ele é ensinado para ser executado.
      if (rest.some(token => token.startsWith('--')))
        assert.deepEqual((required[command] ?? []).filter(option => !rest.includes('--' + option)), [], `${name}: ${span}`)
      assert.doesNotThrow(() => parseEngineArgs(command, rest.map(token => token.replace(/^"|"$/g, ''))), `${name}: ${span}`)
    }
  }
  for (const command of ['qa-propose', 'qa-start', 'qa-finish', 'qa-cancel', 'qa-fix-plan', 'audit-propose', 'audit-start', 'audit-fix-plan', 'audit-skip', 'audit-accept', 'sync-plan'])
    assert.ok(seen.includes(command), `as skills Spec descrevem ${command}`)
})

test('a demonstração de QA e segurança termina com os dois relatórios registrados', t => {
  const temporary = mkdtempSync(join(tmpdir(), 'prumo-seed-test-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  // Sem --dashboard, o exemplo cria tudo na pasta temporária e não toca no armazenamento do usuário.
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../examples/qa-security/seed.mjs', import.meta.url))],
    { env: { ...process.env, HOME: temporary, USERPROFILE: temporary, TMPDIR: temporary, TEMP: temporary, TMP: temporary }, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /Demonstração concluída/)
})

test('o relatório de exemplo da skill Spec QA passa pela mesma validação do qa-finish', async () => {
  const { finishQaReview } = await import('../scripts/qa-review.mjs')
  // O exemplo é copiado por agentes; se o motor o recusasse, a revisão terminaria sem relatório.
  const text = readFileSync(new URL('../references/spec-qa/SKILL.md', import.meta.url), 'utf8')
  const report = JSON.parse(text.match(/```json\n([\s\S]*?)```/)[1])
  const state = { qaReview: { attempts: [{ n: 1, contract: { partial: true, delivery: report.delivery, scenarios: report.results.map(({ id }) => ({ id })) } }] } }
  const attempt = finishQaReview(state, report, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(attempt.report.results.map(item => item.outcome), ['fail', 'limited'])
  assert.deepEqual(attempt.report.findings.map(item => item.scenarios), [['reservation-retry']])
})

test('todo prompt de correção copiado do painel começa com o marcador que a skill do Prumo reconhece', () => {
  // O marcador faz o chat principal acionar o Prumo; prompt e skill precisam usar o mesmo texto.
  const messages = JSON.parse(readFileSync(new URL('../scripts/messages.json', import.meta.url), 'utf8'))
  const prompts = Object.keys(messages).filter(key => key.includes('In Prumo run {0}'))
  assert.equal(prompts.length, 6)
  for (const key of prompts) {
    assert.match(key, /^Prumo · Spec (QA|Security) · (settle doubts · run \{0\}|start review · run \{0\}|start audit · run \{0\}|corrections · run \{0\} · phase \{1\})\n/)
    assert.match(messages[key], /^Prumo · Spec (QA|Segurança) · (resolver dúvidas · execução \{0\}|iniciar revisão · execução \{0\}|iniciar auditoria · execução \{0\}|correções · execução \{0\} · fase \{1\})\n/)
  }
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
  assert.match(skill.split('---')[1], /starts with "Prumo ·"/)
  assert.match(skill, /\| Message starting with `Prumo ·` \|/)
})
