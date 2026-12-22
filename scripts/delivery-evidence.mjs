import { constants, lstatSync, openSync, closeSync, fstatSync, realpathSync, readSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { insideTouches, externalTouchPaths } from './task-scope.mjs'
import { safeRepositoryPath, gitInventoryPath, evidenceLocation, gitDirectoryEvidence } from './git-directory-evidence.mjs'
import { tr } from './i18n.mjs'

const MAX_FILE = 1024 * 1024, MAX_TOTAL = 8 * MAX_FILE
const MAX_TRAVERSAL = 4096
// O erro carrega a medida que estourou o limite para que o motor explique tarefa, contagem, limite e saída.
const limitError = (message, readingLimit) => Object.assign(new Error(message), { readingLimit })
const mib = bytes => Number((bytes / MAX_FILE).toFixed(1)) + ' MiB'
export function readingLimitMessage(taskId, error) {
  const limit = error?.readingLimit
  if (!limit) return error?.message
  if (limit.kind === 'traversal') return tr('Task {0}: delivery scan visited {1} entries under touches without Git, above the reading limit of {2}; narrow the task touches to the folders it changes, or run it in a Git repository', taskId, limit.count, limit.limit)
  if (limit.kind === 'file') return tr('Task {0}: text file {1} has {2}, above the per-file reading limit of {3}; narrow the task touches so the file is outside them, or split the file', taskId, limit.path, mib(limit.count), mib(limit.limit))
  return tr('Task {0}: text evidence under touches reached {1} at {2}, above the reading limit of {3}; narrow the task touches to the folders it changes, or split the task', taskId, mib(limit.count), limit.path, mib(limit.limit))
}
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const safeEvidencePath = safeRepositoryPath
export function assertEvidenceContract(task) {
  const touches = (task.touches ?? []).filter(path => !externalTouchPaths(task).includes(path))
  if (task.deliveries !== undefined && !Array.isArray(task.deliveries)) throw new Error('deliveries must be an array')
  for (const path of task.deliveries ?? []) {
    safeEvidencePath(path)
    if (!insideTouches(path, touches)) throw new Error('Deliveries must be inside approved touches')
  }
  const rules = task.textRules
  if (rules !== undefined) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules) || Object.keys(rules).some(key => !['patterns', 'exceptions'].includes(key))) throw new Error('Invalid textRules')
    if (rules.patterns !== undefined && (!Array.isArray(rules.patterns) || rules.patterns.length > 64 || rules.patterns.some(value => typeof value !== 'string' || !value.trim() || value.length > 128 || /[\x00-\x1f]/.test(value)))) throw new Error('textRules.patterns requires bounded literal strings')
    if (rules.exceptions !== undefined && (!Array.isArray(rules.exceptions) || rules.exceptions.length > 64)) throw new Error('Invalid textRules.exceptions')
    for (const item of rules.exceptions ?? []) {
      if (!item || Object.keys(item).some(key => !['path', 'line', 'identifier'].includes(key)) || typeof item.identifier !== 'string' || !item.identifier.trim() || item.identifier.length > 128 || !Number.isSafeInteger(item.line) || item.line < 0) throw new Error('Exceptions require path, line (0 for filename) and identifier')
      safeEvidencePath(item.path)
      if (!insideTouches(item.path, touches)) throw new Error('Text exceptions must be inside approved touches')
    }
  }
  const numeric = task.numericProvenance
  if (numeric !== undefined) {
    if (!numeric || Object.keys(numeric).some(key => !['manifest', 'sources'].includes(key)) || !Array.isArray(numeric.sources) || !numeric.sources.length || numeric.sources.length > 64) throw new Error('numericProvenance requires manifest and approved sources')
    safeEvidencePath(numeric.manifest)
    if (!insideTouches(numeric.manifest, touches)) throw new Error('Provenance manifest must be inside approved touches')
    numeric.sources.forEach(safeEvidencePath)
  }
}
function readSafe(root, path, budget, allowLargeBinary = false) {
  path = safeEvidencePath(path)
  root = realpathSync(root)
  const absolute = resolve(root, path)
  // safeEvidencePath excludes absolute paths and parent traversal before resolution.
  let current = root
  for (const part of path.split('/')) {
    current = resolve(current, part)
    if (lstatSync(current).isSymbolicLink()) throw new Error(`Evidence link refused: ${path}`)
  }
  // Windows file IDs can exceed Number's integer precision. Compare exact IDs.
  const expected = lstatSync(absolute, { bigint: true })
  if (!expected.isFile()) throw new Error(`Evidence is not a regular file: ${path}`)
  const fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  // }finally sem separador evita um ramo de whitespace no V8; o fechamento continua incondicional.
  try {
    const stat = fstatSync(fd, { bigint: true })
    if (stat.dev !== expected.dev || stat.ino !== expected.ino || realpathSync(absolute) !== absolute) throw new Error(`Evidence path changed: ${path}`)
    if (!stat.isFile() || (!allowLargeBinary && stat.size > MAX_FILE) ||
        (!allowLargeBinary && budget.bytes + Number(stat.size) > MAX_TOTAL)) throw new Error(`Evidence reading limit: ${path}`)
    const unchanged = bytes => {
      const after = fstatSync(fd, { bigint: true }), location = lstatSync(evidenceLocation(root, path), { bigint: true })
      if (after.dev !== stat.dev || after.ino !== stat.ino || location.dev !== stat.dev || location.ino !== stat.ino ||
          after.size !== stat.size || BigInt(bytes) !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs)
        throw new Error(`Evidence changed during capture: ${path}`)
    }
    if (stat.size > MAX_FILE) {
      // Hash large binary deliveries in bounded chunks; a digest is identity evidence, not content approval.
      const chunk = Buffer.alloc(64 * 1024), digest = createHash('sha256'), decoder = new TextDecoder('utf-8', { fatal: true })
      let bytes = 0, binary = false, count
      do {
        count = readSync(fd, chunk, 0, chunk.length, bytes)
        bytes += count
        if (BigInt(bytes) > stat.size) throw new Error(`Evidence changed during capture: ${path}`)
        const data = chunk.subarray(0, count)
        digest.update(data)
        if (!binary) {
          if (data.includes(0)) binary = true
          else { try { decoder.decode(data, { stream: true }) } catch { binary = true } }
        }
      } while (count)
      if (!binary) { try { decoder.decode() } catch { binary = true } }
      unchanged(bytes)
      if (!binary) throw limitError(`Evidence reading limit: ${path}; text exceeds 1 MiB and requires bounded independent inspection`, { kind: 'file', path, count: bytes, limit: MAX_FILE })
      return { binary: true, size: bytes, digest: digest.digest('hex'), digestMethod: 'sha256',
        identity: { device: stat.dev.toString(), inode: stat.ino.toString() } }
    }
    // Bound the actual read as well as stat: growth cannot allocate an unbounded buffer.
    const data = Buffer.alloc(MAX_FILE + 1)
    let bytes = 0, count
    do { count = readSync(fd, data, bytes, data.length - bytes, bytes); bytes += count } while (count && bytes < data.length)
    if (bytes > MAX_FILE) throw limitError(`Evidence reading limit: ${path}`, { kind: 'file', path, count: bytes, limit: MAX_FILE })
    if ((!allowLargeBinary || !(data.subarray(0, bytes).includes(0) || !isUtf8(data.subarray(0, bytes)))) &&
        (budget.bytes += bytes) > MAX_TOTAL) throw limitError(`Evidence reading limit: ${path}`, { kind: 'total', path, count: budget.bytes, limit: MAX_TOTAL })
    unchanged(bytes)
    return data.subarray(0, bytes)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Evidence changed during capture: ${path}`)
    throw error
  }finally { closeSync(fd) }
}
// Quem confere várias tarefas sem alterar arquivos entre elas (avisos de init e sync-plan) passa um Map por comando:
// a listagem do Git de cada projeto é feita uma vez e reaproveitada, com o mesmo resultado de listar a cada tarefa.
function gitFileList(cwd, inventory) {
  if (inventory?.has(cwd)) return inventory.get(cwd)
  const result = spawnSync('git', ['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: MAX_TOTAL })
  inventory?.set(cwd, result)
  return result
}
function deliveryFiles(task, cwd, inventory) {
  const touches = task.touches.filter(path => !externalTouchPaths(task).includes(path))
  const result = gitFileList(cwd, inventory)
  if (result.status !== 0) {
    const paths = []
    let visited = 0
    const walk = path => {
      if (++visited > MAX_TRAVERSAL) throw limitError('Delivery traversal exceeds reading limit', { kind: 'traversal', count: visited, limit: MAX_TRAVERSAL })
      path = safeEvidencePath(path)
      const absolute = resolve(cwd, path)
      let stat
      try { stat = lstatSync(absolute) } catch (error) { if (error.code === 'ENOENT') return; throw error }
      if (stat.isDirectory()) {
        for (const entry of readdirSync(absolute)) walk(path === '.' ? entry : path + '/' + entry)
      } else paths.push(path)
    }
    for (const path of touches) walk(path.replace(/[\\/]+$/, ''))
    return [...new Set([...paths, ...(task.deliveries ?? [])])].sort()
  }
  return [...new Set([...result.stdout.split('\0').filter(path => path && insideTouches(path, touches)), ...(task.deliveries ?? [])])].sort()
}
export function captureDelivery(task, cwd, content = false, declaredOnly = false, inventory) {
  cwd = task.project ?? cwd
  assertEvidenceContract(task)
  const externalPaths = externalTouchPaths(task)
  for (const path of externalPaths) {
    if (/^[A-Za-z]:(?![/\\])/.test(path) || /[\x00-\x1f]/.test(path) || path.replaceAll('\\', '/').split('/').includes('..'))
      throw new Error('Evidence paths must be safe repository-relative paths')
  }
  if (!(task.touches ?? []).length) return { files: {}, limitation: 'No approved file scope; identifier content check unavailable.' }
  if (!cwd) {
    if (task.deliveries?.length || task.numericProvenance) throw new Error('Declared evidence requires a recorded project cwd')
    return { files: {}, limitation: 'Project cwd unknown; identifier content check unavailable.' }
  }
  const paths = [...new Set((declaredOnly ? task.deliveries ?? [] : deliveryFiles(task, cwd, inventory)).map(declaredOnly ? safeEvidencePath : gitInventoryPath))]
  const budget = { bytes: 0 }, files = Object.create(null), nestedRepositories = []
  for (const path of paths) {
    try {
      if (lstatSync(evidenceLocation(cwd, path)).isDirectory()) {
        nestedRepositories.push(gitDirectoryEvidence(cwd, path, budget))
        continue
      }
      const data = readSafe(cwd, path, budget, true)
      files[path] = Buffer.isBuffer(data) ? { digest: hash(data.toString('base64')), ...(data.includes(0) || !isUtf8(data) ? { binary: true } : { lineHashes: data.toString('utf8').split(/\r?\n/).map(hash), ...(content ? { lines: data.toString('utf8').split(/\r?\n/) } : {}) }) } : data
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const limitations = []
  if (externalPaths.length) limitations.push('External paths are not captured by repository evidence; independent inspection is required.')
  if (nestedRepositories.length) limitations.push('Nested repository source text and ignored files require independent inspection.')
  if (Object.values(files).some(file => file.digestMethod === 'sha256')) limitations.push('Large binary files are fingerprinted in bounded memory, not inspected as text; independent inspection is required.')
  return { files, ...(externalPaths.length ? { externalPaths } : {}),
    ...(nestedRepositories.length ? { nestedRepositories } : {}), ...(limitations.length ? { limitation: limitations.join(' ') } : {}) }
}
// Mesmo critério de texto da captura (byte nulo ou UTF-8 inválido), lendo em blocos e sem calcular hash.
function isBinaryFile(absolute) {
  const fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const chunk = Buffer.alloc(64 * 1024), decoder = new TextDecoder('utf-8', { fatal: true })
    let count
    do {
      count = readSync(fd, chunk, 0, chunk.length, null)
      const data = chunk.subarray(0, count)
      if (data.includes(0)) return true
      try { decoder.decode(data, { stream: count > 0 }) } catch { return true }
    } while (count)
    return false
  } finally { closeSync(fd) }
}
// Aviso de init e sync-plan: os tamanhos bastam enquanto tudo cabe nos limites; só quando algum pode estourar os arquivos
// são lidos, uma vez por comando, para descartar binários. O mesmo Map do comando guarda o que já foi medido.
export function assertReadingLimit(task, cwd, inventory = new Map()) {
  cwd = task.project ?? cwd
  assertEvidenceContract(task)
  if (!cwd || !(task.touches ?? []).length) return
  const entries = []
  for (const path of new Set(deliveryFiles(task, cwd, inventory).map(gitInventoryPath))) {
    const key = 'size:' + resolve(cwd, path)
    try {
      if (!inventory.has(key)) {
        const absolute = evidenceLocation(cwd, path), stat = lstatSync(absolute)
        const entry = { absolute, size: stat.size, directory: stat.isDirectory() }
        if (entry.directory) {
          const budget = { bytes: 0 }
          gitDirectoryEvidence(cwd, path, budget)
          entry.size = budget.bytes
        }
        inventory.set(key, entry)
      }
      entries.push([path, inventory.get(key)])
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  if (entries.every(([, entry]) => entry.directory || entry.size <= MAX_FILE) &&
      entries.reduce((total, [, entry]) => total + entry.size, 0) <= MAX_TOTAL) return
  let total = 0
  for (const [path, entry] of entries) {
    if (!entry.directory && (entry.binary ??= isBinaryFile(entry.absolute))) continue
    if (!entry.directory && entry.size > MAX_FILE) throw limitError(`Evidence reading limit: ${path}`, { kind: 'file', path, count: entry.size, limit: MAX_FILE })
    if ((total += entry.size) > MAX_TOTAL) throw limitError(`Evidence reading limit: ${path}`, { kind: 'total', path, count: total, limit: MAX_TOTAL })
  }
}
function csharpFormattingText(text) {
  // Apenas a posicao de formato numerico deixa de ser metadado; comentarios e texto comum continuam inspecionados.
  let previousEnd = 0
  return text.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\$*("{3,})[\s\S]*?(?:\1|$)|'(?:\\.|[^'\\\r\n])*'|(?:\$@|@\$|@)"(?:""|[^"])*"|\$?"(?:\\.|[^"\\\r\n])*"/g, (token, raw, offset) => {
    const prefix = text.slice(previousEnd, offset)
    previousEnd = offset + token.length
    if (raw || !/^(?:\$@|@\$|@|\$)?"/.test(token)) return token
    const quote = token.indexOf('"'), content = token.slice(quote + 1, -1)
    if (/^[BCDEFGNPRX]\d+$/i.test(content) &&
        /\.\s*ToString\s*\(\s*$/.test(prefix) && /^\s*[,)]/.test(text.slice(offset + token.length)))
      return token.slice(0, quote + 1) + ' '.repeat(content.length) + '"'
    const interpolated = token.slice(0, quote).includes('$')
    const composite = /(?:^|[^\p{L}\p{N}_.])(?:(?:string|(?:System\.)?String)\s*\.\s*Format\s*\(\s*(?:[\p{L}_][\p{L}\p{N}_.]*\s*,\s*)?|(?:System\.)?Console\s*\.\s*Write(?:Line)?\s*\(\s*)$/u.test(prefix) && /^\s*,/.test(text.slice(offset + token.length))
    return token.replace(/(?<!\{)\{([^{}:"'\r\n]+):([BCDEFGNPRX]\d+)\}(?!\})/gi, (placeholder, expression, format) => {
      if (!interpolated && !(composite && /^\d+(?:\s*,\s*-?\d+)?$/.test(expression))) return placeholder
      return placeholder.slice(0, -format.length - 1) + ' '.repeat(format.length) + '}'
    })
  })
}
// A base guarda também os touches medidos: sem isso, um touch acrescentado depois pareceria inteiro novo.
export const captureBaseline = (task, cwd) => ({ ...captureDelivery(task, cwd), touches: [...(task.touches ?? [])] })
// Um touch declarado só comprova entrega no projeto aprovado quando algum arquivo dentro dele mudou desde o início da
// tentativa. Tentativas antigas sem baseline mantêm os touches declarados, pois não há como medir a mudança.
export function changedTouches(task, cwd) {
  let attempt = task.attempts?.at(-1)
  if (!attempt?.deliveryBaseline) return task.touches ?? []
  // A correção de uma tentativa reprovada entrega o conjunto: cada touch é comparado com a tentativa mais antiga da cadeia
  // que já o media. Base sem os touches gravados não prova o que mediu, e a comparação para antes dela.
  const baselines = [attempt.deliveryBaseline]
  while (attempt?.correctionOf < attempt?.n) {
    attempt = task.attempts.find(item => item.n === attempt.correctionOf)
    if (attempt?.deliveryBaseline) baselines.push(attempt.deliveryBaseline)
  }
  const current = captureDelivery(task, cwd)
  const digests = delivery => Object.fromEntries([...Object.entries(delivery.files ?? {}).map(([path, file]) => [path, file.digest]),
    ...(delivery.nestedRepositories ?? []).map(repository => [repository.path, repository.digest])])
  const after = digests(current), changes = new Map()
  const changedSince = baseline => {
    if (!changes.has(baseline)) {
      const before = digests(baseline)
      changes.set(baseline, [...new Set([...Object.keys(after), ...Object.keys(before)])].filter(path => after[path] !== before[path]))
    }
    return changes.get(baseline)
  }
  return (task.touches ?? []).filter(touch => {
    const gap = baselines.findIndex((baseline, index) => index > 0 && !baseline.touches?.includes(touch))
    return changedSince(baselines[(gap < 0 ? baselines.length : gap) - 1]).some(path => insideTouches(path, [touch]))
  })
}
export function assertReviewedDelivery(task, delivery) {
  const attempt = task.attempts?.at(-1)
  const reviewed = attempt?.reviewDelivery?.fingerprint ?? attempt?.reviewProgress?.deliveryFingerprint
  const content = attempt?.reviewDelivery?.contentFingerprint
  // A revisao acompanha o conteudo apresentado; commits equivalentes e entregas sem Git continuam validos.
  // Tentativas antigas sem identidade capturada preservam as exigencias de evidencia independente existentes.
  if (task.state === 'reviewing' && reviewed != null &&
      (content == null ? reviewed !== delivery.fingerprint : content !== delivery.contentFingerprint))
    throw new Error('Delivery changed since review; restore the reviewed content or inspect the current delivery and record review-progress (legacy criteria: block, then unblock --reviewer) before validating again')
}
export function checkDelivery(state, task, cwd) {
  cwd = task.project ?? cwd
  assertEvidenceContract(task)
  const baseline = task.attempts?.at(-1)?.deliveryBaseline
  if (!baseline && !task.deliveries?.length) return { fingerprint: null, binaryPaths: [], limitation: 'Legacy attempt has no content baseline or declared deliveries; identifier inspection unavailable.' }
  const current = captureDelivery(task, cwd, true, !baseline)
  const declaredPaths = new Set((task.deliveries ?? []).map(safeEvidencePath))
  const protectedIdentifiers = new Set([...Object.keys(state.tasks), state.run, state.plan.name, ...(task.textRules?.patterns ?? [])].filter(Boolean).map(value => value.toLowerCase()))
  const identifiers = [...new Set([...protectedIdentifiers, ...(state.plan.phases ?? []).map(phase => phase.id)].filter(Boolean).map(value => value.toLowerCase()))]
  // Cada expressão é compilada uma vez por conferência, não a cada linha: sem a flag g, test() não guarda posição
  // entre chamadas, então reaproveitá-la dá o mesmo resultado.
  const patterns = identifiers.map(identifier => [identifier, new RegExp('(^|[^\\p{L}\\p{N}])' +
    identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}\\p{N}])', 'iu')])
  const matches = (text, formattedText) => patterns.filter(([identifier, pattern]) =>
    pattern.test(protectedIdentifiers.has(identifier) ? text : formattedText)).map(([identifier]) => identifier)
  const findings = [], binaryPaths = []
  const report = (path, line, text, formattedText = text) => { for (const identifier of matches(text, formattedText)) {
    if (!(task.textRules?.exceptions ?? []).some(item => safeEvidencePath(item.path) === path && item.line === line && item.identifier.toLowerCase() === identifier)) findings.push({ path, line })
  } }
  for (const [path, file] of Object.entries(current.files)) {
    const old = baseline?.files?.[path]
    if (!old || old.digest !== file.digest || declaredPaths.has(path)) report(path, 0, path)
    if (file.binary) { binaryPaths.push(path); continue }
    if (old?.digest === file.digest && !declaredPaths.has(path)) continue
    const formattedLines = /\.cs$/i.test(path) ? csharpFormattingText(file.lines.join('\n')).split('\n') : file.lines
    const existing = new Map()
    for (const line of declaredPaths.has(path) ? [] : old?.lineHashes ?? []) existing.set(line, (existing.get(line) ?? 0) + 1)
    file.lines.forEach((line, index) => {
      const lineHash = hash(line)
      const count = existing.get(lineHash) ?? 0
      if (count) existing.set(lineHash, count - 1)
      else report(path, index + 1, line, formattedLines[index])
    })
  }
  if (findings.length) throw new Error('Delivery identifiers refused: ' + [...new Set(findings.map(item => `${item.path}:${item.line}`))].join(', '))
  const fingerprints = Object.fromEntries(Object.entries(current.files).map(([path, { lines, ...file }]) => [path, file]))
  // Entre revisoes, bytes identicos continuam equivalentes mesmo se o sistema substituir o arquivo.
  // A identidade fisica permanece no fingerprint original para detectar trocas durante a validacao.
  const contentFiles = Object.fromEntries(Object.entries(fingerprints).map(([path, { identity, ...file }]) => [path, file]))
  return { fingerprint: hash({ ...current, files: fingerprints }), contentFingerprint: hash({ ...current, files: contentFiles }), binaryPaths,
    ...(current.nestedRepositories ? { nestedRepositories: current.nestedRepositories } : {}),
    limitation: baseline ? current.limitation : 'Legacy attempt has no content baseline; only declared deliveries were checked.' }
}
function pointerValue(value, pointer) {
  if (typeof pointer !== 'string' || (pointer !== '' && !pointer.startsWith('/')) || /~(?![01])/.test(pointer)) throw new Error('Invalid provenance JSON pointer')
  for (const token of pointer === '' ? [] : pointer.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, token)) throw new Error('Provenance location does not exist')
    value = value[token]
  }
  return value
}
export function verifyNumericProvenance(task, cwd) {
  cwd = task.project ?? cwd
  if (!task.numericProvenance) return null
  assertEvidenceContract(task)
  const budget = { bytes: 0 }, documents = new Map()
  const read = path => {
    safeEvidencePath(path)
    if (!documents.has(path)) {
      const data = readSafe(cwd, path, budget)
      try { documents.set(path, { data: data.toString('base64'), value: JSON.parse(data.toString('utf8')) }) }
      catch { throw new Error(`Invalid provenance JSON: ${path}`) }
    }
    return documents.get(path).value
  }
  const manifest = read(task.numericProvenance.manifest)
  if (!Array.isArray(manifest.claims) || !manifest.claims.length || manifest.claims.length > 256) throw new Error('Numeric provenance requires nonempty bounded claims')
  for (const claim of manifest.claims) {
    if (!claim || !task.numericProvenance.sources.includes(claim.source) || !claim.result || !insideTouches(claim.result.source, task.touches)) throw new Error('Invalid or unapproved provenance reference')
    const source = pointerValue(read(claim.source), claim.pointer)
    let calculated
    if (claim.operation === 'value') calculated = source
    else if (claim.operation === 'count' && Array.isArray(source)) calculated = source.length
    else if (claim.operation === 'sum' && Array.isArray(source) && source.every(value => typeof value === 'number' && Number.isFinite(value))) calculated = source.reduce((total, value) => total + value, 0)
    else throw new Error('Provenance calculation requires value, array count or numeric array sum')
    const output = pointerValue(read(claim.result.source), claim.result.pointer)
    if (typeof calculated !== 'number' || !Number.isFinite(calculated) || calculated !== claim.value || output !== calculated) throw new Error('Numeric provenance result diverges from source or declared value')
  }
  return { fingerprint: hash([...documents].map(([path, document]) => [path, document.data])), claims: manifest.claims.length, method: 'declared-json-calculation' }
}
