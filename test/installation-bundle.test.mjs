import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { installationBundle } from '../scripts/installation-bundle.mjs'

test('a cópia instalada nos agentes leva tudo o que o motor importa e abre sozinha', t => {
  const files = installationBundle('en'), names = new Set(files.map(([name]) => name.replaceAll('\\', '/')))
  const missing = files.filter(([name]) => name.endsWith('.mjs')).flatMap(([name, bytes]) =>
    [...bytes.toString().matchAll(/^(?:import|export)\b[^'"\n]*from '(\.[^']+)'/gm)]
      .map(match => join(dirname(name), match[1]).replaceAll('\\', '/')).filter(path => !names.has(path)).map(path => `${name} -> ${path}`))
  assert.deepEqual(missing, [], 'Sem um arquivo importado, nenhum comando do Prumo abre no agente')

  const root = mkdtempSync(join(tmpdir(), 'prumo-bundle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, bytes] of files) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), bytes) }
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'engine.mjs'), '--help'], { encoding: 'utf8', windowsHide: true })
  assert.equal(run.status, 0, run.stderr)
})
