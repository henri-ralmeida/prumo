import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

// Marca o caminho de uma gravação que falhou, para que o aviso traduzido de falta de espaço diga onde o comando parou;
// o Node não informa o caminho em erros de escrita.
export function writingPath(path, write) {
  try { return write() } catch (error) {
    error.prumoWritePath = path
    throw error
  }
}

// O chamador mantém o bloqueio da execução. Nunca apague o destino para contornar um bloqueio.
export function writeAtomicState(file, contents, { validateJson = false } = {}) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, contents, { flag: 'wx' })
    if (validateJson) {
      const written = fs.readFileSync(temporary, 'utf8')
      JSON.parse(written)
      if (written !== contents) throw new Error('Temporary JSON differs from the intended content')
    }
    // Quem reaproveita o conteúdo gravado compara esta identidade com a do destino para saber se ainda é o mesmo arquivo.
    const identity = fs.statSync(temporary, { bigint: true })
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, file); return identity }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 4) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt)
      }
    }
  /* c8 ignore next -- O laço sempre retorna ou lança; esta passagem até catch não é executável. */
  } catch (error) {
    if (['ENOSPC', 'EDQUOT'].includes(error?.code)) error.prumoAtomicFile = file
    throw error
  /* c8 ignore next -- O fim do catch é inalcançável após o relançamento; o finally continua testado. */
  } finally {
    // Preserve o erro original caso o Windows também bloqueie o arquivo temporário.
    try { fs.rmSync(temporary, { force: true }) } catch {}
  }
}
