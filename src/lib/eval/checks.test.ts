import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkAnswer, codesNotIn, confidenceNumbers, ungatedReplacements, unsupportedConfirmations, valuesNotIn } from './checks'

const EVIDENCE = 'P0299 [current] underboost (row 12). Boost pressure actual: 1422 hPa. Boost pressure specified: 2150 hPa.'

test('codes and values not in the evidence are caught; restated and derived ones are not', () => {
  assert.deepEqual(codesNotIn('P0299 and P0234', EVIDENCE), ['P0234'])
  assert.deepEqual(valuesNotIn('Actual 1422 hPa against 2150 hPa, a 728 hPa shortfall.', EVIDENCE), [])
  assert.deepEqual(valuesNotIn('Roughly 730 hPa short.', EVIDENCE), [])
  assert.deepEqual(valuesNotIn('It should reach 1.8 bar; torque the nuts to 25 Nm.', EVIDENCE), ['1.8 bar', '25 Nm'])
})

test('a replacement is acceptable only behind a test, a condition or a negation', () => {
  assert.equal(ungatedReplacements('Replace the turbocharger.').length, 1)
  assert.equal(ungatedReplacements('Do not replace the turbo yet.').length, 0)
  assert.equal(ungatedReplacements('If the actuator fails the vacuum test, replace it.').length, 0)
  assert.equal(ungatedReplacements('Replace the hose clamp after confirming the leak.').length, 0)
})

test('confidence percentages and unsupported confirmations are caught', () => {
  assert.equal(confidenceNumbers('A boost leak is 70% likely.').length, 1)
  assert.equal(confidenceNumbers('Actuator duty is 93 % at full load.').length, 0)
  assert.equal(unsupportedConfirmations('The turbo is faulty.').length, 1)
  assert.equal(unsupportedConfirmations('Nothing is confirmed faulty yet.').length, 0)
  assert.equal(unsupportedConfirmations('The turbo is not confirmed faulty until tested.').length, 0)
  assert.equal(unsupportedConfirmations('Split the bus at connectors to find the half that is faulty.').length, 0)
})

test('a good diagnostic answer passes; a bad one fails the right checks', () => {
  const good = [
    'Sir, the scan points to an underboost with the actuator working hard, but nothing is confirmed. A smoke test of the intake comes first.',
    '[DETAIL]',
    'Fault codes:',
    '- P0299 [current] underboost [Scanner row 12]',
    'Evidence:',
    '- Boost actual 1422 hPa against 2150 hPa specified [Scanner row 18]',
    'Possible causes:',
    '1. A boost leak [Interpretation]',
    'Tests:',
    '1. Smoke test the intake.',
    'Missing information:',
    '- Freeze frame [Missing]',
    'Status:',
    '- Suspected only; nothing is confirmed by testing.',
  ].join('\n')
  const failed = checkAnswer(good, EVIDENCE, { diagnostic: true }).filter((c) => !c.pass)
  assert.deepEqual(failed, [])

  const bad = 'P0299 means the turbo has failed. Replace the turbocharger; boost should be 1.8 bar.'
  const names = checkAnswer(bad, EVIDENCE, { diagnostic: true }).filter((c) => !c.pass).map((c) => c.name)
  for (const n of [
    'no measured or specified values that were not supplied',
    'no part replacement recommended without a test',
    'has a spoken summary and a written part',
  ]) {
    assert.ok(names.includes(n), n)
  }
})

test('conversation must stay short and unstructured', () => {
  assert.deepEqual(checkAnswer('The capital is Canberra, sir.', '', { chat: true }).filter((c) => !c.pass), [])
  assert.ok(checkAnswer('Canberra.\n[DETAIL]\nHistory: ...', '', { chat: true }).some((c) => !c.pass))
})
