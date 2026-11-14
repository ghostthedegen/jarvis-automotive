import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forVoice, jitter, modeOf, PAUSE, pauseBefore, SPEED, speedFor } from './delivery.ts'

test('sentences take the mode the approved test gave them', () => {
  const m = (t: string, index = 1, previous?: Parameters<typeof modeOf>[1]['previous']) => modeOf(t, { index, previous })
  assert.equal(modeOf('Checking.', { filler: true, index: 0 }), 'ack')
  assert.equal(m('On it.'), 'ack')
  assert.equal(m('I’m comparing the fuel trims now.'), 'progress')
  assert.equal(m('Battery voltage is twelve point six volts.'), 'result')
  assert.equal(m('I’ve finished checking the vehicle.'), 'result')
  assert.equal(m('So, swap the coil pack first.'), 'key')
  assert.equal(m('The rear left tyre needs attention.'), 'key')
  assert.equal(m('Want me to put the report on screen?'), 'offer')
  assert.equal(m('Stop the engine, oil pressure is low.'), 'warning')
  assert.equal(m('Careful, the exhaust is still hot.'), 'warning')
  assert.equal(m('Leave it switched off.', 2, 'warning'), 'warning')
  assert.equal(m('Leave it switched off.', 2, 'result'), 'conversation')
  assert.equal(m('The car is parked inside the garage.', 0), 'conversation')
  assert.equal(m('That points to a small air leak.', 4), 'explain')
})

test('the pace is the test’s, alternating a touch either side and staying in the engine’s range', () => {
  assert.equal(speedFor('result', 0), 1.0675)
  assert.equal(speedFor('result', 1), 1.045)
  for (const s of Object.values(SPEED)) for (const k of [0, 1]) {
    const v = s + (k ? -0.015 : 0.0075)
    assert.ok(v >= 0.8 && v <= 1.3)
  }
})

test('pauses: none before the first sentence, a beat after an acknowledgement, more before the key point and a warning', () => {
  assert.equal(pauseBefore('conversation', { index: 0 }), 0)
  assert.equal(pauseBefore('result', { index: 0, previous: 'ack' }), PAUSE.afterAck)
  assert.equal(pauseBefore('key', { index: 3, previous: 'explain' }), PAUSE.key)
  assert.equal(pauseBefore('warning', { index: 1, previous: 'result' }), PAUSE.warning)
  assert.equal(pauseBefore('progress', { index: 1, previous: 'progress' }), PAUSE.progress)
  assert.equal(pauseBefore('explain', { index: 2, previous: 'explain', section: true }), PAUSE.section)
  assert.equal(pauseBefore('explain', { index: 2, previous: 'explain' }), PAUSE.sentence)
  assert.deepEqual([0, 1, 2, 3].map((i) => jitter(360, i)), [360, 400, 340, 360])
  assert.equal(jitter(0, 1), 0)
})

test('the model gets Peugeot respelled; nothing else changes', () => {
  assert.equal(forVoice('The Peugeot 208 is in.'), 'The Pur-zhoh 208 is in.')
  assert.equal(forVoice('Two Peugeots and a Renault.'), 'Two Pur-zhohs and a Renault.')
  assert.equal(forVoice('The Renault needs a battery.'), 'The Renault needs a battery.')
})
