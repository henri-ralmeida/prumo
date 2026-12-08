export function criarAgenda() {
  const reservas = new Map()
  const avisos = []
  const registro = []
  return {
    reservar({ id, sala, inicio, fim, contato }) {
      if (![inicio, fim].every(Number.isInteger) || fim <= inicio)
        return { aceito: false, motivo: 'horário inválido' }
      const anterior = reservas.get(id)
      if (anterior?.ativa) {
        avisos.push({ id, contato })
        return { aceito: true, id }
      }
      const conflito = Array.from(reservas.values()).some(item =>
        item.ativa && item.sala === sala && inicio < item.fim && item.inicio < fim)
      if (conflito) return { aceito: false, motivo: 'sala ocupada' }
      reservas.set(id, { id, sala, inicio, fim, ativa: true })
      avisos.push({ id, contato })
      registro.push({ evento: 'reserva', id, sala })
      return { aceito: true, id }
    },
    cancelar(id) {
      const item = reservas.get(id)
      if (!item?.ativa) return false
      item.ativa = false
      registro.push({ evento: 'cancelamento', id, sala: item.sala })
      return true
    },
    totalAtivas() { return reservas.size },
    avisos() { return structuredClone(avisos) },
    registro() { return structuredClone(registro) },
  }
}
