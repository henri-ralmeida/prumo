import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture } from './fixtures/approved-graph.mjs'
import { captureDelivery, readingLimitMessage } from '../scripts/delivery-evidence.mjs'

// A leitura de evidência da entrega tem limites fixos; quem planeja precisa saber, antes da discussão,
// qual tarefa passa do limite, quanto foi lido e o que fazer, em vez de descobrir só no start.
const largeText = ('x'.repeat(99) + '\n').repeat(9216)

test('touches com mais texto que o limite de leitura avisam no init e no sync-plan e o start explica em pt-BR', t => {
  const f = fixture(t, { git: true, lang: 'pt-BR', tasks: [{ id: 'T1', touches: ['src/'] }] })
  mkdirSync(join(f.project, 'src'))
  for (let index = 0; index < 10; index++) writeFileSync(join(f.project, 'src', `g${index}.txt`), largeText)
  f.gitCommand('add', 'src'); f.gitCommand('commit', '-m', 'Textos aprovados')
  const expected = /T1[\s\S]*8[,.]\d MiB[\s\S]*limite de leitura de 8 MiB[\s\S]*touches/
  const dryRun = f.ok('sync-plan', '--plan', f.source, '--dry-run')
  assert.match(dryRun, expected)
  assert.doesNotMatch(dryRun, /Evidence reading limit/)
  const init = f.cli('init', '--plan', f.source, '--cwd', f.project, '--force')
  assert.match(init.stdout + init.stderr, expected)
  f.skipTaskPlan()
  const refused = f.rejects(expected, 'start', 'T1', '--agent', 'executor')
  assert.doesNotMatch(refused, /Evidence reading limit/)
  assert.equal(f.state().tasks.T1.state, 'pending')
})

test('touches dentro do limite de leitura seguem sem aviso e o start captura a entrega', t => {
  const f = fixture(t, { git: true, lang: 'pt-BR', tasks: [{ id: 'T1', touches: ['src/'] }] })
  mkdirSync(join(f.project, 'src'))
  for (let index = 0; index < 7; index++) writeFileSync(join(f.project, 'src', `g${index}.txt`), largeText)
  f.gitCommand('add', 'src'); f.gitCommand('commit', '-m', 'Textos aprovados')
  assert.doesNotMatch(f.ok('sync-plan', '--plan', f.source, '--dry-run'), /limite de/)
  f.skipTaskPlan(); f.ok('start', 'T1', '--agent', 'executor')
  assert.equal(Object.keys(f.state().tasks.T1.attempts.at(-1).deliveryBaseline.files).length, 7)
})

test('limites de arquivo de texto e de varredura sem Git informam tarefa, contagem, limite e orientação', t => {
  const f = fixture(t, { tasks: [{ id: 'T1', touches: ['big/', 'tree/'] }] })
  mkdirSync(join(f.project, 'big'))
  writeFileSync(join(f.project, 'big', 'texto.txt'), largeText + largeText)
  let error
  try { captureDelivery({ id: 'T1', touches: ['big/'] }, f.project) } catch (caught) { error = caught }
  assert.match(readingLimitMessage('T1', error), /T1.*big\/texto\.txt.*1\.8 MiB.*1 MiB.*touches/)
  mkdirSync(join(f.project, 'tree'))
  for (let index = 0; index < 4100; index++) writeFileSync(join(f.project, 'tree', `f${index}.txt`), '')
  try { captureDelivery({ id: 'T1', touches: ['tree/'] }, f.project) } catch (caught) { error = caught }
  assert.match(error.message, /Delivery traversal exceeds reading limit/)
  assert.match(readingLimitMessage('T1', error), /T1.*4097.*4096.*touches/)
  const other = new Error('Evidence link refused: big/texto.txt')
  assert.equal(readingLimitMessage('T1', other), other.message)
  // Outras falhas do contrato continuam com a recusa própria, sem aviso de limite de leitura.
  f.plan.tasks[0].touches = ['big/']; f.plan.tasks[0].deliveries = ['outro/a.txt']; f.writePlan()
  const invalid = f.rejects(/Deliveries must be inside approved touches/, 'init', '--plan', f.source, '--cwd', f.project, '--force')
  assert.doesNotMatch(invalid, /above the reading limit/)
})

// Repositórios Git aninhados sob os touches consomem o mesmo orçamento de leitura da entrega;
// passar dele precisa gerar o mesmo aviso traduzido no sync-plan e a mesma recusa explicada no start.
test('repositório aninhado acima do limite de leitura avisa no sync-plan e o start explica em pt-BR', t => {
  const f = fixture(t, { git: true, lang: 'pt-BR', tasks: [{ id: 'T1', touches: ['vendor/'] }] })
  const nested = join(f.project, 'vendor', 'lib'); mkdirSync(nested, { recursive: true })
  assert.equal(spawnSync('git', ['-C', nested, 'init', '-q']).status, 0)
  for (let index = 0; index < 10; index++) writeFileSync(join(nested, `u${index}.txt`), largeText)
  const expected = /T1[\s\S]*8[,.]\d MiB[\s\S]*vendor\/lib\/u\d\.txt[\s\S]*limite de leitura de 8 MiB[\s\S]*touches/
  const dryRun = f.ok('sync-plan', '--plan', f.source, '--dry-run')
  assert.match(dryRun, expected)
  f.skipTaskPlan()
  const refused = f.rejects(expected, 'start', 'T1', '--agent', 'executor')
  assert.doesNotMatch(refused, /Evidence reading limit/)
  assert.equal(f.state().tasks.T1.state, 'pending')
})

