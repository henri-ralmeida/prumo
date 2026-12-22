import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture } from './fixtures/approved-graph.mjs'
import { captureBaseline, changedTouches } from '../scripts/delivery-evidence.mjs'

// Um touch conta como entrega quando mudou em qualquer tentativa da mesma correção, inclusive em repositório
// aninhado; sem mudança alguma ele continua não contando.
function project(t) {
  const f = fixture(t, { git: true })
  mkdirSync(join(f.project, 'src'))
  writeFileSync(join(f.project, 'src', 'a.txt'), 'um\n')
  return f
}

test('a mudança da primeira tentativa continua sendo entrega na tentativa de correção', t => {
  const f = project(t), task = { id: 'T1', touches: ['src/'] }
  const first = captureBaseline(task, f.project)
  writeFileSync(join(f.project, 'src', 'a.txt'), 'dois\n')
  const second = captureBaseline(task, f.project)
  task.attempts = [{ n: 1, deliveryBaseline: first, result: 'failed' }, { n: 2, deliveryBaseline: second, correctionOf: 1 }]
  assert.deepEqual(changedTouches(task, f.project), ['src/'])
  delete task.attempts[1].correctionOf
  assert.deepEqual(changedTouches(task, f.project), [], 'tentativa que não corrige outra mede só o próprio trabalho')
})

test('a mudança em repositório aninhado conta como entrega do touch', t => {
  const f = project(t), task = { id: 'T1', touches: ['sub/'] }
  const nested = join(f.project, 'sub')
  mkdirSync(nested)
  const git = (...args) => { const r = spawnSync('git', ['-C', nested, ...args], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr) }
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(nested, 'b.txt'), 'um\n'); git('add', '.'); git('commit', '-m', 'Base')
  task.attempts = [{ n: 1, deliveryBaseline: captureBaseline(task, f.project) }]
  assert.deepEqual(changedTouches(task, f.project), [])
  writeFileSync(join(nested, 'b.txt'), 'dois\n')
  assert.deepEqual(changedTouches(task, f.project), ['sub/'])
})

test('touch acrescentado entre tentativas não conta como entrega sem mudança desde que passou a ser medido', t => {
  const f = project(t), task = { id: 'T1', touches: ['src/'] }
  mkdirSync(join(f.project, 'docs')); writeFileSync(join(f.project, 'docs', 'guia.txt'), 'um\n')
  const first = captureBaseline(task, f.project)
  task.touches = ['src/', 'docs/']
  task.attempts = [{ n: 1, deliveryBaseline: first, result: 'failed' }, { n: 2, deliveryBaseline: captureBaseline(task, f.project), correctionOf: 1 }]
  assert.deepEqual(changedTouches(task, f.project), [])
  writeFileSync(join(f.project, 'docs', 'guia.txt'), 'dois\n')
  assert.deepEqual(changedTouches(task, f.project), ['docs/'])
  // Tentativa gravada sem os touches medidos não prova o que cobria.
  delete first.touches; writeFileSync(join(f.project, 'src', 'a.txt'), 'dois\n')
  task.attempts[1].deliveryBaseline = captureBaseline(task, f.project)
  assert.deepEqual(changedTouches(task, f.project), [])
})
