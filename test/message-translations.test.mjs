import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'acorn'
import { createTranslator, messages } from '../scripts/i18n.mjs'

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url))
const translate = createTranslator(messages, 'pt-BR')
const SINKS = new Set(['die', 'log', 'errorLog', 'insist', 'Error', 'tr'])
// Ferramentas de quem mantém o pacote não falam com quem usa o Prumo.
const INTERNAL = /\.test\.mjs$|smoke|^(?:build-dashboard|check-package|release-guard|package-content)\.mjs$/

/** Devolve o texto fixo de uma mensagem com cada valor trocado por {}. */
function texts(node) {
  if (!node) return []
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : []
  if (node.type === 'TemplateLiteral') return [node.quasis.map(part => part.value.cooked).join('{}')]
  if (node.type === 'ConditionalExpression') return [...texts(node.consequent), ...texts(node.alternate)]
  if (node.type === 'LogicalExpression') return texts(node.right)
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const right = texts(node.right)
    return texts(node.left).flatMap(left => (right.length ? right : ['{}']).map(part => left + part))
  }
  return []
}
// A sintaxe de um comando, como "note <tarefa> --text", é igual nos dois idiomas.
const isSyntax = text => /^[a-z-]+(?: \[?(?:<|--))/.test(text)
const isSentence = text => /[A-Za-z]{3,}[^]* [^]*[A-Za-z]{3,}/.test(text.replace(/\{\d*\}/g, ''))
function untranslated(source) {
  const found = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(walk)
    if (['CallExpression', 'NewExpression'].includes(node.type) && SINKS.has(node.callee.name)) {
      for (const raw of texts(node.arguments[node.callee.name === 'insist' ? 1 : 0])) {
        const text = raw.trim().replace(/^\[prumo\] (?:ERROR: )?/, '')
        let index = 0
        const sample = text.replace(/\{\d*\}/g, () => 'V' + ++index)
        if (isSentence(text) && !isSyntax(text) && !Object.hasOwn(messages, text) && !Object.hasOwn(messages, raw) && translate(sample) === sample) found.push(`${node.loc.start.line}: ${text}`)
      }
    }
    for (const key in node) if (key !== 'loc') walk(node[key])
  }
  walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true }))
  return found
}

test('quem escolhe português não recebe mensagem do Prumo em inglês', () => {
  const missing = readdirSync(scripts).filter(name => name.endsWith('.mjs') && !INTERNAL.test(name))
    .flatMap(name => untranslated(readFileSync(scripts + name, 'utf8')).map(item => name + ':' + item))
  assert.deepEqual(missing, [], 'Acrescente estas mensagens em scripts/messages.json')
})

test('a conferência encontra mensagem nova sem tradução e ignora a sintaxe dos comandos', () => {
  const source = "die('This sentence has no translation'); die(`Unknown thing ${x} was never translated`); die('note <task> --text \"<text>\"'); log('A joined text without translation: ' + x)"
  assert.equal(untranslated(source).length, 3)
})