test('repositório aninhado informa o limite por arquivo e o limite das diferenças preparadas', t => {
  const f = fixture(t, { git: true, tasks: [{ id: 'T1', touches: ['big/', 'staged/'] }] })
  const big = join(f.project, 'big', 'repo'); mkdirSync(big, { recursive: true })
  assert.equal(spawnSync('git', ['-C', big, 'init', '-q']).status, 0)
  writeFileSync(join(big, 'texto.txt'), largeText + largeText)
  let error
  try { captureDelivery({ id: 'T1', touches: ['big/'] }, f.project) } catch (caught) { error = caught }
  assert.equal(error.message, 'Evidence reading limit: big/repo/texto.txt')
  assert.match(readingLimitMessage('T1', error), /T1.*big\/repo\/texto\.txt.*1\.8 MiB.*1 MiB.*touches/)
  const staged = join(f.project, 'staged', 'repo'); mkdirSync(staged, { recursive: true })
  assert.equal(spawnSync('git', ['-C', staged, 'init', '-q']).status, 0)
  // Cada diferença fica abaixo do limite sozinha; a soma das preparadas com as do diretório de trabalho passa dele.
  for (let index = 0; index < 6; index++) writeFileSync(join(staged, `s${index}.txt`), largeText)
  assert.equal(spawnSync('git', ['-C', staged, 'add', '.']).status, 0)
  for (let index = 0; index < 4; index++) writeFileSync(join(staged, `s${index}.txt`), '')
  try { captureDelivery({ id: 'T1', touches: ['staged/'] }, f.project) } catch (caught) { error = caught }
  assert.equal(error.message, 'Evidence reading limit: staged/repo')
  assert.match(readingLimitMessage('T1', error), /T1.*8\.\d MiB.*staged\/repo.*8 MiB.*touches/)
})

// O aviso só precisa de tamanhos: ler o conteúdo de cada touch a cada sync-plan segurava a trava da execução por
// dezenas de segundos e recusava os outros comandos.
test('o aviso de limite não lê o conteúdo de touches que cabem no limite e ignora tarefas encerradas', t => {
  const f = fixture(t, { git: true, tasks: [{ id: 'T1', touches: ['src/'] }, { id: 'T2', deps: ['T1'], touches: ['src/'] }] })
  mkdirSync(join(f.project, 'src'))
  writeFileSync(join(f.project, 'src', 'pequeno.txt'), 'texto\n')
  f.gitCommand('add', 'src'); f.gitCommand('commit', '-m', 'Texto pequeno')
  const opened = join(f.home, 'abertos.txt'), preload = join(f.home, 'observar.cjs')
  writeFileSync(preload, `const fs = require('fs'), open = fs.openSync
fs.openSync = (path, ...rest) => { if (String(path).includes('pequeno.txt')) fs.appendFileSync(${JSON.stringify(opened)}, 'x'); return open(path, ...rest) }
require('module').syncBuiltinESMExports()`)
  const previous = process.env.NODE_OPTIONS
  t.after(() => { if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous })
  process.env.NODE_OPTIONS = `--require ${JSON.stringify(preload.replaceAll('\\', '/'))}`
  f.ok('sync-plan', '--plan', f.source)
  assert.equal(existsSync(opened), false, 'nenhum arquivo dentro do limite é aberto só para avisar')

  for (let index = 0; index < 10; index++) writeFileSync(join(f.project, 'src', `g${index}.txt`), largeText)
  const warning = /T1[\s\S]*above the reading limit of 8 MiB[\s\S]*T2[\s\S]*above the reading limit of 8 MiB/
  assert.match(f.ok('sync-plan', '--plan', f.source, '--dry-run'), warning)
  const state = f.state(); state.tasks.T1.state = 'done'; f.importState(state)
  const output = f.ok('sync-plan', '--plan', f.source, '--dry-run')
  assert.doesNotMatch(output, /T1[^\n]*reading limit/)
  assert.match(output, /T2[^\n]*reading limit of 8 MiB/)
})

test('binários grandes continuam sem aviso e um texto acima do limite por arquivo continua avisando', t => {
  const f = fixture(t, { git: true, tasks: [{ id: 'T1', touches: ['src/'] }] })
  mkdirSync(join(f.project, 'src'))
  for (let index = 0; index < 10; index++) writeFileSync(join(f.project, 'src', `b${index}.bin`), Buffer.alloc(950000))
  writeFileSync(join(f.project, 'src', 'grande.bin'), Buffer.alloc(2 * 1024 * 1024))
  assert.doesNotMatch(f.ok('sync-plan', '--plan', f.source, '--dry-run'), /reading limit/)
  writeFileSync(join(f.project, 'src', 'um.txt'), largeText + largeText)
  assert.match(f.ok('sync-plan', '--plan', f.source, '--dry-run'), /T1[^\n]*um\.txt[^\n]*per-file reading limit of 1 MiB/)
})
