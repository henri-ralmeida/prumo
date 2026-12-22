import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixtures/approved-graph.mjs'
import { inconclusive, isolation, proven } from './fixtures/investigation.mjs'

// Uma dúvida segura as correções mesmo no relatório antecipado, então quem encerra precisa ser avisado das duas coisas.
for (const [name, proofs, locked] of [['com dúvida', [proven, inconclusive], true], ['sem dúvida', [proven], false]])
  test(`qa-finish antecipado ${name} avisa as tarefas abertas${locked ? ' e as correções travadas' : ' sem falar em correções travadas'}`, t => {
    const f = fixture(t, { tasks: [{ id: 'T1' }, { id: 'T2', deps: ['T1'] }] })
    const path = file => join(f.home, file)
    f.skipTaskPlan()
    f.ok('start', 'T1', '--agent', 'builder'); f.ok('review', 'T1', '--agent', 'reviewer')
    f.ok('validate', 'T1', '--ok', '--evidence', 'ok', '--summary', 'ok', '--cwd', f.project)
    f.ok('done', 'T1')
    f.ok('qa-propose', '--environment', 'Isolated fixture', '--allow-in-progress', '--out', path('contract.json'))
    f.ok('qa-start', '--contract', path('contract.json'), '--agent', 'qa', '--confirmed-by-user')
    const contract = JSON.parse(readFileSync(path('contract.json'), 'utf8'))
    writeFileSync(path('report.json'), JSON.stringify({
      attempt: 1, delivery: contract.delivery, summary: 'Divergences recorded.', isolation,
      results: contract.scenarios.map(item => ({ id: item.id, outcome: 'fail', evidence: 'Synthetic order checked.' })),
      findings: proofs.map((proof, index) => ({ id: 'Q' + (index + 1), title: 'Correct the order', expected: 'One confirmation', observed: 'Two confirmations',
        severity: 'medium', evidence: 'Synthetic order', scenarios: contract.scenarios.map(item => item.id), proof })),
    }))
    const output = f.ok('qa-finish', '--report', path('report.json'))
    assert.match(output, /Still open: T2/)
    if (locked) assert.match(output, /Corrections are locked[\s\S]*Q2/)
    else assert.doesNotMatch(output, /Corrections are locked/)
  })
