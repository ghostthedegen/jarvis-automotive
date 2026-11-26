import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTurnClock, followUpAccepts, oneWordFollowUpOk, CONT_GAP_MS, TURN_BACKSTOP_MS } from './voiceTurn.ts'

test('turn clock: nothing is known before a recording went in, so any sound may be the speaker', () => {
  const c = createTurnClock()
  assert.equal(c.known(), false)
  assert.equal(c.mayContinue(1000, 0.01), true)
  assert.equal(c.resuming(1000, 0, 0.001), true)
})

test('turn clock: a quiet recording (a television) is not the speaker going on; a loud one soon after is', () => {
  const c = createTurnClock()
  c.note(10_000, 0.15)
  assert.equal(c.known(), true)
  assert.equal(c.mayContinue(10_800, 0.012), false, 'a tenth of the level')
  assert.equal(c.mayContinue(10_800, 0.12), true)
  assert.equal(c.mayContinue(10_000 + CONT_GAP_MS + 1, 0.15), false, 'too long after')
  assert.equal(c.resuming(10_900, 100, 0.012, CONT_GAP_MS), false)
  assert.equal(c.resuming(10_900, 100, 0.14, CONT_GAP_MS), true)
  assert.equal(c.resuming(10_900, 4500, 0.14, CONT_GAP_MS), false, 'already open too long')
  assert.equal(TURN_BACKSTOP_MS, 3000)
})

test('turn clock: reset ends the turn, and the conversation keeps its first command level', () => {
  const c = createTurnClock()
  c.note(1000, 0.1, 'await')
  c.reset()
  assert.equal(c.endAt(), 0)
  assert.equal(c.known(), false)
  assert.equal(c.conversationRef(), 0.1)
  c.note(5000, 0.3, 'follow-up')
  assert.equal(c.conversationRef(), 0.1, 'a follow-up does not move the reference')
  c.endConversation()
  assert.equal(c.conversationRef(), 0)
})

test('follow-up gate: loud enough, closed by silence and short is accepted; television, cap and long are not', () => {
  const base = { conversationRef: 0.1, bed: 0.01, closeReason: 'silence', captureMs: 3000 }
  assert.equal(followUpAccepts({ ...base, p90: 0.09 }), true)
  assert.equal(followUpAccepts({ ...base, p90: 0.012 }), false)
  assert.equal(followUpAccepts({ ...base, p90: 0.04 }), false, 'under half the conversation')
  assert.equal(followUpAccepts({ ...base, p90: 0.09, closeReason: 'hard-cap' }), false)
  assert.equal(followUpAccepts({ ...base, p90: 0.09, captureMs: 16000 }), false)
  assert.equal(followUpAccepts({ ...base, p90: 0.09, bed: 0.05 }), false, 'not three times the learned bed')
  assert.equal(followUpAccepts({ ...base, p90: undefined }), false, 'missing statistics cannot pass the loudness gate')
})

test('one word in a follow-up: the owner at conversation level is accepted; television at bed level, fillers and the bare name are not', () => {
  const c = { conversationRef: 0.2, bed: 0.01, closeReason: 'silence', captureMs: 1500, p90: 0.154 }
  assert.equal(oneWordFollowUpOk('Yes', c), true)
  assert.equal(oneWordFollowUpOk('Beijing.', c), true)
  assert.equal(oneWordFollowUpOk('yes', { ...c, p90: 0.02, bed: 0.015 }), false, 'a television word at bed level')
  assert.equal(oneWordFollowUpOk('yes', { ...c, p90: 0.06 }), false, 'under the one-word bar')
  assert.equal(oneWordFollowUpOk('yes', { ...c, p90: 0.1 }), false, 'under 0.7 of the conversation')
  assert.equal(oneWordFollowUpOk('yes', { ...c, closeReason: 'hard-cap' }), false)
  assert.equal(oneWordFollowUpOk('yes', { ...c, captureMs: 6000 }), false)
  for (const w of ['um', 'Uh.', 'hmm', 'Jarvis', 'hey', '', "'JARVIS'", '“Uh!”', "'Hi'"]) assert.equal(oneWordFollowUpOk(w, c), false, w)
})
