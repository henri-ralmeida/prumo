import assert from 'node:assert/strict'
import test from 'node:test'
import { criarAgenda } from './agenda.mjs'

const pedido = { id: 'reserva-demo', sala: 'Ipê', inicio: 540, fim: 570, contato: 'reserva@example.invalid' }

test('reserva: aceita horário livre, recusa sobreposição e aceita horário adjacente', () => {
  const agenda = criarAgenda()
  assert.equal(agenda.reservar(pedido).aceito, true)
  assert.equal(agenda.reservar({ ...pedido, id: 'ocupado', inicio: 555, fim: 585 }).aceito, false)
  assert.equal(agenda.reservar({ ...pedido, id: 'adjacente', inicio: 570, fim: 600 }).aceito, true)
})

test('aviso: a primeira confirmação inclui o identificador da reserva', () => {
  const agenda = criarAgenda()
  agenda.reservar(pedido)
  assert.deepEqual(agenda.avisos().map(aviso => aviso.id), [pedido.id])
})

test('cancelamento: sala volta a aceitar a mesma faixa de horário', () => {
  const agenda = criarAgenda()
  agenda.reservar(pedido)
  assert.equal(agenda.cancelar(pedido.id), true)
  assert.equal(agenda.reservar({ ...pedido, id: 'nova-reserva' }).aceito, true)
})

test('privacidade: o registro operacional conserva identificador e sala sem guardar contato', () => {
  const agenda = criarAgenda()
  agenda.reservar(pedido)
  agenda.cancelar(pedido.id)
  assert.deepEqual(agenda.registro(), [
    { evento: 'reserva', id: pedido.id, sala: pedido.sala },
    { evento: 'cancelamento', id: pedido.id, sala: pedido.sala },
  ])
})
