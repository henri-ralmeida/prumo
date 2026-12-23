import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { contractDrift } from '../scripts/contract-drift.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { hasCurrentTaskPlan, hasCurrentTaskScope, executionInputReceipt } from '../scripts/validation.mjs'

const engine = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/engine.mjs')
const mapping = 'T1=T3,T2=T4,T3=T1,T4=T2'

test('reordenar fases preserva histórico, aprovações e plano executável com prévia', t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('authorize', '--scope', 'phase:F1', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'executor')
  f.ok('review', 'T3', '--agent', 'reviewer')
  f.ok('validate', 'T3', '--ok', '--evidence', 'Critérios e resultado conferidos', '--cwd', f.project)
  f.ok('done', 'T3')
  const before = f.state(), snapshot = f.snapshot(), originalPlan = readFileSync(f.planPath, 'utf8')
  assert.ok(hasCurrentTaskPlan(before, before.tasks.T4))
  assert.ok(hasCurrentTaskScope(before, before.tasks.T4, 1))
  const preview = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--dry-run').stdout)
  assert.deepEqual(preview.mapping, { F2: 'F1', F1: 'F2' })
  assert.equal(preview.applied, false)
  assert.deepEqual(f.snapshot(), snapshot)
  f.rejects(/confirmed-by-user/, 'reorder-phases', '--order', 'F2,F1')
  assert.deepEqual(f.snapshot(), snapshot)
  const applied = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--confirmed-by-user').stdout)
  assert.equal(applied.applied, true)
  const after = f.state()
  assert.deepEqual(after.plan.phases.map(phase => [phase.id, phase.title]), [['F1', 'Publicar'], ['F2', 'Verificar qualidade']])
  assert.equal(after.tasks.T3.phase, 'F2'); assert.equal(after.tasks.T4.phase, 'F2')
  assert.equal(after.tasks.T3.state, 'done')
  assert.deepEqual(after.tasks.T3.attempts.map(attempt => [attempt.agent, attempt.reviewer, attempt.result]),
    before.tasks.T3.attempts.map(attempt => [attempt.agent, attempt.reviewer, attempt.result]))
  assert.equal(after.tasks.T3.validations.at(-1).evidence, before.tasks.T3.validations.at(-1).evidence)
  assert.deepEqual(after.tasks.T4.executionAuthorization, { ...before.tasks.T4.executionAuthorization, scope: 'phase:F2' })
  assert.equal(after.authorizations.at(-1).scope, 'phase:F2')
  assert.equal(after.authorizations.at(-1).authorizationId, before.authorizations.at(-1).authorizationId)
  assert.equal(after.tasks.T4.taskPlan.phaseId, 'F2')
  assert.equal(after.tasks.T4.taskPlan.phaseBinding.phaseId, 'F2')
  assert.ok(hasCurrentTaskPlan(after, after.tasks.T4))
  assert.ok(hasCurrentTaskScope(after, after.tasks.T4, 1))
  assert.deepEqual(contractDrift(after, { plan: JSON.parse(readFileSync(after.plan.source, 'utf8')) }),
    { available: true, planFields: [], tasks: [] })
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
  assert.equal(readFileSync(join(applied.backup, 'state.json'), 'utf8'), snapshot[0])
  assert.equal(readFileSync(join(applied.backup, 'original-events.ndjson'), 'utf8'), snapshot[1])
  assert.equal(JSON.parse(f.snapshot()[1].trim().split('\n').at(-1)).type, 'phase_reordered')
  f.ok('start', 'T4', '--agent', 'executor-dependente')
  f.ok('review', 'T4', '--agent', 'reviewer-dependente')
  f.ok('validate', 'T4', '--ok', '--evidence', 'Dependência e resultado conferidos após a reordenação', '--cwd', f.project)
  f.ok('done', 'T4')
  assert.equal(f.state().tasks.T4.state, 'done')
})

test('reordenar fases recusa trabalho ativo e ordem que contraria dependências', t => {
  const f = fixture(t)
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks.find(task => task.id === 'T1').deps = ['T3']
  writeFileSync(f.planPath, JSON.stringify(plan))
  f.ok('sync-plan', '--plan', f.planPath)
  const before = f.snapshot()
  f.rejects(/dependencies|dependências/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
  f.planPhase(); f.ok('start', 'T3', '--agent', 'executor')
  const active = f.snapshot()
  f.rejects(/active|open|ativo|abert/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), active)
})

test('reordenar fases considera dependências históricas mesmo se a fonte divergir', t => {
  const f = fixture(t), plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks.find(task => task.id === 'T1').deps = ['T3']
  writeFileSync(f.planPath, JSON.stringify(plan)); f.ok('sync-plan', '--plan', f.planPath)
  f.ok('skip', 'T1', '--reason', 'Entrega dispensada')
  plan.tasks.find(task => task.id === 'T1').deps = []
  writeFileSync(f.planPath, JSON.stringify(plan))
  const before = f.snapshot()
  f.rejects(/T1 <- T3/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
})

test('reordenar fases exige sincronizar novas tarefas e definições de fase ausentes', t => {
  const f = fixture(t), original = JSON.parse(readFileSync(f.planPath, 'utf8'))
  const expanded = structuredClone(original)
  expanded.tasks.push({ ...expanded.tasks[0], id: 'T1a', deps: ['T1'], summary: 'Conferir a nova entrega antes da execução.' })
  writeFileSync(f.planPath, JSON.stringify(expanded))
  const before = f.snapshot()
  f.rejects(/Synchronize the source plan/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
  const missingPhases = structuredClone(original)
  delete missingPhases.phases
  writeFileSync(f.planPath, JSON.stringify(missingPhases))
  const legacy = f.state()
  legacy.plan.planningMode = 'task'
  f.save(legacy)
  const legacyBefore = f.snapshot()
  f.rejects(/Synchronize the phase definitions/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), legacyBefore)
})

test('reordenar fases recusa estado sem definições de fase', t => {
  const f = fixture(t), legacy = f.state()
  delete legacy.plan.phases
  f.save(legacy)
  const before = f.snapshot()
  f.rejects(/Phase order|phase|fase/i, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
})

test('reordenar fases recusa preparação ligada a destino ausente', t => {
  const f = fixture(t), other = join(f.runDir, 'task-id-preparation.json')
  try { symlinkSync(join(f.root, 'destino-ausente'), other, process.platform === 'win32' ? 'junction' : 'file') }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('A criação de link exige suporte e permissão no sistema')
    throw error
  }
  assert.equal(existsSync(other), false)
  const before = f.snapshot()
  f.rejects(/Another renumbering is pending/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
})

test('reordenar fases reconhece ativação interrompida mesmo após outro trabalho começar', t => {
  const f = fixture(t); f.planPhase()
  const preload = join(f.root, 'interrupt-phase.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { resolve } from 'node:path';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (resolve(to) === ${JSON.stringify(join(f.runDir, 'state.json'))}) {
    rename(from, to); process.exit(74);
  }
  return rename(from, to);
};`)
  const interrupted = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'reorder-phases', '--order', 'F2,F1', '--confirmed-by-user')
  assert.equal(interrupted.status, 74)
  assert.equal(f.state().phaseIdMigrations.length, 1)
  f.ok('start', 'T3', '--agent', 'executor')
  const before = f.snapshot()
  const preview = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--dry-run').stdout)
  assert.equal(preview.interrupted.activated, true)
  assert.deepEqual(f.snapshot(), before)
  const invalid = f.state()
  invalid.phaseIdMigrations[0].order = ['F1', 'F2']
  f.save(invalid)
  const invalidSnapshot = f.snapshot()
  f.rejects(/Invalid renumbering preparation/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), invalidSnapshot)
  writeFileSync(join(f.runDir, 'state.json'), before[0])
  const refuseRemoval = join(f.root, 'refuse-receipt-removal.mjs')
  writeFileSync(refuseRemoval, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const remove = fs.rmSync;
fs.rmSync = (path, ...args) => {
  if (String(path).endsWith('phase-order-preparation.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
  return remove(path, ...args);
};
syncBuiltinESMExports();`)
  const retained = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(refuseRemoval).href}`.trim() },
    'reorder-phases', '--order', 'F2,F1', '--confirmed-by-user')
  assert.equal(retained.status, 0, retained.stdout + retained.stderr)
  assert.equal(JSON.parse(retained.stdout).alreadyApplied, true)
  assert.equal(readFileSync(join(f.runDir, 'phase-order-preparation.json'), 'utf8').length > 0, true)
  assert.deepEqual(f.snapshot(), before)
  const recovered = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--confirmed-by-user').stdout)
  assert.equal(recovered.alreadyApplied, true)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(f.state().tasks.T3.state, 'running')
  assert.equal(f.state().phaseIdMigrations.length, 1)
})

test('reordenar fases na ordem já aplicada não cria backup nem altera eventos', t => {
  const f = fixture(t), before = f.snapshot()
  for (const flags of [['--dry-run'], ['--confirmed-by-user']]) {
    const result = JSON.parse(f.ok('reorder-phases', '--order', 'F1,F2', ...flags).stdout)
    assert.equal(result.alreadyApplied, true)
    assert.equal(result.applied, false)
    assert.deepEqual(f.snapshot(), before)
  }
  assert.equal(readdirSync(f.runDir).includes('task-id-backups'), false)
})

test('preparação interrompida retoma somente a ordem original sem repetir o histórico', t => {
  const f = fixture(t), before = f.snapshot(), preload = join(f.root, 'interrupt-phase-before.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { resolve } from 'node:path';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (resolve(to) === ${JSON.stringify(join(f.runDir, 'state.json'))}) process.exit(74);
  return rename(from, to);
};`)
  const interrupted = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'reorder-phases', '--order', 'F2,F1', '--confirmed-by-user')
  assert.equal(interrupted.status, 74)
  assert.deepEqual(f.snapshot(), before)
  f.rejects(/Another renumbering is pending/, 'renumber-tasks', '--map', mapping, '--dry-run')
  f.rejects(/pending.*original order/, 'reorder-phases', '--dry-run')
  f.rejects(/pending.*original order/, 'reorder-phases', '--order', 'F1,F2', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
  const preview = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--dry-run').stdout)
  assert.equal(preview.interrupted.resumable, true)
  const applied = JSON.parse(f.ok('reorder-phases', '--order', 'F2,F1', '--confirmed-by-user').stdout)
  assert.equal(applied.applied, true)
  assert.equal(applied.backup, preview.interrupted.backup)
  assert.equal(f.state().phaseIdMigrations.length, 1)
  assert.equal(f.snapshot()[1].trim().split('\n').map(JSON.parse).filter(event => event.type === 'phase_reordered').length, 1)
})

