import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiReadout } from './aiReadout'
import { connectWhileStarting } from './firstConnect'

const ready = { provider: 'claude-code', ready: true, code: 'ok' }

test('Claude AI status: backend connection and Claude availability are told apart', () => {
  assert.deepEqual(aiReadout('connecting', null, true), ['Connecting', 'busy'])
  assert.deepEqual(aiReadout('offline', ready, true), ['Backend offline', 'warn'])
  assert.deepEqual(aiReadout('online', ready, true), ['Online', 'ok'])
  // Connected, but no key: never "Online".
  assert.deepEqual(aiReadout('online', { provider: 'anthropic', ready: false, code: 'no_credential' }, true), ['Not configured', 'warn'])
  assert.deepEqual(aiReadout('online', { provider: 'none', ready: false, code: 'disabled' }, true), ['Switched off', 'off'])
  assert.deepEqual(aiReadout('online', { provider: 'anthropic', ready: false, code: 'bad_base_url' }, true), ['Unavailable', 'warn'])
  // Not yet asked: connected is all that is known.
  assert.deepEqual(aiReadout('online', null, true), ['Connected', 'ok'])
  // Direct mode (no backend) keeps the plain link readout.
  assert.deepEqual(aiReadout('online', null, false), ['Online', 'ok'])
})

test('first connection: in the desktop app a backend still starting is waited for', async () => {
  let calls = 0
  await connectWhileStarting(async () => {
    calls += 1
    if (calls < 3) throw new Error('refused')
  }, true)
  assert.equal(calls, 3)
})

test('first connection: in the browser a refusal is reported at once', async () => {
  let calls = 0
  await assert.rejects(
    connectWhileStarting(async () => {
      calls += 1
      throw new Error('refused')
    }, false),
    /refused/,
  )
  assert.equal(calls, 1)
})
