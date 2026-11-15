import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { validateSnapshot } from './diagnosticsValidate'

const g = globalThis as unknown as { window?: unknown }
const install = (diagnostics?: unknown) => {
  g.window = { jarvisDesktop: { isDesktop: true, diagnostics } }
}
afterEach(() => {
  delete g.window
})
const good = { state: 'ok', dtcs: ['P0299'], readings: { coolant_c: { value: 90, unit: 'C', state: 'ok' } }, missing: [], warnings: [] }

test('no bridge resolves disabled', async () => {
  assert.deepEqual(await validateSnapshot({}), { state: 'disabled' })
  install(undefined)
  assert.deepEqual(await validateSnapshot({}), { state: 'disabled' })
})

test('a rejected call resolves unavailable', async () => {
  install({ validateSnapshot: () => Promise.reject(new Error('boom')) })
  assert.deepEqual(await validateSnapshot({}), { state: 'unavailable' })
})

test('a good reply passes through', async () => {
  install({ validateSnapshot: async () => good })
  assert.equal((await validateSnapshot({ dtcs: ['P0299'] })).state, 'ok')
})

test('abort resolves cancelled, before and during', async () => {
  install({ validateSnapshot: () => new Promise(() => {}) })
  const pre = new AbortController()
  pre.abort()
  assert.deepEqual(await validateSnapshot({}, pre.signal), { state: 'cancelled' })
  const ctl = new AbortController()
  const p = validateSnapshot({}, ctl.signal)
  ctl.abort()
  assert.deepEqual(await p, { state: 'cancelled' })
})

test('malformed IPC replies become malformed-reply', async () => {
  const bad = [null, 'x', {}, { state: 'nope' }, { state: 'ok' }, { ...good, readings: { coolant_c: { value: 'x', unit: 'C', state: 'ok' } } }, { state: 'invalid', issues: [1] }, { ...good, missing: [1] }]
  for (const b of bad) {
    install({ validateSnapshot: async () => b })
    assert.deepEqual(await validateSnapshot({}), { state: 'malformed-reply' }, JSON.stringify(b))
  }
})