test('preparação de fases interrompida não retoma após alteração do histórico', t => {
  const f = fixture(t), preload = join(f.root, 'interrupt-before-phase-state.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { resolve } from 'node:path';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (resolve(to) === ${JSON.stringify(join(f.runDir, 'state.json'))}) process.exit(74);
  return rename(from, to);
};`)
  const interrupted = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'reorder-phases', '--order', 'F2,F1', '--confirmed-by-user')
  assert.equal(interrupted.status, 74)
  f.ok('note', 'T3', '--text', 'Informação acrescentada antes da retomada')
  const before = f.snapshot()
  f.rejects(/cannot resume.*changed/, 'reorder-phases', '--order', 'F2,F1', '--dry-run')
  assert.deepEqual(f.snapshot(), before)
})

for (const lang of ['en', 'pt-BR']) test(`renumeração preserva plano e estado quando falta espaço e retoma em ${lang}`, t => {
  const f = fixture(t), before = f.snapshot(), originalPlan = readFileSync(f.planPath, 'utf8')
  const preload = join(f.root, 'disk-full-plan.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...args) => {
  if (String(file).includes('-renumbered-') && String(file).endsWith('.tmp')) {
    write(file, '{"partial":');
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  }
  return write(file, ...args);
};`)
  const failed = f.cliWithEnv({ PRUMO_LANG: lang, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space/ : /Espaço em disco insuficiente/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
  const recovered = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user').stdout)
  assert.equal(recovered.applied, true)
  assert.equal(f.state().plan.source, recovered.source)
})

for (const lang of ['en', 'pt-BR']) test(`cópias de preparação da renumeração sem espaço param com aviso traduzido em ${lang}`, t => {
  // As cópias de segurança da renumeração (estado, eventos, plano original) também podem esbarrar em disco cheio;
  // a pessoa recebe o aviso traduzido em vez do erro cru, e o estado ativo continua o anterior.
  const f = fixture(t), before = f.snapshot()
  const preload = join(f.root, 'disk-full-backup.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const copy = fs.copyFileSync;
fs.copyFileSync = (from, to, ...args) => {
  if (String(to).includes('task-id-backups')) throw Object.assign(new Error('ENOSPC: no space left on device, copyfile'), { code: 'ENOSPC' });
  return copy(from, to, ...args);
};
syncBuiltinESMExports();`)
  const failed = f.cliWithEnv({ PRUMO_LANG: lang, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, lang === 'en' ? /Insufficient disk space while writing .*task-id-backups/ : /Espaço em disco insuficiente ao gravar .*task-id-backups/)
  assert.doesNotMatch(failed.stderr, /\n\s+at |Node\.js v/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user').stdout).applied, true)
})

test('prévia e aplicação confirmam o resultado somente depois da ativação no disco', t => {
  const f = fixture(t), before = f.snapshot()
  const preview = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--dry-run').stdout)
  assert.equal(preview.dryRun, true)
  assert.equal(preview.applied, false)
  assert.deepEqual(f.snapshot(), before)
  const applied = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user').stdout)
  assert.equal(applied.dryRun, false)
  assert.equal(applied.applied, true)
  assert.equal(applied.source, f.state().plan.source)
  assert.equal(readFileSync(join(applied.backup, 'state.json'), 'utf8'), before[0])
  assert.ok(applied.message)
  assert.notEqual(applied.message, preview.message)
})

test('preparações inválidas ou ligadas são recusadas sem gravar nem seguir caminhos externos', t => {
  const f = fixture(t), receipt = join(f.runDir, 'task-id-preparation.json'), before = f.snapshot()
  for (const pending of [{ backupId: '../externo' }, { backupId: randomUUID(), beforeDigest: 4, mapping: {} },
    { backupId: randomUUID(), beforeDigest: 'digest', mapping: null }]) {
    writeFileSync(receipt, JSON.stringify(pending))
    const rejected = f.rejects(/Invalid renumbering preparation/, 'renumber-tasks', '--map', mapping, '--dry-run')
    assert.equal(JSON.parse(rejected.stdout).applied, false)
    assert.deepEqual(f.snapshot(), before)
  }
  rmSync(receipt)
  const target = join(f.root, 'destino-preservado')
  mkdirSync(target)
  writeFileSync(join(target, 'evidencia.txt'), 'Não alterar arquivos fora da preparação')
  symlinkSync(target, receipt, process.platform === 'win32' ? 'junction' : 'dir')
  f.rejects(/diretórios ligados/, 'renumber-tasks', '--map', mapping, '--dry-run')
  rmSync(receipt)
  const backupId = randomUUID(), backup = join(f.runDir, 'task-id-backups', backupId)
  mkdirSync(backup, { recursive: true })
  symlinkSync(target, join(backup, 'state.json'), process.platform === 'win32' ? 'junction' : 'dir')
  const beforeDigest = createHash('sha256').update(before[0]).update(readFileSync(f.planPath)).update(before[1]).digest('hex')
  writeFileSync(receipt, JSON.stringify({ backupId, beforeDigest, mapping: Object.fromEntries(mapping.split(',').map(pair => pair.split('='))) }))
  f.rejects(/diretórios ligados/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  rmSync(join(backup, 'state.json'))
  rmdirSync(backup)
  symlinkSync(target, backup, process.platform === 'win32' ? 'junction' : 'dir')
  f.rejects(/diretórios ligados/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.deepEqual(f.snapshot(), before)
  assert.deepEqual(readdirSync(target), ['evidencia.txt'])
})

for (const different of [false, true]) test(`falha ao limpar o recibo conserva a ativação e permite ${different ? 'um mapa diferente' : 'confirmar o resultado sem repetir'}`, t => {
  const f = fixture(t), receipt = join(f.runDir, 'task-id-preparation.json'), preload = join(f.root, 'recibo-ocupado.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const remove = fs.rmSync;
fs.rmSync = (path, options) => {
  if (String(path) === ${JSON.stringify(receipt)}) throw Object.assign(new Error('Recibo ocupado'), { code: 'EACCES' });
  return remove(path, options);
};
syncBuiltinESMExports();`)
  const first = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.equal(first.status, 0, first.stdout + first.stderr)
  assert.equal(JSON.parse(first.stdout).applied, true)
  const before = f.snapshot()
  if (!different) {
    const stillOccupied = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
      'renumber-tasks', '--map', mapping, '--confirmed-by-user')
    assert.equal(stillOccupied.status, 0, stillOccupied.stdout + stillOccupied.stderr)
    assert.equal(JSON.parse(stillOccupied.stdout).alreadyApplied, true)
    assert.deepEqual(f.snapshot(), before)
  }
  const next = JSON.parse(f.ok('renumber-tasks', '--map', different ? 'T1=T2,T2=T1' : mapping, '--confirmed-by-user').stdout)
  assert.equal(next.applied, different)
  assert.equal(f.state().taskIdMigrations.length, different ? 2 : 1)
  if (!different) {
    assert.equal(next.alreadyApplied, true)
    assert.deepEqual(f.snapshot(), before)
  }
})

