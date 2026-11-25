import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildClaims } from './verify.mjs'

const claim = (text, subject = 'Alpha') => ({ ref: 'k1', text, subject, kind: 'fact', evidenceIds: ['e1'], basisRefs: [] })
const run = (c, quote) => buildClaims({ claims: [c] }, { evidenceById: () => ({ sourceId: 's1', text: quote, quote }) }).claims

test('facts require a supporting verbatim excerpt with subject, numbers and matching polarity', () => {
  assert.equal(run(claim('Alpha is not available'), 'Alpha is available').length, 0)
  assert.equal(run(claim('Alpha weighs 42 kg'), 'Beta weighs 42 kg').length, 0)
  assert.equal(run(claim('Alpha weighs 42 kg'), '').length, 0)
  assert.equal(run(claim('Alpha weighs 43 kg'), 'Alpha weighs 42 kg').length, 0)
  assert.equal(run(claim('Alpha weighs 42 kg'), 'Alpha weighs 42 kg')[0].quote, 'Alpha weighs 42 kg')
})
