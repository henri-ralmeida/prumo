import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GLOSSARY_NOTICE, SECURITY_GLOSSARY as glossary, explainClassification } from '../scripts/security-glossary.mjs'
import { AUDIT_SEVERITIES, SEVERITY_FLOOR_CLASSES } from '../scripts/security-audit.mjs'
import { messages } from '../scripts/i18n.mjs'

const explain = (kind, value, lang = 'pt-BR') => explainClassification(glossary, kind, value, lang)
const codes = table => Object.values(table).flatMap(names => Object.keys(names))

test('toda falha da lista oficial abre uma explicação completa nos dois idiomas', () => {
  const current = codes(glossary.types), all = [...current, ...codes(glossary.retired)]
  assert.equal(current.length, 957)
  assert.equal(new Set(all).size, all.length, 'Um código em duas famílias abriria a explicação errada')
  assert.deepEqual(Object.keys(glossary.details).filter(id => !all.includes(id)), [])
  for (const id of all) for (const lang of ['en', 'pt-BR']) {
    const help = explain('cwe', `CWE-${id}`, lang)
    assert.ok(help.title.trim() && help.title !== `CWE-${id}`, `CWE-${id} sem nome em ${lang}`)
    assert.equal(help.sections.length, 4)
    assert.ok(help.sections.every(([label, text]) => messages[label] && text?.trim()), `CWE-${id} incompleto em ${lang}`)
    assert.equal(help.link, `https://cwe.mitre.org/data/definitions/${id}.html`)
  }
})

test('toda falha atual tem explicação própria, e o código aposentado sem texto diz que a explicação é da família', () => {
  const common = explain('cwe', 'CWE-602')
  assert.equal(common.title, 'Regra de segurança aplicada só na tela')
  assert.equal(common.original, 'CWE-602 · Client-Side Enforcement of Server-Side Security', 'O nome oficial permite conferir a tradução')
  assert.equal(common.family, undefined)
  for (const id of codes(glossary.types)) assert.equal(explain('cwe', `CWE-${id}`).family, undefined, `CWE-${id} usa o texto da família`)
  const texts = codes(glossary.types).map(id => glossary.details[id][1].join())
  assert.equal(new Set(texts).size, texts.length, 'Duas falhas diferentes não podem ter a mesma explicação')
  const retired = Object.keys(Object.assign({}, ...Object.values(glossary.retired))).find(id => !glossary.details[id])
  assert.ok(explain('cwe', `CWE-${retired}`).family)
  assert.equal(explain('cwe', 'CWE-602', 'en').original, 'CWE-602')
  assert.equal(explain('cwe', 'CWE-613').title, 'Sessão que demora a expirar', 'Relatórios antigos ainda citam códigos aposentados')
})

test('código malicioso não é apresentado como simples problema de manutenção', () => {
  for (const id of [506, 507, 508, 509, 510, 511, 512]) assert.match(explain('cwe', `CWE-${id}`).sections[0][1], /de propósito|malicioso|escondido|sem pedir a autorização/)
})

test('o aviso de direitos da lista oficial acompanha a cópia publicada no painel', () => {
  assert.ok(readFileSync(new URL('../scripts/dashboard.html', import.meta.url), 'utf8').includes(GLOSSARY_NOTICE))
})

test('o dicionário lido pelo painel no primeiro uso é igual ao original', () => {
  const [, literal] = readFileSync(new URL('../scripts/dashboard.html', import.meta.url), 'utf8').match(/const PRUMO_GLOSSARY_TEXT = ('.*')\r?\n/)
  assert.ok(!literal.includes('<'), 'Um sinal de menor no texto poderia encerrar o código da página')
  assert.deepEqual(JSON.parse(Function('return ' + literal)()), JSON.parse(JSON.stringify(glossary)))
})

test('código desconhecido continua clicável, e um valor malformado não vira link', () => {
  const unknown = explain('cwe', 'CWE-99999')
  assert.equal(unknown.link, 'https://cwe.mitre.org/data/definitions/99999.html')
  assert.match(unknown.sections[0][1], /ainda não está no dicionário/)
  for (const value of ['constructor', '"><img src=x>']) {
    assert.equal(explain('cwe', value).link, undefined)
    for (const kind of ['severity', 'floor', 'lgpd']) assert.equal(explain(kind, value), null)
  }
})

test('gravidade, nota, agravante e cada artigo da LGPD aceitos no relatório têm explicação', () => {
  for (const lang of ['en', 'pt-BR']) {
    for (const severity of AUDIT_SEVERITIES) assert.equal(explain('severity', severity, lang).sections.length, 2)
    for (const floor of SEVERITY_FLOOR_CLASSES) assert.equal(explain('floor', floor, lang).sections.length, 2)
    for (let article = 1; article <= 65; article++) assert.ok(explain('lgpd', `art. ${article}`, lang).sections[0][1].trim())
  }
  assert.match(explain('lgpd', 'art. 46').sections[0][1], /medidas de segurança/)
  assert.match(explain('cvss', 'CVSS-B 5.3').sections[1][1], /nota base/)
  assert.match(explain('cvss', 'CVSS-BE 5.3').sections[1][1], /ajustada ao seu sistema/)
})
