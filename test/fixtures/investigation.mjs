/** Provas que o especialista entrega junto de cada achado, porque só o que foi comprovado pode virar correção. */
export const proven = { verdict: 'proven', steps: ['Send the synthetic request', 'Read the saved result'], runs: 2, observed: 'The problem occurred in both runs',
  control: 'A nearby request worked', cause: 'src/flow.js:10 skips the rule', affected: 'Everyone who retries', regression: 'The retry keeps a single result' }
export const falseAlarm = { verdict: 'false-alarm', tried: 'Ran the described path twice', reason: 'The entry check refuses it' }
export const inconclusive = { verdict: 'inconclusive', tried: 'Ran the described path twice', missing: 'A provider sandbox' }
export const isolation = 'Copy with its own port and an invented order'
