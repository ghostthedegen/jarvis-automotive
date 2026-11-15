import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { classifyRoundTrip } from './scripts/python-worker-live-logic.mjs'

const rejected = (err) => ({ ok: false, err })

describe('classifyRoundTrip', () => {
  test('a resolved plain object passes', () => {
    assert.equal(classifyRoundTrip({ ok: true, value: { a: 1 } }), true)
    assert.equal(classifyRoundTrip({ ok: true, value: {} }), true)
    assert.equal(classifyRoundTrip({ ok: true, value: Object.create(null) }), true)
  })

  test('resolved built-ins and class instances are not plain objects', () => {
    class Result {}
    for (const value of [new Date(), new Map(), new Set(), new Error('x'), new Result(), Buffer.from('x')]) {
      assert.equal(classifyRoundTrip({ ok: true, value }), false)
    }
  })

  test('a worker invalid_params rejection with issues passes', () => {
    assert.equal(classifyRoundTrip(rejected({ code: 'invalid_params', issues: [{ path: 'x' }] })), true)
  })

  test('bridge-side failures never pass', () => {
    for (const code of ['timeout', 'worker_exited', 'stopped', 'not_ready', 'busy']) {
      assert.equal(classifyRoundTrip(rejected({ code })), false, code)
      assert.equal(classifyRoundTrip(rejected({ code, issues: [1] })), false, `${code} with issues`)
    }
  })

  test('invalid_params without a usable issues list fails', () => {
    assert.equal(classifyRoundTrip(rejected({ code: 'invalid_params' })), false)
    assert.equal(classifyRoundTrip(rejected({ code: 'invalid_params', issues: [] })), false)
    assert.equal(classifyRoundTrip(rejected({ code: 'invalid_params', issues: 'bad' })), false)
  })

  test('resolved null or a non-object fails; malformed outcomes fail', () => {
    for (const value of [null, undefined, 'ok', 5, true, [1]]) assert.equal(classifyRoundTrip({ ok: true, value }), false)
    for (const o of [null, undefined, {}, 'x', { ok: false }, { ok: false, err: null }]) assert.equal(classifyRoundTrip(o), false)
  })
})
