import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mayLearnBackground, newRecDiag, recLine, DELIBERATE_QUIET_MS, type LearnCase } from './voiceDiag.ts'

const base: LearnCase = { mode: 'wake', guarded: false, pushToTalk: false, rejectedByGate: false, captureMs: 12000, closeReason: 'silence', p90: 0.05, wakeSeen: false, sinceDeliberateMs: 60000 }
const may = (o: Partial<LearnCase>) => mayLearnBackground({ ...base, ...o })

test('bed learning: long standby sound with no wake phrase long after the last deliberate act may teach', () => {
  assert.deepEqual(may({}), { learn: true, why: 'yes' })
  assert.equal(may({ captureMs: 3000, closeReason: 'hard-cap' }).learn, true, 'cut at a cap, however long it was kept')
})

test('bed learning: never short recordings, push-to-talk or guarded ones', () => {
  assert.equal(may({ captureMs: 5900 }).why, 'short')
  assert.equal(may({ pushToTalk: true }).learn, false)
  assert.equal(may({ guarded: true }).learn, false)
})

test('bed learning: never within 20 s of a wake, Space or the microphone', () => {
  assert.equal(may({ sinceDeliberateMs: DELIBERATE_QUIET_MS - 1 }).why, 'deliberate')
  assert.equal(may({ sinceDeliberateMs: 0 }).learn, false)
  assert.equal(may({ mode: 'command', window: 'follow-up', rejectedByGate: true, sinceDeliberateMs: 0 }).learn, false)
  assert.equal(may({ sinceDeliberateMs: DELIBERATE_QUIET_MS }).learn, true)
})

test('bed learning: never a recording holding (or possibly holding) the wake phrase, or loud speech', () => {
  assert.equal(may({ wakeSeen: true }).why, 'wake-seen')
  assert.equal(may({ p90: 0.3 }).why, 'level')
})

test('bed learning: command mode learns only what the follow-up gate rejected', () => {
  assert.equal(may({ mode: 'command', window: 'await', rejectedByGate: false }).learn, false)
  assert.equal(may({ mode: 'command', window: 'await', rejectedByGate: true }).learn, false)
  assert.equal(may({ mode: 'command', window: 'follow-up', rejectedByGate: true }).learn, true)
  assert.equal(may({ mode: 'command', window: 'follow-up', rejectedByGate: false }).learn, false)
})

test('the line for a recording is numbers and state words only', () => {
  const d = newRecDiag(3, 'command', false)
  d.window = 'follow-up'
  d.retrySplit = { pieces: 3, words: 12 }
  d.learn = 'no:short'
  d.outcome = 'delivered-to-assembler'
  const line = recLine(d)
  assert.match(line, /window=follow-up, wake=na, retrySplit=3\/12, learn=no:short, outcome=delivered-to-assembler/)
})
