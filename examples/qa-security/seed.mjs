import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { constants, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { storageHome } from '../../scripts/storage.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const run = 'reservas-demo'
const onDashboard = process.argv.includes('--dashboard')
const home = onDashboard ? storageHome() : mkdtempSync(join(tmpdir(), 'prumo-demo-'))
mkdirSync(home, { recursive: true })
const workspace = mkdtempSync(join(home, 'demo-reservas-'))
const project = join(workspace, 'agenda')
mkdirSync(project)
for (const name of ['agenda.mjs', 'checks.test.mjs']) copyFileSync(join(here, name), join(project, name), constants.COPYFILE_EXCL)
const { criarAgenda } = await import(pathToFileURL(join(project, 'agenda.mjs')))
const env = { ...process.env, PRUMO_HOME: home, PRUMO_ROOT: workspace, PRUMO_LANG: 'pt-BR' }
const engine = fileURLToPath(new URL('../../scripts/engine.mjs', import.meta.url))
const call = (...args) => execFileSync(process.execPath, [engine, ...args, '--run', run], { cwd: project, env, encoding: 'utf8', windowsHide: true })
const json = (...args) => JSON.parse(call(...args))
const file = (name, value) => {
  const path = join(workspace, name)
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  return path
}

const items = [
  ['T1', 'Agenda e disponibilidade', 'Não ocupar a mesma sala duas vezes na mesma faixa de tempo.', 'reserva'],
  ['T2', 'Confirmação de reservas', 'Confirmar uma única vez por reserva, inclusive quando o cliente repete o pedido.', 'aviso'],
  ['T3', 'Cancelamento e resumo de ocupação', 'Liberar o horário e contar somente reservas ativas.', 'cancelamento'],
]
const plan = {
  name: 'Demonstração · Reserva de salas',
  description: 'Permitir que as equipes reservem e liberem salas em horários livres, com aviso único e resumo confiável. Os dados são sintéticos e os avisos ficam em memória.',
  planningMode: 'task',
  phases: [{ id: 'F1', title: 'Reservas e comunicação' }, { id: 'F2', title: 'Cancelamento e ocupação' }],
  tasks: items.map(([id, title, summary, pattern], index) => ({
    id, title, summary, phase: index < 2 ? 'F1' : 'F2', deps: index ? ['T1'] : [],
    validation: [{ kind: 'functional', run: 'node --test --test-name-pattern=' + pattern + ': checks.test.mjs',
      expect: 'O cenário básico de ' + pattern + ' funciona com dados sintéticos.' }],
  })),
}
console.log('Espaço fictício: ' + workspace)
call('init', '--plan', file('entrega.json', plan), '--cwd', project)
for (const [id] of items) {
  call('skip-discussion', id, '--reason', 'As regras da demonstração estão no contrato fictício.', '--confirmed-by-user')
  call('skip-planning', id, '--reason', 'A implementação da demonstração já está disponível localmente.', '--confirmed-by-user')
  call('authorize', '--scope', 'tasks:' + id, '--confirmed-by-user')
  call('start', id, '--agent', 'fixture-executor')
  call('review', id, '--agent', 'fixture-revisor')
  call('validate', id, '--ok', '--cwd', project, '--evidence', 'O teste básico da entrega fictícia passou com dados sintéticos.')
  call('done', id)
}

const contract = json('qa-propose', '--environment', 'Módulo local com dados sintéticos e caixa de avisos em memória')
contract.scenarios.push({ id: 'provedor-real', tasks: ['T2'], behavior: 'Entrega fora do aplicativo',
  expected: 'A confirmação chega ao destinatário pelo provedor externo.' })
call('qa-start', '--agent', 'fixture-spec-qa', '--contract', file('qa-contract.json', contract), '--confirmed-by-user')
const pedido = { id: 'reserva-demo', sala: 'Ipê', inicio: 540, fim: 570, contato: 'reserva@example.invalid' }
const agenda = criarAgenda()
assert.equal(agenda.reservar(pedido).aceito, true)
assert.equal(agenda.reservar({ ...pedido, id: 'sobreposicao' }).aceito, false)
assert.equal(agenda.reservar(pedido).aceito, true)
const quantidadeAvisos = agenda.avisos().length
assert.equal(quantidadeAvisos, 2)
assert.equal(agenda.cancelar(pedido.id), true)
const ocupacao = agenda.totalAtivas()
assert.equal(ocupacao, 1)
const resultadoAvisos = 'Reenviei a mesma reserva e a caixa de avisos registrou ' + quantidadeAvisos + ' confirmações.'
const resultadoOcupacao = 'Cancelei a única reserva e o resumo ainda mostrou ' + ocupacao + ' ativa.'
call('qa-finish', '--report', file('qa-report.json', {
  attempt: json('brief', '--role', 'qa').attempt, delivery: contract.delivery,
  summary: 'O horário foi protegido contra sobreposição. A repetição duplicou o aviso e o resumo contou uma reserva cancelada.',
  results: [
    { id: 'delivery-T1', outcome: 'pass', evidence: 'Reservei um horário livre e uma segunda reserva sobreposta foi recusada.' },
    { id: 'delivery-T2', outcome: 'fail', evidence: resultadoAvisos },
    { id: 'delivery-T3', outcome: 'fail', evidence: resultadoOcupacao },
    { id: 'provedor-real', outcome: 'limited', evidence: 'A caixa é simulada em memória e o escopo não inclui um provedor externo.' },
  ],
  findings: [
    { id: 'Q1', severity: 'medium', title: 'Enviar uma confirmação por reserva', scenarios: ['delivery-T2'],
      expected: 'A repetição do pedido mantém uma única confirmação.', observed: 'A repetição gerou duas confirmações.', evidence: resultadoAvisos },
    { id: 'Q2', severity: 'medium', title: 'Contar somente reservas ativas', scenarios: ['delivery-T3'],
      expected: 'Depois de cancelar a única reserva, o total ativo fica em zero.', observed: 'O total ativo continuou em um.', evidence: resultadoOcupacao },
  ],
}))

const environment = 'http://127.0.0.1'
const security = json('audit-propose', '--environment', environment)
call('audit-start', '--agent', 'fixture-spec-seguranca', '--environment', environment,
  '--contract', file('security-contract.json', security), '--confirmed-by-user')
execFileSync(process.execPath, ['--test', '--test-name-pattern=privacidade:', 'checks.test.mjs'], { cwd: project, windowsHide: true })
call('audit-finish', '--report', file('security-report.json', {
  environment, findings: [],
  summary: 'A inspeção local confirmou que o registro de reserva e cancelamento omite o contato sintético. A análise foi feita diretamente no módulo e não abrangeu um serviço HTTP nem um provedor externo.',
}))

assert.equal(json('qa-status').state, 'ready')
assert.equal(json('audit-status').state, 'done')
assert.ok(Object.values(json('graph').tasks).every(task => task.state === 'done'))
console.log('Demonstração concluída. Execução: ' + run)