test('erro inesperado na preparação permanece diagnosticável sem confirmar uma gravação inexistente', t => {
  const f = fixture(t), before = f.snapshot(), preload = join(f.root, 'erro-inesperado.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const copy = fs.copyFileSync;
fs.copyFileSync = (from, to, ...args) => {
  if (String(to).endsWith('state.json')) throw new TypeError('Defeito inesperado na copia');
  return copy(from, to, ...args);
};
syncBuiltinESMExports();`)
  const failure = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.notEqual(failure.status, 0)
  assert.match(failure.stderr, /TypeError: Defeito inesperado na copia/)
  assert.equal(failure.stdout, '')
  assert.deepEqual(f.snapshot(), before)
  const preview = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--dry-run').stdout)
  assert.equal(preview.interrupted.resumable, true)
  assert.equal(JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user').stdout).applied, true)
})

for (const stage of ['antes', 'depois', 'abrupta', 'resultado']) test(`interrupção ${stage} da ativação é reconhecida sem repetir uma troca já gravada`, t => {
  const f = fixture(t), before = f.snapshot(), preload = join(f.root, 'interromper.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
import { resolve } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
const originalLog = console.log;
console.log = (...args) => {
  if (${JSON.stringify(stage)} === 'resultado' && String(args[0]).includes('"applied": true')) process.exit(74);
  return originalLog(...args);
};
fs.renameSync = (from, to) => {
  if (resolve(to) === ${JSON.stringify(join(f.runDir, 'state.json'))}) {
    if (${JSON.stringify(stage)} === 'depois') rename(from, to);
    if (${JSON.stringify(stage)} === 'abrupta') process.kill(process.pid, 'SIGKILL');
    if (${JSON.stringify(stage)} !== 'resultado') process.exit(74);
  }
  return rename(from, to);
};
syncBuiltinESMExports();`)
  const interrupted = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  if (stage === 'abrupta') assert.notEqual(interrupted.status, 0)
  else assert.equal(interrupted.status, 74)
  assert.equal(interrupted.stdout, '', 'Uma gravação interrompida não pode imprimir sucesso')
  const afterInterruption = f.snapshot()
  const activated = ['depois', 'resultado'].includes(stage)
  if (!activated) assert.deepEqual(afterInterruption, before)
  const preview = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--dry-run').stdout)
  assert.equal(preview.interrupted.activated, activated)
  assert.equal(preview.interrupted.resumable, !activated)
  assert.deepEqual(f.snapshot(), afterInterruption)
  if (stage === 'resultado') {
    const recoveryPreload = join(f.root, 'interromper-confirmacao.mjs')
    writeFileSync(recoveryPreload, `const log = console.log;
console.log = (...args) => {
  if (String(args[0]).includes('"alreadyApplied": true')) process.exit(74);
  return log(...args);
};`)
    const interruptedAgain = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(recoveryPreload).href}`.trim() },
      'renumber-tasks', '--map', mapping, '--confirmed-by-user')
    assert.equal(interruptedAgain.status, 74)
    assert.equal(interruptedAgain.stdout, '')
    assert.deepEqual(f.snapshot(), afterInterruption)
  }
  const recovered = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user').stdout)
  assert.equal(recovered.applied, !activated)
  assert.equal(recovered.backup, preview.interrupted.backup)
  assert.equal(f.state().tasks.T1.previousTaskId, 'T3')
  assert.equal(f.state().taskIdMigrations.length, 1)
  assert.equal(f.snapshot()[1].trim().split('\n').map(JSON.parse).filter(event => event.type === 'task_renumbered').length, 1)
  assert.equal(readdirSync(join(f.runDir, 'task-id-backups')).length, 1)
})

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'prumo-renumber-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), project = join(home, 'project'), plans = join(root, 'plans')
  mkdirSync(root); mkdirSync(project); mkdirSync(plans)
  writeFileSync(join(project, 'check.cjs'), "require('node:assert/strict').equal(1, 1)\n")
  const planPath = join(root, 'plan.json')
  const validation = [{ kind: 'functional', run: 'node check.cjs', expect: 'A entrega mantém o comportamento aprovado' }]
  writeFileSync(planPath, JSON.stringify({ name: 'Renumeração sem alterar entregas', planningMode: 'phase', maxAgents: 4,
    phases: [{ id: 'F1', title: 'Verificar qualidade' }, { id: 'F2', title: 'Publicar' }], tasks: [
      { id: 'T1', title: 'Publicar artefatos', phase: 'F2', validation },
      { id: 'T2', title: 'Conferir publicação', phase: 'F2', validation },
      { id: 'T3', title: 'Corrigir qualidade', phase: 'F1', validation },
      { id: 'T4', title: 'Conferir qualidade', phase: 'F1', deps: ['T3'], validation },
    ] }))
  const env = { ...process.env, PRUMO_ROOT: root, PRUMO_HOME: home, PRUMO_LANG: 'en' }
  const cliWithEnv = (overrides, ...args) => spawnSync(process.execPath, [engine, ...args], { cwd: project, env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true })
  const cli = (...args) => cliWithEnv({}, ...args)
  const ok = (...args) => { const result = cli(...args); assert.equal(result.status, 0, result.stdout + result.stderr); return result }
  const rejects = (pattern, ...args) => { const result = cli(...args); assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, pattern); return result }
  ok('init', '--plan', planPath, '--run', 'renumber')
  ok('authorize', '--scope', 'run', '--confirmed-by-user')
  const runDir = join(root, '.specs', 'graph', 'renumber'), statePath = join(runDir, 'state.json')
  const state = () => JSON.parse(readFileSync(statePath, 'utf8'))
  const save = value => writeFileSync(statePath, JSON.stringify(value))
  const snapshot = () => [readFileSync(statePath, 'utf8'), readFileSync(join(runDir, state().eventLog ?? 'events.ndjson'), 'utf8')]
  const planPhase = () => {
    ok('begin-phase-discussion', 'F1')
    const round = state().phaseWorkflows.F1.discussionAttempts.at(-1)
    const discovery = { research: [{ source: 'Contrato aprovado', findings: 'Critérios da qualidade conferidos' }],
      questions: [{ question: 'Preservar os critérios aprovados?', answer: 'Sim.', channel: 'chat-fallback', round: 1,
        roundId: round.roundId, ...(round.confirmsContract ? { confirmsContract: round.confirmsContract } : {}) }],
      coverage: { problem: 'Qualidade precisa de verificação', affected: 'Usuários', outcome: 'Entrega aprovada',
        currentBehavior: 'Conferido', desiredBehavior: 'Critérios atendidos', rules: 'Revisão independente', exceptions: 'Nenhuma',
        scope: 'Qualidade', acceptance: 'A entrega mantém o comportamento aprovado' }, decisions: [], deferred: [],
      executionBoundary: { deferredToExecutor: round.targets, prematureTaskWork: [] }, closure: 'Sem dúvida pendente',
      roundId: round.roundId, nonce: round.nonce }
    const discoveryPath = join(root, 'discovery.json'); writeFileSync(discoveryPath, JSON.stringify(discovery))
    ok('finish-phase-discussion', 'F1', '--context', discoveryPath)
    ok('plan-phase', 'F1', '--agent', 'planner')
    const planning = state().phaseWorkflows.F1.planningAttempts.at(-1)
    for (const id of planning.targets) writeFileSync(join(plans, `task-plan-${id}.json`), JSON.stringify({
      research: [{ source: 'Contrato aprovado', findings: 'Critérios conferidos' }], decisions: [],
      steps: ['Preservar o comportamento aprovado e executar sua verificação'],
      verification: [{ criterion: 'A entrega mantém o comportamento aprovado', check: 1 }], openQuestions: [],
      phaseBinding: { phaseId: 'F1', discussionRoundId: planning.discussionRoundId, plannerRound: planning.n },
      unresolvedInputs: planning.requiredInputs[id],
    }))
    ok('finish-phase-planning', 'F1', '--plan-dir', plans)
  }
  return { root, project, runDir, planPath, ok, rejects, state, save, snapshot, planPhase, cliWithEnv }
}

test('legado concluído e divergências históricas permitem prévia e aplicação sem reabrir contratos', t => {
  const f = fixture(t), state = f.state()
  state.tasks.T3.state = 'done'
  state.tasks.T3.attempts = [
    { n: 1, agent: 'executor-legado', startedAt: '2026-01-01T10:00:00Z' },
    { n: 2, agent: 'executor-final', startedAt: '2026-01-01T11:00:00Z', endedAt: '2026-01-01T12:00:00Z', result: 'done' },
  ]
  state.tasks.T4.state = 'skipped'
  state.tasks.T4.attempts = [{ n: 1, startedAt: '2026-01-01T09:00:00Z' }]
  f.save(state)
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  for (const task of plan.tasks.filter(task => ['T3', 'T4'].includes(task.id))) {
    task.validationMode = 'inspection'
    task.inspectionReason = 'Contrato histórico preservado após normalização do plano'
  }
  writeFileSync(f.planPath, JSON.stringify(plan))
  const before = f.snapshot(), source = readFileSync(f.planPath, 'utf8')
  const preview = f.ok('renumber-tasks', '--map', mapping, '--dry-run')
  assert.deepEqual(JSON.parse(preview.stdout).blockers, [])
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), source)
  assert.equal(readdirSync(f.runDir).includes('task-id-backups'), false)
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const after = f.state()
  assert.equal(after.tasks.T1.state, 'done')
  assert.deepEqual(after.tasks.T1.attempts, state.tasks.T3.attempts)
  assert.deepEqual(after.tasks.T2.attempts, state.tasks.T4.attempts)
  assert.equal(after.tasks.T1.validationMode, state.tasks.T3.validationMode)
  assert.equal(after.tasks.T2.inspectionReason, state.tasks.T4.inspectionReason)
  assert.equal(after.phaseWorkflows.F1.state, state.phaseWorkflows.F1.state)
  assert.equal(after.phaseWorkflows.F2.state, state.phaseWorkflows.F2.state)
  const afterPlan = JSON.parse(readFileSync(after.plan.source, 'utf8'))
  assert.equal(afterPlan.tasks.find(task => task.id === 'T1').validationMode, 'inspection')
  assert.deepEqual(contractDrift(after, { plan: afterPlan, preserveCompleted: true }).tasks, [])
  const beforeStatus = f.snapshot()
  const status = f.ok('status')
  assert.doesNotMatch(status.stdout, /migration required|run sync-plan/)
  assert.deepEqual(f.snapshot(), beforeStatus)
})

for (const lang of ['en', 'pt-BR']) test(`prévia lista trabalho realmente aberto com diagnóstico em ${lang}, sem gravação ou stack trace`, t => {
  const f = fixture(t), state = f.state()
  state.tasks.T1.state = 'failed'
  state.tasks.T1.attempts = [{ n: 3, startedAt: '2026-01-01T10:00:00Z' }]
  f.save(state)
  const before = f.snapshot(), plan = readFileSync(f.planPath, 'utf8')
  const result = f.cliWithEnv({ PRUMO_LANG: lang }, 'renumber-tasks', '--map', mapping, '--dry-run')
  assert.notEqual(result.status, 0)
  const preview = JSON.parse(result.stdout)
  assert.equal(preview.mapping.T1, 'T3')
  assert.equal(preview.blockers.length, 1)
  assert.match(preview.blockers[0], /T1.*3/)
  assert.match(result.stderr, lang === 'en' ? /\[prumo\] ERROR:.*T1 attempt 3/ : /\[prumo\] ERRO:.*T1 tentativa 3/)
  assert.doesNotMatch(result.stdout + result.stderr, /AssertionError|triggerUncaughtException|at renumberTasks/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), plan)
  assert.equal(readdirSync(f.runDir).includes('task-id-backups'), false)
})

test('evidência JSON inválida é recusada sem stack trace nem troca do estado ativo', t => {
  const f = fixture(t), originalState = readFileSync(join(f.runDir, 'state.json'), 'utf8')
  const originalPlan = readFileSync(f.planPath, 'utf8'), eventsPath = join(f.runDir, 'events.ndjson')
  const originalEvents = readFileSync(eventsPath, 'utf8')
  for (const file of [f.planPath, join(f.runDir, 'state.json'), eventsPath]) {
    writeFileSync(file, '{JSON inválido')
    const before = readFileSync(join(f.runDir, 'state.json'), 'utf8')
    const result = f.rejects(/\[prumo\] ERROR: Invalid JSON/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
    assert.doesNotMatch(result.stderr, /SyntaxError|triggerUncaughtException|at JSON.parse/)
    assert.equal(readFileSync(join(f.runDir, 'state.json'), 'utf8'), before)
    writeFileSync(join(f.runDir, 'state.json'), originalState)
    writeFileSync(f.planPath, originalPlan)
    writeFileSync(eventsPath, originalEvents)
  }
})

test('divergência atual lista tarefa e campo que o sync-plan pode sincronizar', t => {
  const f = fixture(t), plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks[0].title = 'Contrato pendente aprovado na fonte'
  writeFileSync(f.planPath, JSON.stringify(plan))
  const before = f.snapshot()
  const preview = f.rejects(/T1: title.*sync-plan --dry-run/, 'renumber-tasks', '--map', mapping, '--dry-run')
  assert.match(JSON.parse(preview.stdout).blockers.join(';'), /T1: title/)
  assert.doesNotMatch(preview.stderr, /AssertionError|at renumberTasks/)
  const sync = f.ok('sync-plan', '--plan', f.planPath, '--dry-run')
  assert.match(sync.stdout, /T1/)
  assert.match(sync.stdout, /updated 1|atualizadas 1/)
  assert.deepEqual(f.snapshot(), before)
})

test('migrate detecta legado terminal, preserva backup anterior e registra somente encerramento comprovado', t => {
  const f = fixture(t), state = f.state()
  state.tasks.T3.state = 'done'
  state.tasks.T3.attempts = [
    { n: 1, agent: 'executor-legado', startedAt: '2026-01-01T10:00:00Z' },
    { n: 2, startedAt: '2026-01-01T11:00:00Z', endedAt: '2026-01-01T12:00:00Z', result: 'done' },
  ]
  f.save(state)
  const previousBackup = join(f.runDir, 'state.pre-migrate-v1.json')
  writeFileSync(previousBackup, 'Backup anterior precisa permanecer intacto')
  const before = f.snapshot()
  const check = f.ok('migrate', '--check')
  assert.match(check.stdout, /legacy terminal attempts: 1/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readdirSync(f.runDir).some(path => path.includes('-legacy-')), false)
  f.ok('migrate')
  const after = f.state(), attempt = after.tasks.T3.attempts[0]
  assert.equal(attempt.endedAt, state.tasks.T3.attempts[1].startedAt)
  assert.equal(attempt.result, 'legacy-superseded')
  assert.deepEqual(attempt.legacyClosure, { type: 'next-attempt', attempt: 2, context: { version: 1, resultAdded: true, appliedEndedAt: state.tasks.T3.attempts[1].startedAt } })
  assert.equal(after.tasks.T3.state, 'done')
  assert.deepEqual(after.phaseWorkflows, state.phaseWorkflows)
  assert.equal(readFileSync(previousBackup, 'utf8'), 'Backup anterior precisa permanecer intacto')
  const backup = readdirSync(f.runDir).find(path => path.includes('-legacy-'))
  assert.equal(readFileSync(join(f.runDir, backup), 'utf8'), before[0])
  const events = f.snapshot()[1].trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events.at(-1).type, 'legacy_attempts_repaired')
  assert.equal(events.at(-1).repairs[0].owner, 'T3')
  assert.ok(f.snapshot()[1].startsWith(before[1]))
  const migrated = f.snapshot(), files = readdirSync(f.runDir).sort()
  f.ok('migrate')
  assert.deepEqual(f.snapshot(), migrated)
  assert.deepEqual(readdirSync(f.runDir).sort(), files)
})

test('migração sem evidência preserva o legado e continua permitindo renumerar tarefa terminal', t => {
  const f = fixture(t), state = f.state()
  state.tasks.T3.state = 'done'
  state.tasks.T3.attempts = [{ n: 1, startedAt: '2026-01-01T10:00:00Z' }]
  f.save(state)
  const before = f.snapshot(), files = readdirSync(f.runDir).sort()
  assert.match(f.ok('migrate', '--check').stdout, /0 can be closed.*1 lack evidence/)
  assert.match(f.ok('migrate').stdout, /lack closing evidence: T3 #1/)
  assert.deepEqual(f.snapshot(), before)
  assert.deepEqual(readdirSync(f.runDir).sort(), files)
  f.ok('renumber-tasks', '--map', mapping, '--dry-run')
  assert.deepEqual(f.snapshot(), before)
})

test('prévia identifica decisão global divergente e recusa fonte indisponível sem stack trace', t => {
  const f = fixture(t), plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.name = 'Decisão global aprovada diferente'
  writeFileSync(f.planPath, JSON.stringify(plan))
  const before = f.snapshot()
  const drift = f.rejects(/plan: name.*sync-plan --dry-run/, 'renumber-tasks', '--map', mapping, '--dry-run')
  assert.match(JSON.parse(drift.stdout).blockers.join(';'), /plan: name/)
  assert.deepEqual(f.snapshot(), before)
  rmSync(f.planPath)
  const missing = f.rejects(/Cannot access renumbering evidence/, 'renumber-tasks', '--map', mapping, '--dry-run')
  assert.doesNotMatch(missing.stderr, /at readPlan|triggerUncaughtException/)
  assert.deepEqual(f.snapshot(), before)
})

test('migração sem log antigo usa somente o início posterior e cria seu evento de auditoria', t => {
  const f = fixture(t), state = f.state()
  state.tasks.T3.state = 'done'
  state.tasks.T3.attempts = [{ n: 1, startedAt: '2026-01-01T10:00:00Z' },
    { n: 2, startedAt: '2026-01-01T11:00:00Z', endedAt: '2026-01-01T12:00:00Z' }]
  f.save(state)
  rmSync(join(f.runDir, 'events.ndjson'))
  assert.match(f.ok('migrate', '--check').stdout, /legacy terminal attempts: 1/)
  assert.equal(readdirSync(f.runDir).includes('events.ndjson'), false)
  f.ok('migrate')
  assert.equal(f.state().tasks.T3.attempts[0].endedAt, state.tasks.T3.attempts[1].startedAt)
  const events = f.snapshot()[1].trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'legacy_attempts_repaired')
})

for (const lang of ['en', 'pt-BR']) for (const previous of ['{"schemaVersion":0}', '{"partial":'])
  test(`cópia anterior ${previous.includes('partial') ? 'truncada' : 'válida'} da migração com reparo histórico em ${lang}`, t => {
    // A cópia anterior é mantida como está; só uma cópia ilegível (por exemplo, truncada por disco cheio) gera o aviso
    // de que a cópia válida do estado anterior é a nova.
    const f = fixture(t), state = f.state()
    state.schemaVersion = 0
    state.tasks.T3.state = 'done'
    state.tasks.T3.attempts = [{ n: 1, startedAt: '2026-01-01T10:00:00Z' },
      { n: 2, startedAt: '2026-01-01T11:00:00Z', endedAt: '2026-01-01T12:00:00Z' }]
    f.save(state)
    const schemaBackup = join(f.runDir, 'state.pre-migrate-v1.json')
    writeFileSync(schemaBackup, previous)
    const before = f.snapshot()
    const result = f.cliWithEnv({ PRUMO_LANG: lang }, 'migrate')
    assert.equal(result.status, 0, result.stderr)
    const backup = readdirSync(f.runDir).find(path => path.includes('-legacy-'))
    assert.equal(readFileSync(join(f.runDir, backup), 'utf8'), before[0])
    assert.equal(readFileSync(schemaBackup, 'utf8'), previous)
    const warning = lang === 'en'
      ? `WARNING: previous migration backup ${schemaBackup} is not valid JSON (possibly truncated) and was kept unchanged; the state before this migration was saved to ${join(f.runDir, backup)}`
      : `AVISO: a cópia anterior da migração ${schemaBackup} não é JSON válido (pode estar truncada) e foi mantida sem alteração; o estado anterior a esta migração foi salvo em ${join(f.runDir, backup)}`
    assert.equal(result.stdout.includes(warning), previous.includes('partial'), result.stdout)
  })

test('migração de esquema com reparo histórico também preserva backup anterior e recibo original', t => {
  const f = fixture(t), state = f.state()
  state.schemaVersion = 0
  state.tasks.T3.state = 'done'
  state.tasks.T3.attempts = [{ n: 1, startedAt: '2026-01-01T10:00:00Z' },
    { n: 2, startedAt: '2026-01-01T11:00:00Z', endedAt: '2026-01-01T12:00:00Z' }]
  f.save(state)
  writeFileSync(join(f.runDir, 'state.pre-migrate-v1.json'), 'Backup da migração anterior')
  const before = f.snapshot()
  f.ok('migrate')
  const backup = readdirSync(f.runDir).find(path => path.includes('-legacy-'))
  assert.equal(readFileSync(join(f.runDir, backup), 'utf8'), before[0])
  assert.equal(readFileSync(join(f.runDir, 'state.pre-migrate-v1.json'), 'utf8'), 'Backup da migração anterior')
  assert.equal(f.state().schemaVersion, 1)
  assert.equal(f.state().tasks.T3.attempts[0].endedAt, state.tasks.T3.attempts[1].startedAt)
  const event = JSON.parse(f.snapshot()[1].trim().split('\n').at(-1))
  assert.equal(event.type, 'schema_migrate')
  assert.equal(event.legacyAttemptRepairs[0].owner, 'T3')
})

test('renumerar tarefas troca ciclos preservando três tentativas, revisão independente e plano dependente executável', t => {
  const f = fixture(t)
  f.planPhase()
  for (let attempt = 1; attempt <= 3; attempt++) {
    f.ok('start', 'T3', '--agent', `executor-${attempt}`)
    f.ok('review', 'T3', '--agent', `reviewer-${attempt}`)
    f.ok('validate', 'T3', attempt < 3 ? '--failed' : '--ok', '--evidence', `Critérios conferidos na tentativa ${attempt}`, '--cwd', f.project)
    if (attempt < 3) {
      f.ok('fail', 'T3', '--reason', 'A correção ainda precisa atender ao critério aprovado')
      f.ok('retry', 'T3')
    } else f.ok('done', 'T3')
  }
  const before = f.state(), filesBefore = f.snapshot(), originalPlan = readFileSync(f.planPath, 'utf8')
  assert.equal(before.tasks.T3.state, 'done')
  assert.equal(before.tasks.T3.attempts.length, 3)
  assert.deepEqual(before.tasks.T4.taskPlan.unresolvedInputs.map(input => input.task), ['T3'])
  assert.ok(hasCurrentTaskPlan(before, before.tasks.T4))
  assert.ok(hasCurrentTaskScope(before, before.tasks.T4, 1))
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T4.effective, 'ready')
  const preview = f.ok('renumber-tasks', '--map', mapping, '--dry-run')
  assert.match(preview.stdout, /T1/)
  assert.deepEqual(f.snapshot(), filesBefore)
  f.rejects(/confirmed-by-user/, 'renumber-tasks', '--map', mapping)
  assert.deepEqual(f.snapshot(), filesBefore)
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const after = f.state()
  assert.deepEqual(Object.values(after.tasks).filter(task => task.phase === 'F1').map(task => task.id).sort(), ['T1', 'T2'])
  assert.deepEqual(Object.values(after.tasks).filter(task => task.phase === 'F2').map(task => task.id).sort(), ['T3', 'T4'])
  assert.equal(after.tasks.T1.title, before.tasks.T3.title)
  assert.equal(after.tasks.T1.state, 'done')
  assert.equal(after.tasks.T1.previousTaskId, 'T3')
  assert.match(f.ok('status').stdout, /T3 → T1/)
  assert.deepEqual(after.tasks.T1.attempts.map(attempt => [attempt.n, attempt.agent, attempt.result, attempt.startedAt, attempt.endedAt]),
    before.tasks.T3.attempts.map(attempt => [attempt.n, attempt.agent, attempt.result, attempt.startedAt, attempt.endedAt]))
  assert.deepEqual(after.tasks.T1.validations.map(receipt => [receipt.ok, receipt.token, receipt.attempt, receipt.agent]),
    before.tasks.T3.validations.map(receipt => [receipt.ok, receipt.token, receipt.attempt, receipt.agent]))
  assert.deepEqual(after.tasks.T2.deps, ['T1'])
  assert.deepEqual(after.tasks.T2.taskPlan.unresolvedInputs.map(input => input.task), ['T1'])
  assert.deepEqual(after.phaseWorkflows.F1.planningAttempts.at(-1).targets, ['T1', 'T2'])
  assert.deepEqual(after.phaseWorkflows.F1.discovery.executionBoundary.deferredToExecutor, ['T1', 'T2'])
  assert.equal(after.phaseWorkflows.F1.state, before.phaseWorkflows.F1.state)
  assert.equal(after.phaseWorkflows.F1.discussionAttempts.length, before.phaseWorkflows.F1.discussionAttempts.length)
  assert.equal(after.phaseWorkflows.F1.planningAttempts.length, before.phaseWorkflows.F1.planningAttempts.length)
  assert.deepEqual(after.tasks.T2.executionAuthorization, before.tasks.T4.executionAuthorization)
  assert.ok(hasCurrentTaskPlan(after, after.tasks.T2))
  assert.ok(hasCurrentTaskScope(after, after.tasks.T2, 1))
  assert.equal(executionInputReceipt(after, after.tasks.T2).inputs[0].task, 'T1')
  assert.equal(JSON.parse(f.ok('graph').stdout).derived.T2.effective, 'ready')
  assert.deepEqual(contractDrift(after, { plan: JSON.parse(readFileSync(after.plan.source, 'utf8')) }), { available: true, planFields: [], tasks: [] })
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
  const backup = after.taskIdMigrations.at(-1).backup
  assert.equal(readFileSync(join(backup, 'state.json'), 'utf8'), filesBefore[0])
  assert.equal(readFileSync(join(backup, 'original-events.ndjson'), 'utf8'), filesBefore[1])
  assert.equal(readFileSync(join(backup, 'original-plan.json'), 'utf8'), originalPlan)
  assert.deepEqual(JSON.parse(readFileSync(join(backup, 'mapping.json'), 'utf8')), { T1: 'T3', T2: 'T4', T3: 'T1', T4: 'T2' })
  assert.equal(readFileSync(join(f.runDir, 'events.ndjson'), 'utf8'), filesBefore[1])
  assert.equal(JSON.parse(f.snapshot()[1].trim().split('\n').at(-1)).type, 'task_renumbered')
  assert.equal(readdirSync(join(f.runDir, 'task-id-backups')).length, 1)
  f.ok('start', 'T2', '--agent', 'executor-dependente')
  assert.equal(f.state().tasks.T2.state, 'running')
  assert.equal(f.state().tasks.T2.attempts[0].inputReceipt[0].task, 'T1')
  f.ok('review', 'T2', '--agent', 'revisor-dependente')
  f.ok('validate', 'T2', '--ok', '--evidence', 'Recibo da dependência e comportamento aprovados após renumerar', '--cwd', f.project)
  f.ok('done', 'T2')
  const completed = f.state(), firstLog = f.snapshot()[1]
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const restored = f.state(), restoredEvents = f.snapshot()[1].trim().split('\n').map(line => JSON.parse(line))
  assert.equal(restored.taskIdMigrations.length, 2)
  assert.equal(restored.tasks.T3.state, 'done')
  assert.equal(restored.tasks.T3.attempts.length, 3)
  assert.equal(restored.tasks.T4.state, 'done')
  assert.deepEqual(restored.tasks.T3.attempts.map(attempt => [attempt.agent, attempt.startedAt, attempt.endedAt]),
    completed.tasks.T1.attempts.map(attempt => [attempt.agent, attempt.startedAt, attempt.endedAt]))
  assert.deepEqual(restored.tasks.T4.validations.map(receipt => [receipt.token, receipt.agent, receipt.at, receipt.ok]),
    completed.tasks.T2.validations.map(receipt => [receipt.token, receipt.agent, receipt.at, receipt.ok]))
  assert.equal(restored.tasks.T4.attempts[0].inputReceipt[0].task, 'T3')
  assert.equal(readFileSync(join(f.runDir, completed.eventLog), 'utf8'), firstLog)
  assert.equal(restoredEvents.length, firstLog.trim().split('\n').length + 1)
  assert.equal(restoredEvents.at(-1).type, 'task_renumbered')
  assert.equal(restoredEvents.filter(event => event.type === 'task_done' && event.task === 'T3').length, 1)
  assert.equal(restoredEvents.filter(event => event.type === 'task_done' && event.task === 'T4').length, 1)
  assert.deepEqual(contractDrift(restored, { plan: JSON.parse(readFileSync(restored.plan.source, 'utf8')) }), { available: true, planFields: [], tasks: [] })
})

test('renumeração recusa estados e rodadas abertos sem alterar estado ou eventos', t => {
  const f = fixture(t), initial = f.state()
  // Estados sintéticos isolam cada proteção sem iniciar processos ou modificar uma execução real.
  const cases = [
    value => { value.tasks.T3.state = 'running' },
    value => { value.tasks.T3.state = 'reviewing' },
    value => { value.tasks.T3.state = 'planning' },
    value => { value.tasks.T3.state = 'discussing' },
    value => { value.tasks.T3.state = 'failed'; value.tasks.T3.attempts = [{ startedAt: '2026-01-01' }] },
    value => { value.tasks.T3.discussionAttempts = [{ startedAt: '2026-01-01' }] },
    value => { value.tasks.T3.planningAttempts = [{ startedAt: '2026-01-01' }] },
    value => { value.phaseWorkflows.F1.discussionAttempts = [{ startedAt: '2026-01-01' }] },
    value => { value.phaseWorkflows.F1.planningAttempts = [{ startedAt: '2026-01-01' }] },
  ]
  for (const change of cases) {
    const value = structuredClone(initial); change(value); f.save(value)
    const before = f.snapshot()
    f.rejects(/active work|open .*round|attempt .*no ending/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
    assert.deepEqual(f.snapshot(), before)
  }
})

test('renumeração recusa divergência do plano e identificador removido sem alterar a execução', t => {
  const f = fixture(t)
  const originalPlan = readFileSync(f.planPath, 'utf8'), changed = JSON.parse(originalPlan)
  changed.tasks[0].title = 'Contrato ainda não sincronizado'
  writeFileSync(f.planPath, JSON.stringify(changed))
  let before = f.snapshot()
  f.rejects(/Synchronize the source plan.*T1: title/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), JSON.stringify(changed))
  writeFileSync(f.planPath, originalPlan)
  const state = f.state()
  state.removedTasks = { T5: { id: 'T5', title: 'Entrega removida', removedAt: '2026-01-01' } }
  f.save(state)
  before = f.snapshot()
  f.rejects(/removed identifier.*T5/, 'renumber-tasks', '--map', 'T1=T5', '--confirmed-by-user')
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
})

test('prévia em estado legado não executa migração implícita e recusa formato futuro', t => {
  const f = fixture(t), initial = f.state()
  for (const schemaVersion of [0, 999]) {
    const value = { ...initial, schemaVersion }; f.save(value)
    const before = f.snapshot()
    f.rejects(/Migrate the legacy state|newer schema/, 'renumber-tasks', '--map', mapping, '--dry-run')
    assert.deepEqual(f.snapshot(), before)
  }
})

test('renumeração preserva a recusa de um plano cujo contrato já estava obsoleto', t => {
  const f = fixture(t); f.planPhase()
  const state = f.state()
  state.tasks.T4.taskPlan.scope = 'contrato-anterior'
  f.save(state)
  assert.equal(hasCurrentTaskPlan(f.state(), f.state().tasks.T4), false)
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const after = f.state()
  assert.equal(after.tasks.T2.taskPlan.scope, 'contrato-anterior')
  assert.equal(hasCurrentTaskPlan(after, after.tasks.T2), false)
  assert.equal(hasCurrentTaskScope(after, after.tasks.T2, 1), false)
})

for (const directory of ['task-id-backups', 'plans']) test(`renumeração recusa diretório ligado em ${directory} sem escrever no destino`, t => {
  const f = fixture(t), target = join(f.root, 'destino-do-link')
  mkdirSync(target)
  const location = directory === 'plans' ? join(dirname(f.runDir), directory) : join(f.runDir, directory)
  symlinkSync(target, location, process.platform === 'win32' ? 'junction' : 'dir')
  const before = f.snapshot(), originalPlan = readFileSync(f.planPath, 'utf8')
  f.rejects(/diretórios ligados/, 'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
  assert.deepEqual(readdirSync(target), [])
})

test('falha na troca atômica mantém estado, fonte e log anteriores ativos e libera o próximo comando', t => {
  const f = fixture(t), before = f.snapshot(), originalPlan = readFileSync(f.planPath, 'utf8')
  const preload = join(f.root, 'falha-state.mjs')
  writeFileSync(preload, `import fs from 'node:fs';
    import { resolve } from 'node:path';
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (resolve(to) === ${JSON.stringify(join(f.runDir, 'state.json'))})
        throw Object.assign(new Error('Falha isolada na troca final do estado'), { code: 'EIO' });
      return rename(from, to);
    };
  `)
  const failure = f.cliWithEnv({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim() },
    'renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.notEqual(failure.status, 0)
  assert.equal(JSON.parse(failure.stdout).applied, false)
  assert.match(failure.stdout + failure.stderr, /Falha isolada na troca final/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(readFileSync(f.planPath, 'utf8'), originalPlan)
  assert.equal(f.state().eventLog, undefined)
  assert.equal(f.state().plan.source, f.planPath)
  const preparedPlans = readdirSync(join(dirname(f.runDir), 'plans')).filter(file => file.includes('renumbered'))
  assert.equal(preparedPlans.length, 1)
  assert.equal(readdirSync(join(f.runDir, 'task-id-backups')).length, 1)
  const recoveryPreview = JSON.parse(f.ok('renumber-tasks', '--map', mapping, '--dry-run').stdout)
  assert.equal(recoveryPreview.applied, false)
  assert.equal(recoveryPreview.interrupted.activated, false)
  assert.equal(recoveryPreview.interrupted.resumable, true)
  const graph = JSON.parse(f.ok('graph').stdout)
  assert.equal(graph.tasks.T1.title, JSON.parse(originalPlan).tasks[0].title)
  f.ok('note', 'T3', '--text', 'A execução anterior permanece utilizável após a falha')
  assert.equal(f.state().plan.source, f.planPath)
  assert.ok(f.snapshot()[1].startsWith(before[1]))
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  assert.equal(f.state().tasks.T1.previousTaskId, 'T3')
})

for (const lang of ['en', 'pt-BR']) test(`sync-plan cita a fonte da execução e avisa sobre o plano com o nome original após renumerar (${lang})`, t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('authorize', '--scope', 'phase:F1', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'executor')
  f.ok('review', 'T3', '--agent', 'reviewer')
  f.ok('validate', 'T3', '--ok', '--evidence', 'Critérios e resultado conferidos', '--cwd', f.project)
  f.ok('done', 'T3')
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const renumbered = f.state().plan.source
  assert.notEqual(renumbered, f.planPath)
  const run = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan', '--plan', f.planPath, '--dry-run')
  const output = run.stdout + run.stderr
  assert.ok(output.includes(JSON.stringify(renumbered)), output)
  assert.match(output, lang === 'en' ? /differs in fields: phase, title/ : /difere nos campos: phase, title/)
  assert.match(output, lang === 'en' ? /not the plan this run uses as its source/ : /não é o plano que a execução usa como fonte/)
  // Contraprova: o plano fonte da própria execução não gera o aviso.
  const own = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan', '--plan', renumbered, '--dry-run')
  assert.doesNotMatch(own.stdout + own.stderr, lang === 'en' ? /not the plan this run uses/ : /não é o plano que a execução usa/)
})

for (const lang of ['en', 'pt-BR']) test(`sync-plan que grava com outro plano não afirma que ele não é a fonte (${lang})`, t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('authorize', '--scope', 'phase:F1', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'executor')
  f.ok('review', 'T3', '--agent', 'reviewer')
  f.ok('validate', 'T3', '--ok', '--evidence', 'Critérios e resultado conferidos', '--cwd', f.project)
  f.ok('done', 'T3')
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const run = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan', '--plan', f.planPath, '--confirm-invalidation')
  const output = run.stdout + run.stderr
  assert.equal(run.status, 0, output)
  assert.equal(f.state().plan.source, f.planPath)
  assert.match(output, lang === 'en' ? /differs in fields/ : /difere nos campos/)
  assert.doesNotMatch(output, lang === 'en' ? /not the plan this run uses/ : /não é o plano que a execução usa/)
})

for (const lang of ['en', 'pt-BR']) test(`sync-plan sem --plan avisa que o plano com o nome original não é mais lido após renumerar (${lang})`, t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('authorize', '--scope', 'phase:F1', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'executor')
  f.ok('review', 'T3', '--agent', 'reviewer')
  f.ok('validate', 'T3', '--ok', '--evidence', 'Critérios e resultado conferidos', '--cwd', f.project)
  f.ok('done', 'T3')
  const warning = lang === 'en' ? /plan file with the original name .* still exists and is not read by sync-plan/ : /arquivo de plano com o nome original .* ainda existe e o sync-plan não o lê/
  // Contraprova: antes de renumerar, o arquivo com o nome original é a própria fonte e não há aviso.
  assert.doesNotMatch(f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan').stdout, warning)
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const renumbered = f.state().plan.source
  // Editar o arquivo com o nome original não muda o que a execução compara; a saída precisa apontar o arquivo certo.
  const original = JSON.parse(readFileSync(f.planPath, 'utf8'))
  original.tasks.find(task => task.id === 'T2').title = 'Título editado no arquivo errado'
  writeFileSync(f.planPath, JSON.stringify(original))
  const matches = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan')
  assert.equal(matches.status, 0, matches.stdout + matches.stderr)
  assert.match(matches.stdout, lang === 'en' ? /already matches plan/ : /já corresponde ao plano/)
  assert.match(matches.stdout, warning)
  assert.ok(matches.stdout.includes(JSON.stringify(f.planPath)) && matches.stdout.includes(JSON.stringify(renumbered)), matches.stdout)
  // Na recusa sem mudança de estado a saída cita a fonte, o campo divergente e o arquivo com o nome original.
  const source = JSON.parse(readFileSync(renumbered, 'utf8'))
  source.tasks.find(task => task.id === 'T1').title = 'Título divergente da tarefa concluída'
  writeFileSync(renumbered, JSON.stringify(source))
  const refused = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan')
  assert.equal(refused.status, 0, refused.stdout + refused.stderr)
  assert.match(refused.stdout, lang === 'en' ? /no state changes; plan differs for preserved tasks: T1/ : /nenhum estado alterado; o plano difere nas tarefas concluídas preservadas: T1/)
  assert.match(refused.stdout, lang === 'en' ? /Preserved task T1 differs in fields: title/ : /Tarefa preservada T1 difere nos campos: title/)
  assert.ok(refused.stdout.includes(JSON.stringify(renumbered)), refused.stdout)
  assert.match(refused.stdout, warning)
  // Sem o arquivo com o nome original no disco não há o que avisar.
  rmSync(f.planPath)
  assert.doesNotMatch(f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan').stdout, warning)
  // Sem a cópia do estado anterior no backup o nome original é desconhecido; o sync-plan continua respondendo.
  writeFileSync(f.planPath, JSON.stringify(original))
  rmSync(join(f.state().taskIdMigrations.at(-1).backup, 'state.json'))
  const unknown = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan')
  assert.equal(unknown.status, 0, unknown.stdout + unknown.stderr)
  assert.doesNotMatch(unknown.stdout, warning)
})

test('sync-plan pela cópia central não manda editar um arquivo-fonte que não existe mais', t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('authorize', '--scope', 'phase:F1', '--confirmed-by-user')
  f.ok('start', 'T3', '--agent', 'executor')
  f.ok('review', 'T3', '--agent', 'reviewer')
  f.ok('validate', 'T3', '--ok', '--evidence', 'Critérios e resultado conferidos', '--cwd', f.project)
  f.ok('done', 'T3')
  const plan = JSON.parse(readFileSync(f.planPath, 'utf8'))
  plan.tasks.find(task => task.id === 'T3').title = 'Título divergente da tarefa concluída'
  const central = join(f.root, '.specs', 'graph', 'plans', 'plan.json')
  mkdirSync(dirname(central), { recursive: true })
  writeFileSync(central, JSON.stringify(plan))
  rmSync(f.planPath)
  const run = f.cliWithEnv({}, 'sync-plan', '--dry-run')
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.match(run.stdout, /Preserved task T3 differs in fields: title/)
  assert.doesNotMatch(run.stdout, /not the plan this run uses as its source/)
})

for (const lang of ['en', 'pt-BR']) test(`sync-plan com --plan para outro arquivo após renumerar não manda editar a fonte que ele substitui (${lang})`, t => {
  const f = fixture(t)
  f.planPhase()
  f.ok('renumber-tasks', '--map', mapping, '--confirmed-by-user')
  const renumbered = f.state().plan.source
  const warning = lang === 'en' ? /plan file with the original name/ : /arquivo de plano com o nome original/
  // O plano informado em --plan passa a ser a fonte da execução; apontar o arquivo renumerado seria a orientação errada.
  const third = join(f.root, 'terceiro.plan.json')
  writeFileSync(third, readFileSync(renumbered, 'utf8'))
  const preview = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan', '--plan', third, '--dry-run')
  assert.equal(preview.status, 0, preview.stdout + preview.stderr)
  assert.doesNotMatch(preview.stdout + preview.stderr, warning)
  const swapped = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan', '--plan', third)
  assert.equal(swapped.status, 0, swapped.stdout + swapped.stderr)
  assert.doesNotMatch(swapped.stdout + swapped.stderr, warning)
  assert.equal(f.state().plan.source, third)
  // Depois da troca a fonte não veio da renumeração; o aviso não volta a cada sync-plan.
  const later = f.cliWithEnv({ PRUMO_LANG: lang }, 'sync-plan')
  assert.equal(later.status, 0, later.stdout + later.stderr)
  assert.doesNotMatch(later.stdout + later.stderr, warning)
  assert.ok(!(later.stdout + later.stderr).includes(JSON.stringify(renumbered)), later.stdout)
})

// Fases mudam de posição por reorder-phases; renumber-tasks só troca identificadores de tarefa.
for (const lang of ['en', 'pt-BR']) test(`renumber-tasks com par de fases aponta reorder-phases em ${lang}`, t => {
  const f = fixture(t), before = f.snapshot()
  const result = f.cliWithEnv({ PRUMO_LANG: lang }, 'renumber-tasks', '--map', 'F1=F2', '--dry-run')
  assert.equal(result.status, 1, result.stdout + result.stderr)
  const output = result.stdout + result.stderr
  assert.match(output, lang === 'en' ? /reorder-phases --order <phases> --dry-run/ : /reorder-phases --order <fases> --dry-run/)
  assert.match(output, /T1=T2/)
  if (lang === 'pt-BR') assert.doesNotMatch(output, /use reorder-phases/)
  assert.deepEqual(f.snapshot(), before)
  const tasks = f.cliWithEnv({ PRUMO_LANG: lang }, 'renumber-tasks', '--map', 'T9', '--dry-run')
  assert.equal(tasks.status, 1)
  assert.doesNotMatch(tasks.stdout + tasks.stderr, /reorder-phases/)
})
