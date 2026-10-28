import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseProfile, looksDiagnostic, profilesFrom, FOLLOW_UP_MS } from './profiles.mjs'

test('fault codes and symptoms are diagnostic', () => {
  for (const q of [
    'My 2014 VW Golf 1.4 TSI shows code P0299 and feels down on power. What should I check first?',
    'what does u0100 mean',
    'it misfires on cylinder two when cold',
    "the car won't start this morning",
    'there is a knocking noise from the front left over bumps',
    'engine management light came on',
    'why does my car shudder at idle',
  ]) {
    assert.equal(looksDiagnostic(q), true, q)
  }
})

test('conversation is not diagnostic', () => {
  for (const q of ["What's the capital of Australia?", 'Open eBay UK.', 'What time is it?', 'Thank you, that will be all']) {
    assert.equal(looksDiagnostic(q), false, q)
  }
})

test('auto sends diagnoses deep and the rest fast', () => {
  assert.equal(chooseProfile('auto', 'P0420 on a 2012 Focus', null, 0).profile, 'deep')
  assert.equal(chooseProfile('auto', 'what is the capital of France', null, 0).profile, 'fast')
})

test('a follow-up to a diagnosis stays deep, then lapses', () => {
  const t0 = 1_000_000
  assert.equal(chooseProfile('auto', 'what about the wastegate?', t0, t0 + 30_000).profile, 'deep')
  assert.equal(chooseProfile('auto', 'what about the wastegate?', t0, t0 + FOLLOW_UP_MS + 1).profile, 'fast')
})

test('an explicit mode always wins', () => {
  assert.equal(chooseProfile('fast', 'P0299 underboost', null, 0).profile, 'fast')
  assert.equal(chooseProfile('deep', 'hello', null, 0).profile, 'deep')
  assert.equal(chooseProfile('nonsense', 'hello', null, 0).profile, 'fast')
})

test('deep keeps the configured model and effort; fast lowers only the effort', () => {
  const p = profilesFrom({}, 'claude-opus-5', 'high')
  assert.deepEqual(p.deep, { name: 'deep', model: 'claude-opus-5', effort: 'high' })
  assert.deepEqual(p.fast, { name: 'fast', model: 'claude-opus-5', effort: 'low' })
  const o = profilesFrom({ JARVIS_FAST_EFFORT: 'medium', JARVIS_DEEP_MODEL: 'claude-opus-5-5' }, 'claude-opus-5', 'high')
  assert.equal(o.fast.effort, 'medium')
  assert.equal(o.deep.model, 'claude-opus-5-5')
})
