import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, parse, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { planInstall, applyInstall } from '../lib/install.mjs'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const engine = join(source, 'scripts/engine.mjs'), cli = join(source, 'bin/prumo.mjs')
const commands = ['init', 'migrate', 'sync-plan', 'status', 'ready', 'graph', 'runs', 'show-contract', 'show-check', 'authorize',
  'begin-phase-discussion', 'skip-phase-discussion', 'finish-phase-discussion', 'plan-phase', 'skip-phase-planning', 'finish-phase-planning',
  'begin-discussion', 'skip-discussion', 'finish-discussion', 'plan-task', 'skip-planning', 'finish-planning', 'start', 'progress',
  'review', 'review-progress', 'refresh-contract', 'validate', 'done', 'fail', 'retry', 'block', 'unblock', 'skip', 'note']

function fixture(t) {
  const base = realpathSync(tmpdir())
  const home = mkdtempSync(join(base, 'prumo-command-tests-')), root = join(home, 'workspace')
  mkdirSync(root)
  t.after(() => {
    assert.equal(dirname(home), base)
    assert.ok(home.startsWith(join(base, 'prumo-command-tests-')))
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const env = { ...process.env, HOME: home, USERPROFILE: home, PRUMO_HOME: home, PRUMO_ROOT: root,
    GRAPH_ROOT: root, GRAPH_FOREMAN_HOME: home, PRUMO_LANG: 'en', CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), DSH_HOME: join(home, '.dsh'),
    GROK_HOME: join(home, '.grok'), OPENCODE_CONFIG_DIR: join(home, '.opencode'), XDG_CONFIG_HOME: join(home, '.config') }
  const run = (script, ...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { env, cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true })
    assert.ifError(r.error)
    return { ...r, output: r.stdout + r.stderr }
  }
  const command = (...args) => run(engine, ...args)
  const ok = (...args) => { const r = command(...args); assert.equal(r.status, 0, r.output); return r }
  const graphDir = join(root, '.specs/graph'), statePath = join(graphDir, 'example/state.json')
  const planPath = join(root, 'plan.json')
  writeFileSync(join(root, 'behavior.cjs'), "require('node:assert/strict').equal(2 + 2, 4); console.log('Comportamento verificado');\n")
  const plan = { name: 'Contrato dos comandos', planningMode: 'task', tasks: [{ id: 'T1', title: 'Verificar comportamento',
    validation: [{ kind: 'functional', run: 'node behavior.cjs', expect: 'A regra aprovada passa' }] }] }
  writeFileSync(planPath, JSON.stringify(plan))
  const init = () => ok('init', '--plan', planPath, '--run', 'example')
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const snapshot = () => [readFileSync(statePath, 'utf8'), readFileSync(join(graphDir, 'example/events.ndjson'), 'utf8'), readFileSync(join(graphDir, 'CURRENT'), 'utf8')]
  const prepare = () => {
    ok('authorize', '--scope', 'run', '--confirmed-by-user')
    ok('skip-discussion', 'T1', '--reason', 'Contrato já confirmado', '--confirmed-by-user')
    ok('plan-task', 'T1', '--agent', 'planner')
    const artifact = join(root, 'task-plan.json')
    writeFileSync(artifact, JSON.stringify({ research: [{ source: planPath, findings: 'Regra aprovada inspecionada' }], decisions: [],
      steps: ['Verificar a regra', 'Entregar o resultado'], verification: [{ criterion: 'Resultado aprovado', check: 1 }], openQuestions: [] }))
    ok('finish-planning', 'T1', '--plan', artifact)
  }
  return { home, root, env, run, command, ok, init, prepare, state, snapshot, plan, planPath, graphDir, statePath }
}

