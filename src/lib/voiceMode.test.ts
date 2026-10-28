import { test } from 'node:test'
import assert from 'node:assert/strict'
import { responseLabel, voiceAllowed } from './voiceMode'

test('all four combinations of Voice Mode and Voice Response', () => {
  assert.deepEqual(voiceAllowed({ voiceMode: true, voiceResponse: true }), { listen: true, speak: true })
  assert.deepEqual(voiceAllowed({ voiceMode: true, voiceResponse: false }), { listen: true, speak: false })
  assert.deepEqual(voiceAllowed({ voiceMode: false, voiceResponse: true }), { listen: false, speak: false })
  assert.deepEqual(voiceAllowed({ voiceMode: false, voiceResponse: false }), { listen: false, speak: false })
})

test('Voice Mode off never listens or speaks, whatever Voice Response says', () => {
  for (const voiceResponse of [true, false]) {
    const a = voiceAllowed({ voiceMode: false, voiceResponse })
    assert.equal(a.listen, false)
    assert.equal(a.speak, false)
  }
})

test('the Voice Response label says when the master switch is pausing it', () => {
  assert.equal(responseLabel({ voiceMode: true, voiceResponse: true }), 'On · summary spoken')
  assert.equal(responseLabel({ voiceMode: false, voiceResponse: true }), 'On · paused, Voice Mode off')
  assert.equal(responseLabel({ voiceMode: true, voiceResponse: false }), 'Off · text only')
  assert.equal(responseLabel({ voiceMode: false, voiceResponse: false }), 'Off · text only')
})
