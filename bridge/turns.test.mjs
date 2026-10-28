import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { makeTurnGate } from './turns.mjs'

const tick = () => new Promise((r) => setImmediate(r))
/** Advance fake time in steps, letting promise callbacks run between them. */
async function advance(ms, step = 1000) {
  for (let t = 0; t < ms; t += step) {
    mock.timers.tick(Math.min(step, ms - t))
    await tick()
  }
}

test('nothing running: the next question goes straight away', async () => {
  const gate = makeTurnGate({ interrupt: () => {} })
  assert.equal(await gate.clear(), true)
})

test('a tail that finishes inside the cap is waited for, then the question goes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const gate = makeTurnGate({ interrupt: () => assert.fail('must not interrupt') })
    gate.adopt()
    const cleared = gate.clear()
    await advance(5000)
    gate.finish()
    assert.equal(await cleared, true)
    assert.equal(gate.isRunning(), false)
  } finally {
    mock.timers.reset()
  }
})

test('a tail that will not finish is interrupted; if it then reports, the question goes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let stopped = 0
    const gate = makeTurnGate({ interrupt: () => void stopped++ })
    gate.adopt()
    const cleared = gate.clear()
    await advance(20_000)
    assert.equal(stopped, 1)
    gate.finish()
    assert.equal(await cleared, true)
  } finally {
    mock.timers.reset()
  }
})

test('a turn that never reports gets the question refused once, then is written off', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const gate = makeTurnGate({ interrupt: () => {} })
    gate.adopt()
    const cleared = gate.clear()
    await advance(26_000)
    assert.equal(await cleared, false, 'refused rather than adopted while the old turn may still emit')
    assert.equal(gate.isRunning(), false)
    assert.equal(await gate.clear(), true, 'the next question is not wedged')
  } finally {
    mock.timers.reset()
  }
})

test('after a barge-in the turn stays running until its result, on the short stop cap', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const gate = makeTurnGate({ interrupt: () => assert.fail('already told to stop') })
    gate.adopt()
    gate.interrupted()
    assert.equal(gate.isRunning(), true)
    const late = gate.clear()
    await advance(2000)
    gate.finish()
    assert.equal(await late, true)

    gate.adopt()
    gate.interrupted()
    const stuck = gate.clear()
    await advance(6000)
    assert.equal(await stuck, false, 'no result within the stop cap: refused, not mixed')
  } finally {
    mock.timers.reset()
  }
})

test('an interrupt that never settles cannot hold the next question past the caps', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const gate = makeTurnGate({ interrupt: () => new Promise(() => {}) })
    gate.adopt()
    const cleared = gate.clear()
    await advance(26_000)
    assert.equal(await cleared, false)
  } finally {
    mock.timers.reset()
  }
})

test('the late result of a written-off turn does not end the answer now running', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const gate = makeTurnGate({ interrupt: () => {} })
    gate.adopt()
    const refused = gate.clear()
    await advance(26_000)
    assert.equal(await refused, false)
    // The retry is adopted, then the stuck turn finally reports.
    assert.equal(await gate.clear(), true)
    gate.adopt()
    assert.equal(gate.finish(), false, 'the stuck turn’s result is recognised as stale')
    assert.equal(gate.isRunning(), true, 'the new answer is still running')
    assert.equal(gate.finish(), true, 'its own result ends it')
    assert.equal(gate.isRunning(), false)
  } finally {
    mock.timers.reset()
  }
})