for (const lang of ['en', 'pt-BR']) test(`seleção de workspace explica --run e as opções disponíveis em ${lang}`, t => {
  const f = fixture(t); f.init()
  const outside = parse(f.home).root
  mkdirSync(join(f.home, 'second', '.specs', 'graph'), { recursive: true })
  mkdirSync(join(f.home, 'not-a-workspace'))
  const missingRoot = { ...f.env, PRUMO_ROOT: '', GRAPH_ROOT: '', PRUMO_LANG: lang }
  const before = f.snapshot()
  const missing = spawnSync(process.execPath, [engine, 'show-contract', 'T1', '--full', '--run', 'example'], {
    env: missingRoot, cwd: outside, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /PRUMO_ROOT/)
  assert.match(missing.stderr, /PRUMO_HOME/)
  assert.match(missing.stderr, /--run/)
  assert.match(missing.stderr, /workspace/)
  assert.match(missing.stderr, /second/)
  assert.match(missing.stderr, lang === 'en' ? /Available workspaces:/ : /Workspaces disponíveis:/)
  assert.doesNotMatch(missing.stderr, /not-a-workspace/)
  assert.deepEqual(f.snapshot(), before)
  const selected = spawnSync(process.execPath, [engine, 'show-contract', 'T1', '--full', '--run', 'example'], {
    env: { ...missingRoot, PRUMO_ROOT: f.root }, cwd: outside, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(selected.status, 0, selected.stderr)
  assert.equal(JSON.parse(selected.stdout).task, 'T1')
  mkdirSync(join(f.home, '.local', 'share', 'prumo', 'default-workspace', '.specs', 'graph'), { recursive: true })
  const defaultHome = spawnSync(process.execPath, [engine, 'show-contract', 'T1', '--run', 'example'], {
    env: { ...missingRoot, PRUMO_HOME: '' }, cwd: outside, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(defaultHome.status, 1, defaultHome.stderr)
  assert.match(defaultHome.stderr, /default-workspace/)
  assert.doesNotMatch(defaultHome.stderr, /second/)
})

for (const lang of ['en', 'pt-BR']) test(`skip informa o efeito nas dependências sem liberar outras etapas em ${lang}`, t => {
  const f = fixture(t), base = f.plan.tasks[0]
  f.plan.tasks = [
    { ...base, id: 'T1' }, { ...base, id: 'T2' },
    { ...base, id: 'T3', deps: ['T1'] }, { ...base, id: 'T4', deps: ['T1', 'T2'] },
    { ...base, id: 'T5', deps: ['T1'] }, { ...base, id: 'T6', deps: ['T1'] },
  ]
  writeFileSync(f.planPath, JSON.stringify(f.plan)); f.init()
  const legacy = f.state(); legacy.tasks.T6.state = 'done'; writeFileSync(f.statePath, JSON.stringify(legacy))
  const terminal = f.ok('skip', 'T5', '--reason', 'Entrega dispensada', '--lang', lang)
  assert.doesNotMatch(terminal.output, /dependents:|dependentes:/i)
  const result = f.ok('skip', 'T1', '--reason', 'Regra dispensada', '--lang', lang)
  assert.match(result.output, lang === 'en' ? /T3.*dependencies satisfied/ : /T3.*dependências satisfeitas/)
  assert.match(result.output, lang === 'en' ? /T4.*waiting on dependencies.*T2/ : /T4.*aguarda dependências.*T2/)
  assert.match(result.output, lang === 'en' ? /T5.*already skipped/ : /T5.*já está pulada/)
  assert.match(result.output, lang === 'en' ? /T6.*already completed/ : /T6.*já está concluída/)
  assert.equal(f.state().tasks.T3.state, 'pending')
  assert.equal(f.state().tasks.T4.state, 'pending')
  assert.equal(f.state().tasks.T5.state, 'skipped')
  const other = f.ok('skip', 'T2', '--reason', 'Outro pré-requisito dispensado', '--lang', lang)
  assert.match(other.output, lang === 'en' ? /T4.*dependencies satisfied/ : /T4.*dependências satisfeitas/)
})

for (const lang of ['en', 'pt-BR']) test(`sync identifica fonte e campo de contrato preservado em ${lang}`, t => {
  const f = fixture(t), base = f.plan.tasks[0]
  f.plan.tasks = [{ ...base, id: 'T1' }, { ...base, id: 'T2' }]
  writeFileSync(f.planPath, JSON.stringify(f.plan)); f.init()
  f.ok('skip', 'T1', '--reason', 'Entrega dispensada')
  f.plan.tasks[0].deps = ['T2']
  const candidate = join(f.root, 'candidate.json')
  writeFileSync(candidate, JSON.stringify(f.plan))
  const before = f.snapshot()
  const preview = f.ok('sync-plan', '--plan', candidate, '--dry-run', '--lang', lang)
  assert.ok(preview.output.includes(JSON.stringify(f.planPath)), preview.output)
  assert.ok(preview.output.includes(JSON.stringify(candidate)), preview.output)
  assert.match(preview.output, /T1.*deps/)
  assert.deepEqual(f.snapshot(), before)
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const refused = f.ok('sync-plan', '--propose', '--lang', lang)
  assert.ok(refused.output.includes(JSON.stringify(f.planPath)), refused.output)
  assert.match(refused.output, /T1.*deps/)
  assert.equal(f.state().tasks.T1.state, 'skipped')
  assert.deepEqual(f.state().tasks.T1.deps, [])
  const legacy = f.state()
  delete legacy.plan.source
  writeFileSync(f.statePath, JSON.stringify(legacy))
  const legacyBefore = f.snapshot()
  const legacyPreview = f.ok('sync-plan', '--plan', candidate, '--dry-run', '--lang', lang)
  assert.match(legacyPreview.output, /"-"/)
  assert.ok(legacyPreview.output.includes(JSON.stringify(candidate)), legacyPreview.output)
  assert.deepEqual(f.snapshot(), legacyBefore)
})

for (const lang of ['en', 'pt-BR']) test(`erro de espaço na gravação preserva o estado e orienta a retomada em ${lang}`, t => {
  const f = fixture(t); f.init()
  const preload = join(f.root, 'disk-full.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...args) => {
  if (String(file).startsWith(${JSON.stringify(f.statePath)} + '.') && String(file).endsWith('.tmp')) {
    write(file, '{"partial":');
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  }
  return write(file, ...args);
};`)
  const before = f.snapshot()
  const failed = spawnSync(process.execPath, [engine, 'note', 'T1', '--text', 'Resultado registrado', '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space/ : /Espaço em disco insuficiente/)
  assert.ok(failed.stderr.includes(JSON.stringify(f.statePath)), failed.stderr)
  assert.deepEqual(f.snapshot(), before)
  f.ok('note', 'T1', '--text', 'Resultado registrado')
  assert.equal(f.state().tasks.T1.notes.at(-1).text, 'Resultado registrado')
})

for (const lang of ['en', 'pt-BR']) test(`sync-plan sem espaço em disco orienta a retomada e preserva estado e cópia anterior em ${lang}`, t => {
  // A cópia de segurança do sync-plan também é gravada por inteiro ou não é gravada: sem espaço, a cópia anterior,
  // o estado e o plano continuam intactos e a pessoa recebe o aviso traduzido para liberar espaço e repetir.
  const f = fixture(t); f.init()
  const candidate = join(f.root, 'candidate.json'), backup = join(dirname(f.statePath), 'state.pre-sync.json')
  writeFileSync(candidate, JSON.stringify({ ...f.plan, tasks: [{ ...f.plan.tasks[0], title: 'Verificar comportamento revisado' }] }))
  f.ok('sync-plan', '--plan', candidate)
  const previousBackup = readFileSync(backup, 'utf8')
  writeFileSync(candidate, JSON.stringify({ ...f.plan, tasks: [{ ...f.plan.tasks[0], title: 'Verificar comportamento final' }] }))
  const preload = join(f.root, 'disk-full-sync.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...args) => {
  if (String(file).startsWith(${JSON.stringify(backup)} + '.') && String(file).endsWith('.tmp')) {
    write(file, '{"partial":');
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  }
  return write(file, ...args);
};`)
  const before = [...f.snapshot(), readFileSync(candidate, 'utf8')]
  const failed = spawnSync(process.execPath, [engine, 'sync-plan', '--plan', candidate, '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space/ : /Espaço em disco insuficiente/)
  assert.ok(failed.stderr.includes(JSON.stringify(backup)), failed.stderr)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  assert.deepEqual([...f.snapshot(), readFileSync(candidate, 'utf8')], before)
  assert.equal(readFileSync(backup, 'utf8'), previousBackup)
  assert.deepEqual(readdirSync(dirname(f.statePath)).filter(name => name.endsWith('.tmp')), [])
  f.ok('sync-plan', '--plan', candidate)
  assert.equal(f.state().tasks.T1.title, 'Verificar comportamento final')
  assert.equal(readFileSync(backup, 'utf8'), before[0])
})

for (const lang of ['en', 'pt-BR']) test(`migração sem espaço em disco orienta a retomada e refaz a cópia truncada em ${lang}`, t => {
  // A cópia anterior à migração é a forma de recuperar o estado; sem espaço, a migração para com o aviso traduzido e
  // preserva estado e eventos. Uma cópia truncada deixada por uma falha antiga é refeita na próxima migração.
  const f = fixture(t); f.init()
  const legacy = f.state(); legacy.schemaVersion = 0
  writeFileSync(f.statePath, JSON.stringify(legacy, null, 2))
  const backup = join(dirname(f.statePath), 'state.pre-migrate-v1.json')
  const preload = join(f.root, 'disk-full-migration.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync, copy = fs.copyFileSync;
const full = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
fs.copyFileSync = (from, to, ...args) => {
  if (String(to) === ${JSON.stringify(backup)}) { write(to, ''); throw full(); }
  return copy(from, to, ...args);
};
fs.writeFileSync = (file, ...args) => {
  if (String(file).startsWith(${JSON.stringify(backup)} + '.') && String(file).endsWith('.tmp')) { write(file, '{"partial":'); throw full(); }
  return write(file, ...args);
};
syncBuiltinESMExports();`)
  const before = f.snapshot()
  const failed = spawnSync(process.execPath, [engine, 'migrate', '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space/ : /Espaço em disco insuficiente/)
  assert.ok(failed.stderr.includes(JSON.stringify(backup)), failed.stderr)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(existsSync(backup), false)
  assert.deepEqual(readdirSync(dirname(f.statePath)).filter(name => name.endsWith('.tmp')), [])
  // Cópia truncada por uma falha de uma versão anterior: a migração seguinte a refaz com o estado anterior.
  writeFileSync(backup, '')
  f.ok('migrate')
  assert.equal(readFileSync(backup, 'utf8'), before[0])
  assert.equal(f.state().schemaVersion, 1)
})

for (const lang of ['en', 'pt-BR']) test(`registro de evento sem espaço em disco não deixa linha parcial e orienta em ${lang}`, t => {
  // Sem espaço, o evento não entra pela metade no histórico; a pessoa recebe o aviso traduzido e o histórico segue legível.
  const f = fixture(t); f.init()
  const events = join(dirname(f.statePath), 'events.ndjson')
  const preload = join(f.root, 'disk-full-events.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const append = fs.appendFileSync, writeSync = fs.writeSync;
const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const target = data => String(data).includes('"type":"task_note"');
fs.appendFileSync = (file, data, ...args) => {
  if (target(data)) { append(file, '{"partial":'); throw full(); }
  return append(file, data, ...args);
};
fs.writeSync = (fd, data, ...args) => {
  if (target(data)) { writeSync(fd, Buffer.from('{"partial":'), 0, 11, args[2]); throw full(); }
  return writeSync(fd, data, ...args);
};
syncBuiltinESMExports();`)
  const eventsBefore = readFileSync(events, 'utf8')
  const failed = spawnSync(process.execPath, [engine, 'note', 'T1', '--text', 'Resultado registrado', '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space; the event was not recorded/ : /Espaço em disco insuficiente; o evento não foi registrado/)
  assert.ok(failed.stderr.includes(JSON.stringify(events)), failed.stderr)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  assert.equal(readFileSync(events, 'utf8'), eventsBefore)
  f.ok('note', 'T1', '--text', 'Registro seguinte')
  assert.ok(readFileSync(events, 'utf8').trim().split('\n').every(line => JSON.parse(line)))
})

// Executa o motor com um preload que simula disco cheio em uma gravação específica.
function withPreload(f, name, code, args, lang) {
  const preload = join(f.root, name)
  // Como no Node real, o erro de escrita por falta de espaço não informa o caminho do arquivo.
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
${code}
syncBuiltinESMExports();`)
  return spawnSync(process.execPath, [engine, ...args, '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
}

for (const lang of ['en', 'pt-BR']) test(`registro de evento com escrita parcial sem erro grava a linha inteira em ${lang}`, t => {
  // Em Linux e macOS uma escrita pode gravar só parte dos bytes sem erro; o evento continua inteiro no histórico.
  const f = fixture(t); f.init()
  const events = join(dirname(f.statePath), 'events.ndjson')
  const result = withPreload(f, 'short-write.mjs', `const writeSync = fs.writeSync; let short = true;
fs.writeSync = (fd, data, ...args) => {
  if (short && String(data).includes('"type":"task_note"')) {
    // Grava só os primeiros bytes e informa isso, sem erro, como faz uma escrita parcial real.
    short = false;
    const bytes = Buffer.isBuffer(data) ? data.subarray(args[0], args[0] + 7) : Buffer.from(data).subarray(0, 7);
    return writeSync(fd, bytes, 0, bytes.length, Buffer.isBuffer(data) ? args[2] : args[0]);
  }
  return writeSync(fd, data, ...args);
};`, ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(result.status, 0, result.stderr)
  const last = JSON.parse(readFileSync(events, 'utf8').trim().split('\n').at(-1))
  assert.equal(last.type, 'task_note')
  assert.ok(readFileSync(events, 'utf8').trim().split('\n').every(line => JSON.parse(line)))
})

for (const lang of ['en', 'pt-BR']) test(`registro de evento sem espaço e sem conseguir truncar preserva o aviso e isola o resto parcial em ${lang}`, t => {
  // Se a restauração do tamanho anterior também falhar, a pessoa continua recebendo o aviso de espaço, dizendo que a
  // última linha pode estar incompleta. O evento seguinte não se cola ao resto parcial: começa em linha própria, com aviso.
  const f = fixture(t); f.init()
  const events = join(dirname(f.statePath), 'events.ndjson')
  const eventsBefore = readFileSync(events, 'utf8')
  const result = withPreload(f, 'truncate-fails.mjs', `const writeSync = fs.writeSync;
fs.writeSync = (fd, data, ...args) => {
  if (String(data).includes('"type":"task_note"')) { writeSync(fd, Buffer.from('{"partial":'), 0, 11, args[2]); throw full(); }
  return writeSync(fd, data, ...args);
};
fs.ftruncateSync = () => { throw Object.assign(new Error('EPERM: operation not permitted, ftruncate'), { code: 'EPERM' }); };`,
  ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, lang === 'en' ? /Insufficient disk space; the event was not recorded and the event log may end with a partial entry/ :
    /Espaço em disco insuficiente; o evento não foi registrado e o log de eventos pode terminar com um registro parcial/)
  assert.ok(result.stderr.includes(JSON.stringify(events)), result.stderr)
  assert.doesNotMatch(result.stderr, /EPERM|\n\s+at |Node\.js v/)
  assert.equal(readFileSync(events, 'utf8'), eventsBefore + '{"partial":')
  const next = spawnSync(process.execPath, [engine, 'note', 'T1', '--text', 'Registro seguinte', '--lang', lang],
    { env: f.env, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true })
  assert.equal(next.status, 0, next.stderr)
  assert.ok(next.stderr.includes(lang === 'en'
    ? `WARNING: the event log ended with an incomplete entry from an earlier failure; it was kept on its own line and the new event was recorded after it: ${JSON.stringify(events)}`
    : `AVISO: o log de eventos terminava com um registro incompleto de uma falha anterior; ele foi mantido em linha própria e o novo evento foi gravado depois dele: ${JSON.stringify(events)}`), next.stderr)
  const lines = readFileSync(events, 'utf8').split('\n')
  // Nenhum evento válido se perde: os anteriores seguem intactos, o resto parcial fica sozinho e o novo evento é legível.
  assert.ok(readFileSync(events, 'utf8').startsWith(eventsBefore))
  assert.equal(lines.at(-1), '')
  assert.equal(lines.at(-3), '{"partial":')
  assert.equal(JSON.parse(lines.at(-2)).type, 'task_note')
  // Com o log já terminado em linha completa, não há aviso nem linha extra.
  const clean = spawnSync(process.execPath, [engine, 'note', 'T1', '--text', 'Terceiro registro', '--lang', lang],
    { env: f.env, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true })
  assert.equal(clean.status, 0, clean.stderr)
  assert.doesNotMatch(clean.stderr, /incomplete entry|registro incompleto/)
  assert.equal(JSON.parse(readFileSync(events, 'utf8').trim().split('\n').at(-1)).type, 'task_note')
})

for (const lang of ['en', 'pt-BR']) test(`gravações fora do estado sem espaço param com aviso traduzido e caminho exato em ${lang}`, t => {
  // Abertura do histórico, dono da trava e diretório da trava também podem esbarrar em disco cheio; em todos os casos a
  // pessoa recebe o aviso traduzido com o caminho que falhou, sem stack, e o comando seguinte funciona.
  const f = fixture(t); f.init()
  const runDirectory = dirname(f.statePath), events = join(runDirectory, 'events.ndjson')
  const lock = join(runDirectory, '.lock'), owner = join(lock, 'owner.json')
  const writing = path => lang === 'en'
    ? `Insufficient disk space while writing ${JSON.stringify(path)}; the command stopped before finishing.`
    : `Espaço em disco insuficiente ao gravar ${JSON.stringify(path)}; o comando parou antes de terminar.`
  const cases = [
    ['open-events.mjs', `const open = fs.openSync;
fs.openSync = (path, flags, ...args) => {
  if (String(path) === ${JSON.stringify(events)} && typeof flags === 'number') throw full();
  return open(path, flags, ...args);
};`, lang === 'en' ? `Insufficient disk space; the event was not recorded and the event log was kept without a partial entry: ${JSON.stringify(events)}` :
      `Espaço em disco insuficiente; o evento não foi registrado e o log de eventos foi mantido sem registro parcial: ${JSON.stringify(events)}`],
    ['lock-owner.mjs', `const write = fs.writeFileSync;
fs.writeFileSync = (path, ...args) => {
  if (String(path).endsWith('owner.json')) throw full();
  return write(path, ...args);
};`, writing(owner)],
    ['lock-dir.mjs', `const mkdir = fs.mkdirSync;
fs.mkdirSync = (path, ...args) => {
  if (String(path).endsWith('.lock')) throw full();
  return mkdir(path, ...args);
};`, writing(lock)],
  ]
  for (const [name, code, message] of cases) {
    const before = f.snapshot()
    const result = withPreload(f, name, code, ['note', 'T1', '--text', 'Resultado registrado'], lang)
    assert.equal(result.status, 1, `${name}: ${result.stderr}`)
    assert.ok(result.stderr.includes(message), result.stderr)
    assert.doesNotMatch(result.stderr, /""|\n\s+at |Node\.js v/)
    if (name !== 'open-events.mjs') assert.deepEqual(f.snapshot(), before)
    assert.equal(existsSync(lock), false)
  }
  f.ok('note', 'T1', '--text', 'Registro seguinte')
  assert.ok(readFileSync(events, 'utf8').trim().split('\n').every(line => JSON.parse(line)))
})

for (const lang of ['en', 'pt-BR']) test(`init sem espaço orienta a retomada exata e a orientação funciona em ${lang}`, t => {
  // Sem espaço ao selecionar a nova execução, ela já foi criada; a orientação diz como retomá-la, e seguida ao pé da
  // letra funciona. Sem espaço ao criar o log de eventos, o aviso traz o caminho exato.
  const f = fixture(t); f.init()
  const current = join(f.graphDir, 'CURRENT'), secondEvents = join(f.graphDir, 'second', 'events.ndjson')
  const failed = withPreload(f, 'current.mjs', `const write = fs.writeFileSync;
fs.writeFileSync = (path, ...args) => {
  if (String(path).startsWith(${JSON.stringify(current)} + '.') && String(path).endsWith('.tmp')) { write(path, 'sec'); throw full(); }
  return write(path, ...args);
};`, ['init', '--plan', f.planPath, '--run', 'second'], lang)
  assert.equal(failed.status, 1, failed.stderr)
  const guidance = lang === 'en'
    ? 'Insufficient disk space while selecting run second as CURRENT; the run was created but is not selected. Free space and pass --run second to each command. Run init again with --run second --force only if the run has not been used yet, because it overwrites the run progress.'
    : 'Espaço em disco insuficiente ao selecionar a execução second como CURRENT; a execução foi criada, mas não está selecionada. Libere espaço e passe --run second em cada comando. Rode init novamente com --run second --force só se a execução ainda não tiver sido usada, porque isso sobrescreve o progresso dela.'
  assert.ok(failed.stderr.includes(guidance), failed.stderr)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  assert.equal(readFileSync(current, 'utf8'), 'example')
  assert.deepEqual(readdirSync(f.graphDir).filter(name => name.endsWith('.tmp')), [])
  // As duas saídas da orientação funcionam.
  f.ok('status', '--run', 'second')
  f.ok('init', '--plan', f.planPath, '--run', 'second', '--force')
  assert.equal(readFileSync(current, 'utf8'), 'second')
  const third = withPreload(f, 'init-events.mjs', `const write = fs.writeFileSync;
fs.writeFileSync = (path, ...args) => {
  if (String(path).endsWith(${JSON.stringify(join('third', 'events.ndjson'))})) throw full();
  return write(path, ...args);
};`, ['init', '--plan', f.planPath, '--run', 'third'], lang)
  assert.equal(third.status, 1, third.stderr)
  assert.ok(third.stderr.includes(JSON.stringify(join(f.graphDir, 'third', 'events.ndjson'))), third.stderr)
  assert.match(third.stderr, lang === 'en' ? /Insufficient disk space while writing/ : /Espaço em disco insuficiente ao gravar/)
  assert.ok(existsSync(secondEvents))
})

for (const lang of ['en', 'pt-BR']) test(`init sem espaço para o evento de criação orienta seguir pelo status em ${lang}`, t => {
  // A execução já foi criada e selecionada; repetir init falharia porque ela existe. A orientação manda seguir pelo
  // status, e seguida ao pé da letra funciona.
  const f = fixture(t)
  const events = join(f.graphDir, 'example', 'events.ndjson')
  const failed = withPreload(f, 'run-init.mjs', `const writeSync = fs.writeSync;
fs.writeSync = (fd, data, ...args) => {
  if (String(data).includes('"type":"run_init"')) throw full();
  return writeSync(fd, data, ...args);
};`, ['init', '--plan', f.planPath, '--run', 'example'], lang)
  assert.equal(failed.status, 1, failed.stderr)
  assert.ok(failed.stderr.includes(lang === 'en'
    ? `Insufficient disk space; run example was created and selected as CURRENT, but its creation event was not recorded in ${JSON.stringify(events)}. Free space and continue with status; do not run init again, because the run already exists.`
    : `Espaço em disco insuficiente; a execução example foi criada e selecionada como CURRENT, mas o evento de criação não foi registrado em ${JSON.stringify(events)}. Libere espaço e continue pelo status; não rode init novamente, porque a execução já existe.`), failed.stderr)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  f.ok('status')
  assert.match(f.command('init', '--plan', f.planPath, '--run', 'example').output, /already exists/)
  f.ok('note', 'T1', '--text', 'Registro após liberar espaço')
})

for (const lang of ['en', 'pt-BR']) test(`falha ao fechar o log de eventos mantém o aviso traduzido e não troca o erro da escrita em ${lang}`, t => {
  const f = fixture(t); f.init()
  const events = join(dirname(f.statePath), 'events.ndjson')
  const closing = (code, writeFails) => `const open = fs.openSync, close = fs.closeSync, writeSync = fs.writeSync; let target;
fs.openSync = (path, flags, ...args) => { const fd = open(path, flags, ...args); if (String(path) === ${JSON.stringify(events)} && typeof flags === 'number') target = fd; return fd; };
fs.closeSync = fd => { close(fd); if (fd === target) { target = undefined; throw Object.assign(new Error('${code}: close failed'), { code: '${code}' }); } };
fs.writeSync = (fd, data, ...args) => {
  if (${writeFails} && String(data).includes('"type":"task_note"')) throw full();
  return writeSync(fd, data, ...args);
};`
  const kept = lang === 'en' ? `the event log was kept without a partial entry: ${JSON.stringify(events)}` : `o log de eventos foi mantido sem registro parcial: ${JSON.stringify(events)}`
  // Só o fechamento falha por falta de espaço: a escrita já ocorreu, então o aviso diz que o evento pode estar gravado
  // e pede conferência antes de repetir, para não duplicá-lo.
  const beforeClose = readFileSync(events, 'utf8')
  const closeOnly = withPreload(f, 'close-only.mjs', closing('ENOSPC', false), ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(closeOnly.status, 1, closeOnly.stderr)
  assert.ok(closeOnly.stderr.includes(lang === 'en'
    ? `Insufficient disk space while closing the event log ${JSON.stringify(events)}; the event may already have been recorded. Free space and check status and the event log before repeating the command, so the event is not recorded twice.`
    : `Espaço em disco insuficiente ao fechar o log de eventos ${JSON.stringify(events)}; o evento pode já ter sido gravado. Libere espaço e confira o status e o log de eventos antes de repetir o comando, para que o evento não seja gravado duas vezes.`), closeOnly.stderr)
  assert.doesNotMatch(closeOnly.stderr, /the event was not recorded|o evento não foi registrado|\n\s+at |Node\.js v/)
  const afterClose = readFileSync(events, 'utf8')
  assert.ok(afterClose.startsWith(beforeClose))
  const recorded = afterClose.slice(beforeClose.length).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].type, 'task_note')
  // A escrita falha por falta de espaço e o fechamento falha com outro erro: vale o erro marcado da escrita.
  const both = withPreload(f, 'write-and-close.mjs', closing('EIO', true), ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(both.status, 1, both.stderr)
  assert.ok(both.stderr.includes(kept), both.stderr)
  assert.equal(readFileSync(events, 'utf8'), afterClose)
  assert.doesNotMatch(both.stderr, /EIO|\n\s+at |Node\.js v/)
  assert.ok(readFileSync(events, 'utf8').trim().split('\n').every(line => JSON.parse(line)))
})

for (const lang of ['en', 'pt-BR']) test(`cota de disco esgotada recebe o mesmo aviso de falta de espaço em ${lang}`, t => {
  // EDQUOT (cota esgotada) tem para a pessoa o mesmo efeito de disco cheio: aviso traduzido com o caminho, sem stack.
  const f = fixture(t); f.init()
  const owner = join(dirname(f.statePath), '.lock', 'owner.json')
  const quota = withPreload(f, 'quota-owner.mjs', `const write = fs.writeFileSync;
fs.writeFileSync = (path, ...args) => {
  if (String(path).endsWith('owner.json')) throw Object.assign(new Error('EDQUOT: disk quota exceeded'), { code: 'EDQUOT' });
  return write(path, ...args);
};`, ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(quota.status, 1, quota.stderr)
  assert.ok(quota.stderr.includes(lang === 'en' ? `Insufficient disk space while writing ${JSON.stringify(owner)}` : `Espaço em disco insuficiente ao gravar ${JSON.stringify(owner)}`), quota.stderr)
  const before = f.snapshot()
  const state = withPreload(f, 'quota-state.mjs', `const write = fs.writeFileSync;
fs.writeFileSync = (path, ...args) => {
  if (String(path).startsWith(${JSON.stringify(f.statePath)} + '.') && String(path).endsWith('.tmp')) throw Object.assign(new Error('EDQUOT: disk quota exceeded'), { code: 'EDQUOT' });
  return write(path, ...args);
};`, ['note', 'T1', '--text', 'Resultado registrado'], lang)
  assert.equal(state.status, 1, state.stderr)
  assert.ok(state.stderr.includes(JSON.stringify(f.statePath)), state.stderr)
  assert.match(state.stderr, lang === 'en' ? /Insufficient disk space; the original file was not replaced/ : /Espaço em disco insuficiente/)
  assert.doesNotMatch(quota.stderr + state.stderr, /EDQUOT|\n\s+at |Node\.js v/)
  assert.deepEqual(f.snapshot(), before)
})

for (const lang of ['en', 'pt-BR']) test(`start não anuncia despacho quando a gravação falha em ${lang}`, t => {
  const f = fixture(t); f.init(); f.prepare()
  const preload = join(f.root, 'start-write-failure.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (from, to, ...args) => {
  if (String(to) === ${JSON.stringify(f.statePath)}) throw Object.assign(new Error('persistencia indisponivel'), { code: 'EBUSY' });
  return rename(from, to, ...args);
};`)
  const before = f.snapshot()
  const failed = spawnSync(process.execPath, [engine, 'start', 'T1', '--agent', 'executor', '--lang', lang], {
    env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(failed.status, 1)
  assert.doesNotMatch(failed.stdout, /model dispatch/)
  assert.match(failed.stderr, lang === 'en' ? /Execution of task T1 was not recorded/ : /execução da tarefa T1 não foi registrada/)
  assert.match(failed.stderr, /persistencia indisponivel/)
  assert.deepEqual(f.snapshot(), before)
  const retried = f.ok('start', 'T1', '--agent', 'executor', '--lang', lang)
  assert.match(retried.stdout, /model dispatch/)
  assert.equal(f.state().tasks.T1.attempts.length, 1)
})

test('saída truncada no PowerShell só recebe despacho depois do estado e do evento', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t); f.init(); f.prepare()
  const preload = join(f.root, 'slow-state-write.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (from, to, ...args) => {
  if (String(to) === ${JSON.stringify(f.statePath)}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  return rename(from, to, ...args);
};`)
  const literal = value => "'" + value.replaceAll("'", "''") + "'"
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '& ' + [process.execPath, engine, 'start', 'T1', '--agent', 'executor'].map(literal).join(' ') + ' 2>&1 | Select-Object -First 1'], {
    cwd: f.root, env: { ...f.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    encoding: 'utf8', windowsHide: true, timeout: 20000,
  })
  assert.ifError(result.error)
  assert.equal(f.state().tasks.T1.state, 'running', result.stdout + result.stderr)
  assert.match(readFileSync(join(f.graphDir, 'example/events.ndjson'), 'utf8'), /"type":"task_start"/)
})

for (const lang of ['en', 'pt-BR']) test(`init distingue touches ausente, inválido e seguro em ${lang}`, t => {
  const f = fixture(t), task = f.plan.tasks[0]
  f.plan.scopePolicy = 'explicit'
  for (const scope of ['read-only', 'unknown']) {
    task.writeScope = scope
    delete task.touches
    writeFileSync(f.planPath, JSON.stringify(f.plan))
    const missing = f.command('init', '--plan', f.planPath, '--run', scope, '--lang', lang)
    assert.equal(missing.status, 1)
    assert.match(missing.output, lang === 'en' ? /task T1:.*touches is missing.*\[\]/ : /tarefa T1:.*touches ausente.*\[\]/)
    assert.equal(existsSync(join(f.graphDir, scope, 'state.json')), false)
    task.touches = []
    writeFileSync(f.planPath, JSON.stringify(f.plan))
    assert.equal(f.command('init', '--plan', f.planPath, '--run', scope, '--lang', lang).status, 0)
  }
  task.writeScope = 'files'; task.touches = null
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const notArray = f.command('init', '--plan', f.planPath, '--run', 'invalid-type', '--lang', lang)
  assert.equal(notArray.status, 1)
  assert.match(notArray.output, lang === 'en' ? /touches must be an array/ : /touches deve ser uma lista/)
  task.touches = ['../outside']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const invalid = f.command('init', '--plan', f.planPath, '--run', 'invalid-path', '--lang', lang)
  assert.equal(invalid.status, 1)
  assert.match(invalid.output, lang === 'en' ? /task T1:.*unsafe touch.*\.\.\/outside/ : /tarefa T1:.*touch inseguro.*\.\.\/outside/)
  assert.equal(existsSync(join(f.graphDir, 'invalid-path', 'state.json')), false)
})

for (const lang of ['en', 'pt-BR']) test(`init mostra todos os conflitos de recursos em ${lang}`, t => {
  const f = fixture(t), base = f.plan.tasks[0]
  f.plan.tasks = [
    { ...base, id: 'T1', sharedResources: [{ id: 'database-a', access: 'write' }] },
    { ...base, id: 'T2', sharedResources: [{ id: 'database-a', access: 'read' }] },
    { ...base, id: 'T3', sharedResources: [{ id: 'database-b', access: 'write' }] },
    { ...base, id: 'T4', sharedResources: [{ id: 'database-b', access: 'write' }] },
  ]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const rejected = f.command('init', '--plan', f.planPath, '--run', 'example', '--cwd', f.root, '--lang', lang)
  assert.equal(rejected.status, 1)
  assert.match(rejected.output, /T2 (reads|lê) .*T1 .*database-a/)
  assert.match(rejected.output, /T3.*T4.*database-b/)
  assert.ok(rejected.output.includes(JSON.stringify(f.root)), rejected.output)
  assert.equal(existsSync(f.statePath), false)
  const withoutProject = f.command('init', '--plan', f.planPath, '--run', 'example', '--lang', lang)
  assert.equal(withoutProject.status, 1, withoutProject.output)
  assert.match(withoutProject.output, /"-".*"-"/)
  assert.equal(existsSync(f.statePath), false)
  f.plan.tasks[1].deps = ['T1']; f.plan.tasks[3].deps = ['T3']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const accepted = f.command('init', '--plan', f.planPath, '--run', 'example', '--cwd', f.root, '--lang', lang)
  assert.equal(accepted.status, 0, accepted.output)
  assert.deepEqual(f.state().tasks.T2.deps, ['T1'])
  assert.deepEqual(f.state().tasks.T4.deps, ['T3'])
})

for (const lang of ['en', 'pt-BR']) test(`contrato avisa apenas afirmações de código marcadas sem arquivo e linha em ${lang}`, t => {
  const f = fixture(t), check = f.plan.tasks[0].validation[0]
  f.plan.tasks[0].validation = [
    { ...check, codeClaim: true },
    { ...check, codeClaim: true, codeReference: { file: 'src/handler.cs', line: 212 } },
    { ...check },
  ]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const result = f.command('init', '--plan', f.planPath, '--run', 'example', '--lang', lang)
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /T1.*validation #1.*codeReference\.file.*codeReference\.line/)
  assert.doesNotMatch(result.output, /validation #2.*codeReference/)
  assert.doesNotMatch(result.output, /validation #3.*codeReference/)
  assert.equal(f.state().tasks.T1.validation[0].codeClaim, true)
  assert.deepEqual(f.state().tasks.T1.validation[1].codeReference, { file: 'src/handler.cs', line: 212 })
})

// Uma marcação que não é booleana não identifica a afirmação de código; o aviso evita que ela passe despercebida.
for (const lang of ['en', 'pt-BR']) test(`contrato avisa codeClaim não booleano e o planejador conhece os campos em ${lang}`, t => {
  const f = fixture(t), check = f.plan.tasks[0].validation[0]
  f.plan.tasks[0].validation = [{ ...check, codeClaim: 'true', codeReference: { file: 'src/handler.cs', line: 212 } }, { ...check, codeClaim: false }]
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const result = f.command('init', '--plan', f.planPath, '--run', 'example', '--lang', lang)
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, lang === 'en' ? /T1 validation #1 has codeClaim "true"; use codeClaim: true/ : /T1 validation #1 tem codeClaim "true"; use codeClaim: true/)
  assert.doesNotMatch(result.output, /validation #2/)
  f.ok('authorize', '--scope', 'run', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Contrato já confirmado', '--confirmed-by-user')
  const planning = f.ok('plan-task', 'T1', '--agent', 'planner', '--lang', lang)
  assert.match(planning.output, /"codeClaim": true/)
  assert.match(planning.output, /"codeReference": \{"file": "<path>", "line": <n>\}/)
})

for (const lang of ['en', 'pt-BR']) test(`status destaca tarefas e ajuda encontra notas e validações em ${lang}`, t => {
  const f = fixture(t)
  f.plan.tasks[0].summary = 'Verificar o comportamento aprovado para a entrega. ' + '😀'.repeat(170)
  writeFileSync(f.planPath, JSON.stringify(f.plan)); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor', '--model', 'model-example')
  f.ok('note', 'T1', '--text', 'Observação registrada')
  const before = f.snapshot()
  const status = f.ok('status', '--lang', lang)
  assert.match(status.output, lang === 'en' ? /T1\s*\|\s*-\s*\|\s*running\s*\|.*Verificar o comportamento/ : /T1\s*\|\s*-\s*\|\s*em execução\s*\|.*Verificar o comportamento/)
  assert.match(status.output, /😀…/)
  assert.doesNotMatch(status.output, /dispatches \(reported\)/)
  const verbose = f.ok('status', '--verbose', '--lang', lang)
  assert.match(verbose.output, /task:T1:execution:0 dispatches \(reported\)/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(JSON.parse(f.ok('show-contract', 'T1', '--full').stdout).notes.at(-1).text, 'Observação registrada')
  const help = spawnSync(process.execPath, [engine, '--help', '--lang', lang], {
    env: { ...f.env, PRUMO_ROOT: join(f.home, 'missing') }, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, lang === 'en' ? /show-contract[^\n]*notes/i : /show-contract[^\n]*notas/i)
  assert.match(help.stdout, lang === 'en' ? /graph[^\n]*validations/i : /graph[^\n]*validações/i)
  assert.match(help.stdout, /show-check/)
  assert.match(help.stdout, /status --verbose/)
  const invalidHelp = spawnSync(process.execPath, [engine, '--help', '--unknown'], {
    env: { ...f.env, PRUMO_ROOT: join(f.home, 'missing') }, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(invalidHelp.status, 1)
  assert.match(invalidHelp.stderr, /General help accepts only --lang/)
  assert.deepEqual(f.snapshot(), before)
})

for (const lang of ['en', 'pt-BR']) test(`ajuda e recusas orientam o revisor sem alterar o plano em ${lang}`, t => {
  const f = fixture(t); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('review', 'T1', '--agent', 'reviewer')
  const before = f.snapshot()
  const metricsPath = join(f.graphDir, 'example/.command-metrics.ndjson')
  const metrics = readFileSync(metricsPath, 'utf8')
  for (const command of ['validate', 'start', 'block', 'review-progress']) {
    const result = f.command(command, '--help', '--lang', lang)
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /--run <name>/)
    assert.match(result.output, command === 'validate' ? /--failed.*--ok|--ok.*--failed/ : /--help/)
  }
  assert.equal(readFileSync(metricsPath, 'utf8'), metrics, 'ajuda não grava métricas de execução')
  const malformedHelp = f.command('validate', '--help', '--typo', '--lang', lang)
  assert.equal(malformedHelp.status, 1)
  assert.match(malformedHelp.output, /--typo/)
  assert.equal(readFileSync(metricsPath, 'utf8'), metrics)
  const unknown = f.command('show', 'T1', '--lang', lang)
  assert.equal(unknown.status, 1)
  assert.match(unknown.output, /show-contract.*review-progress.*--help/)
  const wrong = f.command('review-progress', 'T1', '--step', '1', '--agent', 'wrong', '--lang', lang)
  assert.equal(wrong.status, 1)
  assert.match(wrong.output, lang === 'en' ? /expected reviewer; received wrong/ : /esperado reviewer; recebido wrong/)
  const missing = f.command('review-progress', 'T1', '--step', '1', '--lang', lang)
  assert.equal(missing.status, 1)
  assert.match(missing.output, /reviewer/)
  const invalidAgent = f.command('validate', 'T1', '--agent', 'reviewer', '--lang', lang)
  assert.equal(invalidAgent.status, 1)
  assert.match(invalidAgent.output, /review <task> --agent <reviewer>/)
  assert.deepEqual(f.snapshot(), before)
  const outside = { ...f.env, PRUMO_ROOT: join(f.home, 'absent'), PRUMO_LANG: lang }
  const help = spawnSync(process.execPath, [engine, 'validate', '--help'], { env: outside, cwd: f.root, encoding: 'utf8', windowsHide: true })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /--evidence/)
  f.ok('block', 'T1', '--reason', 'Decisão externa pendente')
  const blocked = f.snapshot()
  assert.match(f.command('status', '--lang', lang).output, /unblock T1/)
  assert.deepEqual(f.snapshot(), blocked)
  const legacy = f.state()
  delete legacy.tasks.T1.stateBeforeBlock
  writeFileSync(f.statePath, JSON.stringify(legacy))
  const unknownReturn = f.snapshot()
  const status = f.command('status', '--lang', lang)
  assert.equal(status.status, 0, status.output)
  assert.match(status.output, lang === 'en' ? /block return state unknown; inspect recorded history/ : /estado de retorno do bloqueio desconhecido; confira o histórico/)
  assert.deepEqual(f.snapshot(), unknownReturn)
})

for (const terminal of ['skipped', 'done']) for (const position of ['first', 'second'])
test(`sobreposicao com tarefa ${terminal} na posicao ${position} preserva contratos e protecao ativa`, t => {
  const f = fixture(t)
  mkdirSync(join(f.root, 'src-a')); mkdirSync(join(f.root, 'src-b'))
  f.plan.tasks[0].touches = ['src-a/']
  const active = { id: 'T2', title: 'Entrega ativa', touches: ['src-b/'], validation: f.plan.tasks[0].validation }
  if (position === 'first') f.plan.tasks.push(active)
  else f.plan.tasks.unshift(active)
  writeFileSync(f.planPath, JSON.stringify(f.plan)); f.init()
  if (terminal === 'skipped') f.ok('skip', 'T1', '--reason', 'Entrega cancelada pelo usuário')
  else {
    f.prepare(); f.ok('start', 'T1', '--agent', 'executor'); f.ok('review', 'T1', '--agent', 'reviewer')
    f.ok('review-progress', 'T1', '--step', '1', '--agent', 'reviewer')
    f.ok('validate', 'T1', '--ok', '--evidence', 'Comportamento conferido', '--cwd', f.root); f.ok('done', 'T1')
  }
  const terminalTask = f.state().tasks.T1
  active.touches = ['src-a/']
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const before = f.snapshot()
  f.ok('sync-plan', '--plan', f.planPath, '--dry-run')
  assert.deepEqual(f.snapshot(), before)
  f.ok('sync-plan', '--plan', f.planPath)
  assert.deepEqual(f.state().tasks.T1, terminalTask)
  assert.deepEqual(f.state().tasks.T2.touches, ['src-a/'])
  f.plan.tasks.push({ id: 'T2a', title: 'Outra entrega ativa', summary: 'Escopo aprovado', touches: ['src-a/'], validation: active.validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const preserved = f.snapshot()
  const clash = f.command('sync-plan', '--plan', f.planPath)
  assert.equal(clash.status, 1)
  assert.match(clash.output, /T2 and T2a can run in parallel/)
  assert.deepEqual(f.snapshot(), preserved)
})

test('sincronizar novas dependências avisa sem pausar automaticamente a execução', t => {
  const f = fixture(t); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor')
  const original = f.state().tasks.T1
  f.plan.tasks[0].deps = ['T1a', 'T1b']
  for (const id of ['T1a', 'T1b']) f.plan.tasks.push({ id, title: id, summary: 'Dependência aprovada', validation: f.plan.tasks[0].validation })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const before = f.snapshot()
  const preview = f.ok('sync-plan', '--plan', f.planPath, '--dry-run')
  assert.match(preview.output, /running task T1 gained unfinished dependencies T1a, T1b.*Use block T1/)
  assert.deepEqual(f.snapshot(), before)
  const applied = f.ok('sync-plan', '--plan', f.planPath)
  assert.match(applied.output, /no task was automatically paused/)
  const current = f.state().tasks.T1
  assert.equal(current.state, 'running')
  assert.deepEqual(current.attempts, original.attempts)
  assert.equal(current.executionAuthorization, undefined)
})

test('todos os comandos rejeitam opção desconhecida sem alterar estado, histórico ou seleção', async t => {
  const f = fixture(t); f.init()
  for (const command of commands) await t.test(`${command}: rejeição atômica de argumento`, () => {
    const before = f.snapshot(), result = f.command(command, '--typo')
    assert.equal(result.status, 1, result.output); assert.match(result.output, /Unknown option/)
    assert.deepEqual(f.snapshot(), before)
  })
})
test('nomes herdados de Object não acionam comandos', t => {
  const f = fixture(t); f.init(); const before = f.snapshot()
  for (const name of ['constructor', 'toString', '__proto__']) {
    const result = f.command(name); assert.equal(result.status, 1); assert.match(result.output, /Unknown engine command/)
    assert.doesNotMatch(result.output, /TypeError|stack/); assert.deepEqual(f.snapshot(), before)
  }
})

test('argumentos excedentes não executam nenhum comando nem alteram a seleção', async t => {
  const f = fixture(t); f.init()
  for (const command of commands) await t.test(`${command}: argumentos excedentes preservam dados`, () => {
    const before = f.snapshot(), result = f.command(command, 'T1', 'T2')
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /positional argument/)
    assert.deepEqual(f.snapshot(), before)
  })
})

for (const lang of ['en', 'pt-BR']) test(`init e sync-plan explicam que o plano vai em --plan, não como posicional, em ${lang}`, t => {
  const f = fixture(t); f.init()
  const before = f.snapshot()
  const call = (...args) => {
    const r = spawnSync(process.execPath, [engine, ...args], { env: { ...f.env, PRUMO_LANG: lang }, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true })
    return { ...r, output: r.stdout + r.stderr }
  }
  const sync = call('sync-plan', f.planPath, '--run', 'example')
  assert.equal(sync.status, 1, sync.output)
  assert.match(sync.output, /--plan <plan\.json>/)
  assert.match(sync.output, /\.specs\/graph\/plans\//)
  assert.match(sync.output, lang === 'en' ? /positional argument/ : /argumento posicional/)
  assert.doesNotMatch(sync.output, /accepts at most/)
  const init = call('init', f.planPath, '--run', 'other')
  assert.equal(init.status, 1, init.output)
  assert.match(init.output, /--plan <plan\.json>/)
  assert.match(init.output, lang === 'en' ? /positional argument/ : /argumento posicional/)
  assert.doesNotMatch(init.output, /accepts at most/)
  assert.deepEqual(f.snapshot(), before)
  // Com --plan informado, o posicional excedente não é o caminho do plano: vale a recusa genérica.
  for (const command of ['sync-plan', 'init']) {
    const extra = call(command, 'T1', '--plan', f.planPath, '--run', 'example')
    assert.equal(extra.status, 1, extra.output)
    assert.match(extra.output, lang === 'en' ? /accepts at most 0 positional argument/ : /aceita no máximo 0 argumento\(s\) posiciona/)
    assert.doesNotMatch(extra.output, /--plan <plan\.json>/)
  }
  assert.deepEqual(f.snapshot(), before)
  const dry = call('sync-plan', '--plan', f.planPath, '--dry-run', '--run', 'example')
  assert.equal(dry.status, 0, dry.output)
  assert.deepEqual(f.snapshot(), before)
})

test('comandos de tarefa e fase recusam identificadores inexistentes sem gravar', async t => {
  const task = fixture(t), phase = fixture(t)
  phase.plan.planningMode = 'phase'
  phase.plan.phases = [{ id: 'F1', title: 'Entrega' }]
  phase.plan.tasks[0].phase = 'F1'
  writeFileSync(phase.planPath, JSON.stringify(phase.plan))
  for (const f of [task, phase]) { f.init(); f.ok('authorize', '--scope', 'run', '--confirmed-by-user') }
  const required = {
    'show-check': ['--check', '1', '--attempt', '1'],
    'finish-phase-discussion': ['--context', phase.planPath],
    'plan-phase': ['--agent', 'planner'],
    'finish-phase-planning': ['--plan-dir', phase.root],
    'finish-discussion': ['--context', task.planPath],
    'plan-task': ['--agent', 'planner'],
    'finish-planning': ['--plan', task.planPath],
    start: ['--agent', 'executor'], progress: ['--step', '1', '--agent', 'executor'],
    review: ['--agent', 'reviewer'], 'review-progress': ['--step', '1', '--agent', 'reviewer'],
    validate: ['--ok', '--evidence', 'Comportamento verificado', '--cwd', task.root],
    unblock: ['--answer', 'Decisão aprovada'], note: ['--text', 'Registro'],
  }
  const scoped = commands.filter(command => !['init', 'migrate', 'sync-plan', 'status', 'ready', 'graph', 'runs', 'authorize'].includes(command))
  for (const command of scoped) await t.test(`${command}: alvo inexistente preserva dados`, () => {
    const f = command.includes('phase') ? phase : task
    const before = f.snapshot()
    const reason = ['fail', 'skip', 'block'].includes(command) || command.startsWith('skip-')
      ? ['--reason', 'Decisão aprovada', ...(command.startsWith('skip-') ? ['--confirmed-by-user'] : [])] : []
    const result = f.command(command, 'INEXISTENTE', ...(required[command] ?? reason))
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /unknown (task|phase) "INEXISTENTE"/)
    assert.doesNotMatch(result.output, /TypeError|ReferenceError/)
    assert.deepEqual(f.snapshot(), before)
  })
})

test('sobreposição exige autorização explícita e --allow-overlap funciona na inicialização', t => {
  const f = fixture(t)
  f.plan.tasks[0].touches = ['src']
  f.plan.tasks.push({ ...f.plan.tasks[0], id: 'T2' })
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  const result = f.command('init', '--plan', f.planPath, '--run', 'example')
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /allow-overlap/)
  assert.equal(existsSync(f.statePath), false)
  f.ok('init', '--plan', f.planPath, '--run', 'example', '--allow-overlap')
  assert.deepEqual(Object.keys(f.state().tasks).sort(), ['T1', 'T2'])
})
test('runs lista execuções e ignora diretórios de planos e arquivos avulsos sem gravar', t => {
  const f = fixture(t)
  assert.match(f.ok('runs').output, /no runs/)
  f.init(); mkdirSync(join(f.graphDir, 'plans')); writeFileSync(join(f.graphDir, 'unrelated.txt'), 'Preservar')
  const before = f.snapshot(), entries = readdirSync(f.graphDir)
  assert.match(f.ok('runs').output, /example\s+0\/1 done/)
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(readdirSync(f.graphDir), entries)
})
test('runs mantém execuções saudáveis visíveis diante de estado inválido', t => {
  const f = fixture(t); f.init(); const before = f.snapshot()
  for (const [name, contents] of [['damaged', '{'], ['incomplete', '{}'], ['.draft', '{}'], ['future', JSON.stringify({ schemaVersion: 999 })]]) {
    mkdirSync(join(f.graphDir, name)); writeFileSync(join(f.graphDir, name, 'state.json'), contents)
  }
  const result = f.ok('runs')
  assert.match(result.output, /example\s+0\/1 done/); assert.match(result.stderr, /damaged|incomplete/)
  assert.deepEqual(f.snapshot(), before)
})
test('consultas e migração de schema atual preservam os dados', t => {
  const f = fixture(t); f.init(); const before = f.snapshot()
  for (const args of [['status'], ['ready'], ['graph'], ['show-contract', 'T1'], ['migrate', '--check'], ['migrate']]) {
    f.ok(...args); assert.deepEqual(f.snapshot(), before)
  }
})
for (const lang of ['en', 'pt-BR']) test(`validacao reprovada distingue evidencia gravada de aprovacao em ${lang}`, t => {
  const f = fixture(t); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('review-progress', 'T1', '--step', '1', '--agent', 'reviewer')
  const rejection = lang === 'en' ? /Review rejected for T1/ : /Revisão reprovada de T1/
  for (const command of ['ready', 'status']) assert.doesNotMatch(f.ok(command, '--lang', lang).output, rejection)
  f.ok('validate', 'T1', '--failed', '--evidence', 'A regra não passou', '--lang', lang)
  const rejected = f.snapshot()
  for (const command of ['ready', 'status']) {
    const output = f.ok(command, '--lang', lang).output
    assert.match(output, rejection)
    assert.match(output, /fail T1 --reason/)
    assert.match(output, /retry T1/)
    assert.doesNotMatch(output, /retry T1 --confirmed-by-user/)
    assert.deepEqual(f.snapshot(), rejected)
  }
  f.ok('validate', 'T1', '--ok', '--summary', 'Verificação anterior', '--evidence', 'Resultado anterior aprovado', '--cwd', f.root)
  for (const command of ['ready', 'status']) assert.doesNotMatch(f.ok(command, '--lang', lang).output, rejection)
  const before = f.state().tasks.T1
  writeFileSync(join(f.root, 'behavior.cjs'), 'process.exit(1)\n')
  const failed = f.command('validate', 'T1', '--ok', '--summary', 'Observação da falha', '--evidence', 'A regra não passou', '--cwd', f.root, '--lang', lang)
  assert.equal(failed.status, 1, failed.output)
  const notice = lang === 'en' ? 'Validation failed; no approval was recorded' : 'A validação falhou; nenhuma aprovação foi registrada'
  const echo = lang === 'en' ? 'Recorded summary:' : 'Resumo gravado:'
  assert.ok(failed.stdout.indexOf(notice) >= 0, failed.output)
  assert.ok(failed.stdout.indexOf(notice) < failed.stdout.indexOf(echo), failed.output)
  assert.match(failed.stdout, /FAILED/)
  assert.match(failed.stderr, /exit 1/)
  const next = lang === 'en' ? /Next: T1 stays reviewing and no attempt was consumed; to redo the work, run fail T1 --reason "<reason>" and then retry T1$/m
    : /Próximo passo: T1 continua em reviewing e nenhuma tentativa foi consumida; para refazer o trabalho, execute fail T1 --reason "<motivo>" e depois retry T1$/m
  assert.match(failed.stdout, next, failed.output)
  assert.doesNotMatch(failed.stdout, /--confirmed-by-user/)
  assert.equal(f.state().tasks.T1.state, 'reviewing')
  assert.equal(f.state().tasks.T1.attempts.length, before.attempts.length)
  const current = f.state().tasks.T1
  assert.deepEqual(current.validations.slice(0, -1), before.validations)
  assert.equal(current.validations.at(-1).ok, false)
  assert.equal(current.validations.at(-1).submittedSummary, 'Observação da falha')
  assert.match(current.validations.at(-1).summary, /exit 1/)
  assert.equal(current.validations.at(-1).evidence, 'A regra não passou')
  for (const field of ['taskPlan', 'attempts', 'agent', 'reviewer', 'executionAuthorization', 'deps'])
    assert.deepEqual(current[field], before[field])
  const preserved = f.snapshot()
  const done = f.command('done', 'T1')
  assert.equal(done.status, 1)
  assert.match(done.stderr, /no passing validation/)
  assert.deepEqual(f.snapshot(), preserved)
})

for (const lang of ['en', 'pt-BR']) test(`validacao reprovada em execucao manual indica o retry com confirmacao do usuario em ${lang}`, t => {
  const f = fixture(t); f.init()
  f.ok('authorize', '--scope', 'run', '--mode', 'manual', '--confirmed-by-user')
  f.ok('skip-discussion', 'T1', '--reason', 'Contrato já confirmado', '--confirmed-by-user')
  f.ok('plan-task', 'T1', '--agent', 'planner')
  const artifact = join(f.root, 'task-plan.json')
  writeFileSync(artifact, JSON.stringify({ research: [{ source: f.planPath, findings: 'Regra aprovada inspecionada' }], decisions: [],
    steps: ['Verificar a regra', 'Entregar o resultado'], verification: [{ criterion: 'Resultado aprovado', check: 1 }], openQuestions: [] }))
  f.ok('finish-planning', 'T1', '--plan', artifact)
  f.ok('start', 'T1', '--agent', 'executor', '--confirmed-by-user')
  f.ok('review', 'T1', '--agent', 'reviewer', '--confirmed-by-user')
  f.ok('review-progress', 'T1', '--step', '1', '--agent', 'reviewer')
  writeFileSync(join(f.root, 'behavior.cjs'), 'process.exit(1)\n')
  const failed = f.command('validate', 'T1', '--ok', '--summary', 'Falha', '--evidence', 'A regra não passou', '--cwd', f.root, '--lang', lang)
  assert.equal(failed.status, 1, failed.output)
  const next = lang === 'en' ? /run fail T1 --reason "<reason>" and then retry T1 --confirmed-by-user$/m
    : /execute fail T1 --reason "<motivo>" e depois retry T1 --confirmed-by-user$/m
  assert.match(failed.stdout, next, failed.output)
  for (const command of ['ready', 'status']) {
    const output = f.ok(command, '--lang', lang).output
    assert.match(output, lang === 'en' ? /Review rejected for T1/ : /Revisão reprovada de T1/)
    assert.match(output, /retry T1 --confirmed-by-user/)
  }
  assert.equal(f.state().tasks.T1.state, 'reviewing')
})

test('fluxo completo registra progresso, verificação independente, evidência e conclusão', t => {
  const f = fixture(t); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('progress', 'T1', '--step', '2', '--agent', 'executor')
  f.ok('note', 'T1', '--text', 'A regra aprovada foi entregue')
  f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('review-progress', 'T1', '--step', '1', '--agent', 'reviewer')
  const before = f.snapshot(), conflicting = f.command('validate', 'T1', '--ok', '--failed', '--evidence', 'Ambígua', '--cwd', f.root)
  assert.equal(conflicting.status, 1); assert.deepEqual(f.snapshot(), before)
  f.ok('validate', 'T1', '--ok', '--evidence', 'O comportamento foi executado e passou', '--cwd', f.root)
  assert.match(f.ok('show-check', 'T1', '--check', '1', '--attempt', '1').output, /Comportamento verificado/)
  f.ok('done', 'T1'); assert.equal(f.state().tasks.T1.state, 'done')
  assert.match(f.ok('runs').output, /1\/1 done/)
  // A coluna de estado do status descreve a situação da tarefa; "No Prumo" é rótulo do painel, não um estado.
  const ptStatus = spawnSync(process.execPath, [engine, 'status', '--run', 'example'], { env: { ...f.env, PRUMO_LANG: 'pt-BR' }, cwd: f.root, encoding: 'utf8', timeout: 20000, windowsHide: true })
  assert.equal(ptStatus.status, 0, ptStatus.stderr)
  assert.match(ptStatus.stdout, /\| T1 \| - \| Concluída \|/)
  assert.doesNotMatch(ptStatus.stdout, /No Prumo/)
  assert.match(f.ok('status').output, /\| T1 \| - \| done \|/)
})
test('falha, nova tentativa e pausa conservam a identidade do plano', t => {
  const f = fixture(t); f.init(); f.prepare(); const planned = f.state().tasks.T1.taskPlan
  f.ok('start', 'T1', '--agent', 'executor'); f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('fail', 'T1', '--reason', 'Resultado ainda divergente')
  f.ok('retry', 'T1'); f.ok('start', 'T1', '--agent', 'executor2')
  f.ok('block', 'T1', '--reason', 'Decisão necessária', '--question', 'Preservar regra?', '--option', 'Sim', '--option', 'Não')
  const before = f.snapshot(); assert.notEqual(f.command('unblock', 'T1').status, 0); assert.deepEqual(f.snapshot(), before)
  f.ok('unblock', 'T1', '--answer', 'Sim'); assert.equal(f.state().tasks.T1.state, 'running')
  assert.deepEqual(f.state().tasks.T1.taskPlan, planned); assert.equal(f.state().tasks.T1.attempts.length, 2)
  f.ok('skip', 'T1', '--reason', 'Usuário cancelou a entrega'); assert.equal(f.state().tasks.T1.state, 'skipped')
})
test('CLI recusa flags sem efeito antes de instalar, restaurar ou iniciar serviço', async t => {
  const f = fixture(t)
  for (const command of ['install', 'doctor', 'update', 'status', 'dashboard', 'restore']) await t.test(`${command} não aceita --check`, () => {
    const args = command === 'restore' ? ['restore', join(f.home, 'backup')] : [command]
    const r = f.run(cli, ...args, '--check'); assert.equal(r.status, 1); assert.match(r.output, /does not accept --check/)
    assert.equal(existsSync(join(f.home, '.local/share/prumo')), false)
  })
  const r = f.run(cli, 'restore', join(f.home, 'backup'), '--dry-run')
  assert.equal(r.status, 1); assert.match(r.output, /does not accept --dry-run/)
})
test('CLI oferece ajuda e versão e consulta dashboard isolado sem instalar nada', t => {
  const f = fixture(t), version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version
  assert.equal(f.run(cli, '--version').stdout.trim(), version)
  assert.match(f.run(cli, '--help').stdout, /prumo install|prumo dashboard/)
  for (const action of ['status', 'logs']) {
    const r = f.run(cli, 'dashboard', action); assert.equal(r.status, 0, r.output)
  }
})
test('motor instalado inclui as dependências e executa comandos fora do checkout', t => {
  const f = fixture(t), config = join(f.home, '.codex')
  mkdirSync(config); writeFileSync(join(config, 'config.toml'), '# Ambiente isolado para verificar instalação\n')
  const planned = planInstall({ harness: 'codex', home: f.home, cwd: f.root, env: f.env, lang: 'en' })
  const installed = applyInstall(planned)
  assert.ok(installed.groups.every(g => g.status !== 'conflict'), JSON.stringify(installed.groups))
  const installedEngine = join(f.home, '.agents/skills/prumo/scripts/engine.mjs')
  const installedRoot = dirname(dirname(installedEngine))
  for (const name of ['lib/release-notes.mjs', 'scripts/release-notes.json', 'scripts/stage-skips.mjs']) {
    assert.equal(readFileSync(join(installedRoot, name), 'utf8'), readFileSync(join(source, name), 'utf8'), 'a skill instalada preserva o histórico de versões necessário ao dashboard')
  }
  const r = f.run(installedEngine, 'runs'); assert.equal(r.status, 0, r.output); assert.match(r.output, /no runs/)
  const initialized = f.run(installedEngine, 'init', '--plan', f.planPath, '--run', 'example')
  assert.equal(initialized.status, 0, initialized.output)
  const accepted = f.run(installedEngine, 'skip-stages', 'T1', '--stages', 'discussion,planning,execution,review',
    '--reason', 'O usuário dispensou as etapas desta tarefa', '--confirmed-by-user', '--run', 'example')
  assert.equal(accepted.status, 0, accepted.output)
  assert.equal(f.state().tasks.T1.completionDecision.by, 'user')
  const dashboard = join(dirname(installedEngine), 'serve.mjs')
  const rejected = f.run(dashboard, '--global', '--dry-run')
  assert.equal(rejected.status, 1, rejected.output)
  assert.match(rejected.output, /Unknown dashboard option/)
  assert.doesNotMatch(rejected.output, /ERR_MODULE_NOT_FOUND/)
})

test('dashboard recusa argumentos inválidos antes de abrir serviço ou criar preferências', async t => {
  const f = fixture(t), dashboard = join(source, 'scripts/serve.mjs')
  const cases = [
    ['--global', '--dry-run'], ['--global', '--port'], ['--global', '--port', '-1'],
    ['--global', '--port', '65536'], ['--global', '--run', '../fora'],
    ['--global', '--sync-plan'], ['--global', '--global'], ['--global', 'extra'],
  ]
  for (const args of cases) await t.test(args.join(' '), () => {
    const result = f.run(dashboard, ...args)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /ERROR:/)
    assert.doesNotMatch(result.output, /ERR_MODULE_NOT_FOUND|RangeError|TypeError|listening/)
    assert.equal(existsSync(join(f.home, '.local/share/prumo/dashboard.json')), false)
  })
})
test('gravações concorrentes conservam todas as notas e o histórico', async t => {
  const f = fixture(t); f.init()
  const notes = Array.from({ length: 8 }, (_, i) => `Registro independente ${i + 1}`)
  const results = await Promise.all(notes.map(text => new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [engine, 'note', 'T1', '--text', text], { env: f.env, cwd: f.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', c => { output += c }); child.stderr.on('data', c => { output += c })
    const timer = setTimeout(() => child.kill(), 20000)
    child.once('error', reject); child.once('close', code => { clearTimeout(timer); resolveResult({ code, output }) })
  })))
  for (const result of results) assert.equal(result.code, 0, result.output)
  assert.deepEqual(f.state().tasks.T1.notes.map(n => n.text).sort(), [...notes].sort())
  const events = readFileSync(join(f.graphDir, 'example/events.ndjson'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(events.filter(e => e.type === 'task_note').length, notes.length)
  assert.equal(existsSync(join(f.graphDir, 'example/.lock')), false)
})

for (const code of ['ENOENT', 'EACCES']) test(`bloqueio ${code}: liberação concorrente é recuperável, falha de acesso é preservada`, t => {
  const f = fixture(t); f.init()
  const before = f.snapshot(), bootstrap = join(f.root, 'lock-fault.mjs'), injected = join(f.root, 'lock-fault-recorded')
  writeFileSync(bootstrap, `
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const mkdir = fs.mkdirSync, stat = fs.statSync
let collision = true, pending = false
fs.mkdirSync = (path, ...args) => {
  if (String(path).endsWith('.lock') && collision) {
    collision = false; pending = true
    throw Object.assign(new Error('Bloqueio ocupado'), { code: 'EEXIST' })
  }
  return mkdir(path, ...args)
}
fs.statSync = (path, ...args) => {
  if (String(path).endsWith('.lock') && pending) {
    pending = false
    fs.writeFileSync(${JSON.stringify(injected)}, 'Falha injetada')
    throw Object.assign(new Error('Falha de bloqueio ${code}'), { code: ${JSON.stringify(code)} })
  }
  return stat(path, ...args)
}
syncBuiltinESMExports()
`)
  const result = f.run('--import', pathToFileURL(bootstrap).href, engine, 'note', 'T1', '--text', 'Registro preservado')
  assert.equal(existsSync(injected), true, `O caminho de falha precisa ter sido executado: ${result.output}`)
  if (code === 'ENOENT') {
    assert.equal(result.status, 0, result.output)
    assert.deepEqual(f.state().tasks.T1.notes.map(note => note.text), ['Registro preservado'])
    assert.equal(existsSync(join(f.graphDir, 'example/.lock')), false)
  } else {
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /EACCES/)
    assert.deepEqual(f.snapshot(), before)
  }
})

for (const lang of ['en', 'pt-BR']) test(`review-progress informa onde registrar a evidência e quem aceita --agent em ${lang}`, t => {
  // O revisor só precisa descobrir, sem ler a ajuda de cada comando, que o progresso é contador
  // e que a evidência da inspeção vai em validate --evidence, comando que não recebe --agent.
  const f = fixture(t); f.init(); f.prepare()
  f.ok('start', 'T1', '--agent', 'executor')
  f.ok('review', 'T1', '--agent', 'reviewer')
  const reviewHelp = f.command('review-progress', '--help', '--lang', lang).output
  assert.match(reviewHelp, /validate[^\n]*--evidence/)
  assert.match(reviewHelp, /validate[^\n]*--agent/)
  const validateHelp = f.command('validate', '--help', '--lang', lang).output
  assert.match(validateHelp, /--agent/)
  const done = f.command('review-progress', 'T1', '--step', '1', '--agent', 'reviewer', '--lang', lang)
  assert.equal(done.status, 0, done.output)
  assert.match(done.output, /validate T1 --ok\|--failed --evidence/)
  assert.doesNotMatch(done.output.split('\n').find(line => /validate T1/.test(line)) ?? '', /--agent/)
  const before = f.snapshot()
  const repeated = f.command('review-progress', 'T1', '--step', '1', '--agent', 'reviewer', '--lang', lang)
  assert.match(repeated.output, /validate T1 --ok\|--failed --evidence/)
  assert.deepEqual(f.snapshot(), before)
})

for (const lang of ['en', 'pt-BR']) test(`ready e status mostram a condição de tempo informada no plano em ${lang}`, t => {
  // Uma tarefa que só pode fechar após um prazo (por exemplo, medição depois de dias em produção)
  // precisa exibir essa condição ao lado dela; a condição é informativa e não bloqueia nenhuma transição.
  const f = fixture(t)
  f.plan.tasks[0].timeCondition = 'não antes de 09/11'
  writeFileSync(f.planPath, JSON.stringify(f.plan)); f.init(); f.prepare()
  const ready = f.command('ready', '--lang', lang)
  assert.equal(ready.status, 0, ready.output)
  assert.match(ready.output, /T1[^\n]*não antes de 09\/11/)
  const status = f.command('status', '--lang', lang)
  assert.equal(status.status, 0, status.output)
  assert.match(status.output, /T1[^\n]*não antes de 09\/11/)
  assert.equal(f.state().tasks.T1.timeCondition, 'não antes de 09/11')
  // Informativa: a tarefa continua iniciável antes da data e a condição some do status ao concluir.
  f.ok('start', 'T1', '--agent', 'executor'); f.ok('review', 'T1', '--agent', 'reviewer')
  f.ok('review-progress', 'T1', '--step', '1', '--agent', 'reviewer')
  f.ok('validate', 'T1', '--ok', '--evidence', 'Comportamento conferido', '--cwd', f.root); f.ok('done', 'T1')
  const rows = f.command('status', '--lang', lang).output.split(/\r?\n/u).filter(line => /^\s*T1\b/u.test(line))
  assert.ok(rows.length > 0)
  assert.doesNotMatch(rows.join(' '), /09\/11/)
})

test('condição de tempo vazia é recusada e a ausência do campo não altera ready nem status', t => {
  const invalid = fixture(t)
  invalid.plan.tasks[0].timeCondition = '   '
  writeFileSync(invalid.planPath, JSON.stringify(invalid.plan))
  const refused = invalid.command('init', '--plan', invalid.planPath, '--run', 'example')
  assert.equal(refused.status, 1)
  assert.match(refused.output, /timeCondition/)
  const plain = fixture(t); plain.init(); plain.prepare()
  assert.doesNotMatch(plain.ok('ready').output, /⏱|time condition/i)
  assert.doesNotMatch(plain.ok('status').output, /⏱|time condition/i)
})

test('sync-plan atualiza só a condição de tempo, sem alterar o contrato da tarefa', t => {
  const f = fixture(t); f.init()
  const revisionBefore = f.state().tasks.T1.contractRevision
  f.plan.tasks[0].timeCondition = 'após 3 dias úteis em produção'
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  const task = f.state().tasks.T1
  assert.equal(task.timeCondition, 'após 3 dias úteis em produção')
  assert.equal(task.contractRevision, revisionBefore)
  delete f.plan.tasks[0].timeCondition
  writeFileSync(f.planPath, JSON.stringify(f.plan))
  f.ok('sync-plan', '--plan', f.planPath)
  assert.equal(f.state().tasks.T1.timeCondition, undefined)
})
