import fs from 'node:fs'
import childProcess from 'node:child_process'
import { basename, dirname } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

// Preload de teste: conta leituras do state.json, listagens do Git e gravações de arquivos de descoberta de um comando
// do motor, para provar que o reaproveitamento evita trabalho repetido sem mudar o resultado. Não é distribuído.
const log = process.env.PRUMO_TEST_IO_LOG
const counts = { stateReads: 0, gitLsFiles: 0, discoveryWrites: 0 }
const read = fs.readFileSync, write = fs.writeFileSync, rename = fs.renameSync, stat = fs.statSync, spawn = childProcess.spawnSync
// Simula outro processo alterando arquivos em um ponto exato do comando, para provar que nada desatualizado é servido.
let change = process.env.PRUMO_TEST_IO_CHANGE ? JSON.parse(read(process.env.PRUMO_TEST_IO_CHANGE, 'utf8')) : null
const isState = file => basename(String(file)) === 'state.json' && basename(dirname(dirname(String(file)))) === 'graph'
const isArchive = file => /[\\/]discoveries[\\/][a-f0-9]{64}\.json$/.test(String(file))
function apply(moment) {
  if (change?.on !== moment) return
  const { changes } = change
  change = null
  for (const [path, contents] of Object.entries(changes)) contents === null ? fs.rmSync(path) : write(path, contents)
}
fs.readFileSync = function (file, ...args) {
  const result = read.call(this, file, ...args)
  if (isState(file)) { counts.stateReads++; apply('state-read') }
  if (isArchive(file)) apply('archive-read')
  return result
}
fs.writeFileSync = function (file, ...args) {
  if (/[\\/]discoveries[\\/][a-f0-9]{64}\.json\./.test(String(file))) counts.discoveryWrites++
  return write.call(this, file, ...args)
}
fs.renameSync = function (from, to, ...args) {
  const result = rename.call(this, from, to, ...args)
  if (isState(to)) apply('state-rename')
  return result
}
// Com a assinatura sempre diferente, cada leitura volta ao disco: é o comportamento anterior, usado como referência.
let unique = 0n
if (process.env.PRUMO_TEST_IO_NEVER_REUSE) fs.statSync = function (file, ...args) {
  const result = stat.call(this, file, ...args)
  return result && args[0]?.bigint && isState(file) ? Object.assign(Object.create(Object.getPrototypeOf(result)), result, { ctimeNs: ++unique }) : result
}
childProcess.spawnSync = function (command, args, ...rest) {
  if (command === 'git' && Array.isArray(args) && args.includes('ls-files')) counts.gitLsFiles++
  return spawn.call(this, command, args, ...rest)
}
syncBuiltinESMExports()
process.on('exit', () => { if (log) fs.appendFileSync(log, JSON.stringify(counts) + '\n') })
