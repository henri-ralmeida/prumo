import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixtures/approved-graph.mjs'

// Em runs por fase, as recusas dos pulos individuais seguem o idioma da execução e não alteram o estado.
test('recusas de pulo individual em run por fase seguem o idioma da execucao', t => {
  const f = fixture(t, { phase: true, lang: 'pt-BR', tasks: [{ id: 'T1' }, { id: 'T2', deps: ['T1'] }] })
  const before = f.state(), events = f.events()
  f.rejects(/T2 ainda depende de: T1/, 'skip-discussion', 'T2', '--reason', 'Fluxo definido', '--confirmed-by-user')
  f.rejects(/T1 precisa de uma discussão concluída ou de um pulo de discussão confirmado pelo usuário/, 'skip-planning', 'T1', '--reason', 'Fluxo definido', '--confirmed-by-user')
  assert.deepEqual(f.state(), before); assert.equal(f.events(), events)
  f.ok('skip-discussion', 'T1', '--reason', 'Fluxo definido', '--confirmed-by-user')
  f.ok('skip-planning', 'T1', '--reason', 'Fluxo definido', '--confirmed-by-user')
  f.ok('authorize', '--scope', 'tasks:T1', '--confirmed-by-user'); f.ok('start', 'T1', '--agent', 'executor')
  f.rejects(/T1 deve estar pendente, reprovada ou pausada internamente para replanejamento, sem pergunta externa, para pular o planejamento/, 'skip-planning', 'T1', '--reason', 'Outra vez', '--confirmed-by-user')
  f.rejects(/T1 deve estar pendente, reprovada ou em pausa interna para replanejamento/, 'skip-discussion', 'T1', '--reason', 'Outra vez', '--confirmed-by-user')
})

// Os pulos de discussão e de planejamento por fase valem para todas as tarefas da fase; os avisos listam quais são.
test('pulos por fase listam as tarefas afetadas', t => {
  const f = fixture(t, { phase: true, lang: 'pt-BR', tasks: [{ id: 'T1' }, { id: 'T2' }] })
  const out = f.ok('skip-phase-discussion', 'F1', '--reason', 'Fluxo definido', '--confirmed-by-user')
  assert.match(out, /2 tarefa\(s\): T1, T2/)
  const planned = f.ok('skip-phase-planning', 'F1', '--reason', 'Fluxo definido', '--confirmed-by-user')
  assert.match(planned, /planejamento de F1 dispensado por escolha explícita do usuário; 2 tarefa\(s\) prontas quando as dependências permitirem: T1, T2/)
})
