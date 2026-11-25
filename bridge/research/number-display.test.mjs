import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildNumbers, numberTokens, findConflicts } from './verify.mjs'
import { newBlocks, resolveSpec, derived } from './blocks.mjs'

test('number displays cannot introduce a value absent from the verified claim', () => {
  const claim = { id: 'c1', kind: 'fact', text: 'The figure is 42 kg.', rows: [{ text: 'The figure is 42 kg.' }], subject: null, asOf: null,
    rawNumber: { value: 42, label: 'Invented label', unit: 'kg', display: '99' } }
  assert.equal(buildNumbers([claim])[0].display, '42 kg')
  assert.equal(buildNumbers([claim])[0].label, claim.text)
  claim.rawNumber.unit = 'lb'
  assert.deepEqual(buildNumbers([claim]), [])
  claim.rawNumber.unit = ''
  assert.deepEqual(buildNumbers([claim]), [])
  claim.rawNumber.unit = 'kg'
  claim.rows = [{ text: '42 items and 99 kg.' }]
  assert.deepEqual(buildNumbers([claim]), [])
})

test('negative values remain distinct from positive values', () => {
  assert.deepEqual(numberTokens('-42 and 42'), ['-42', '42'])
})

test('finding headlines come from verified claims, not model-supplied assertions', () => {
  const block = newBlocks().find((b) => b.kind === 'findings')
  const work = { claims: [{ id: 'c1', kind: 'fact', text: 'A verified finding.' }] }
  const result = resolveSpec(block, { findings: [{ headline: 'Invented 99 percent increase', claimIds: ['c1'] }] }, work)
  assert.equal(result.findings[0].headline, 'A verified finding.')
})

test('comparison cells show the referenced claim rather than generated assertions', () => {
  const block = newBlocks().find((b) => b.kind === 'comparison')
  const work = { claims: [{ id: 'c1', kind: 'fact', subject: 'A', attribute: 'Result', text: 'Verified result.' }] }
  const result = resolveSpec(block, { subjects: ['A', 'B'], rows: [{ attribute: 'Result', cells: [{ text: 'Invented result', claimId: 'c1' }, null] }] }, work)
  assert.equal(result.rows[0].cells[0].text, 'Verified result.')
})


test('verified comparable figures create charts and same-subject disagreements', () => {
  const claims = [
    ['A', 10], ['B', 12], ['C', 14], ['A', 11],
  ].map(([subject, value], i) => ({ id: `c${i}`, kind: 'fact', subject, attribute: 'Weight', text: `${subject} weighs ${value} kg.`, rows: [{ text: `${value} kg` }], sourceIds: [], asOf: null, rawNumber: { value, unit: 'kg' } }))
  const numbers = buildNumbers(claims)
  assert.equal(numbers.length, 4)
  const chart = derived(newBlocks().find((b) => b.kind === 'chart'), { claims, numbers })
  assert.equal(chart.status, 'ready')
  assert.equal(chart.series[0].points.length, 3)
  const conflicts = findConflicts(claims, numbers, [], new Map(), new Map())
  assert.deepEqual(conflicts[0].claimIds.sort(), ['c0', 'c3'])
})


test('comparison rejects swapped subject and attribute labels', () => {
  const block = newBlocks().find((b) => b.kind === 'comparison')
  const work = { claims: [{ id: 'c1', kind: 'fact', subject: 'Alpha', attribute: 'weight', text: 'Alpha weighs 42 kg.' }] }
  for (const [subject, attribute] of [['Beta', 'weight'], ['Alpha', 'price']]) {
    assert.throws(() => resolveSpec(block, { subjects: [subject], rows: [{ attribute, cells: [{ text: '', claimId: 'c1' }] }] }, work))
  }
})
