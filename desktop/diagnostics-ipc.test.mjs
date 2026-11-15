import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createDiagnosticsIpc, register, validateRequest, CHANNEL } = require('./lib/diagnostics-ipc.cjs')
const { createPythonBackend } = require('./lib/python-backend.cjs')

const CANARY = 'CANARY-secret-7f3a91'
const okReply = {
  schema_version: 1, status: 'ok', dtcs: ['P0299'],
  readings: { coolant_c: { value: 90, unit: 'C', state: 'ok' } }, missing: ['battery_voltage', 'engine_rpm'], warnings: [],
}
const err = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra })

function make(backend) {
  const logs = []
  const svc = createDiagnosticsIpc({ backend, log: (...a) => logs.push(a) })
  return { svc, logs }
}
const stub = (impl) => {
  const b = { calls: [], validateSnapshot: async (s) => (b.calls.push(s), impl(s)) }
  return b
}

describe('mapping', () => {
  test('valid snapshot gives ok with the reply fields', async () => {
    const b = stub(() => okReply)
    const r = await make(b).svc.validateSnapshot({ dtcs: ['P0299'], coolant_c: 90 })
    assert.equal(r.state, 'ok')
    assert.deepEqual(r.dtcs, ['P0299'])
    assert.deepEqual(r.missing, ['battery_voltage', 'engine_rpm'])
    assert.deepEqual(b.calls, [{ dtcs: ['P0299'], coolant_c: 90 }])
  })

  test('warnings status carries warnings', async () => {
    const w = [{ code: 'out_of_range', path: 'coolant_c', message: 'outside plausible range' }]
    const r = await make(stub(() => ({ ...okReply, status: 'warnings', warnings: w, readings: { coolant_c: { value: 500, unit: 'C', state: 'out_of_range' } } }))).svc.validateSnapshot({ coolant_c: 500 })
    assert.equal(r.state, 'warnings')
    assert.deepEqual(r.warnings, w)
  })

  test('python invalid_params gives invalid with issues', async () => {
    const issues = [{ code: 'bad_dtc', path: 'dtcs[0]', message: 'not a code', extra: 1 }]
    const r = await make(stub(() => { throw err('invalid_params', { issues }) })).svc.validateSnapshot({ dtcs: ['zzz'] })
    assert.deepEqual(r, { state: 'invalid', issues: [{ code: 'bad_dtc', path: 'dtcs[0]', message: 'not a code' }] })
  })

  test('null backend and disabled result give disabled', async () => {
    assert.equal((await make(null).svc.validateSnapshot({})).state, 'disabled')
    assert.equal((await make(stub(() => ({ ok: false, reason: 'disabled' }))).svc.validateSnapshot({})).state, 'disabled')
  })

  test('availability errors give unavailable; timeout gives timeout', async () => {
    for (const c of ['not_ready', 'stopped', 'worker_exited', 'busy', 'internal_error', 'weird']) {
      assert.equal((await make(stub(() => { throw err(c) })).svc.validateSnapshot({})).state, 'unavailable', c)
    }
    assert.equal((await make(stub(() => { throw err('timeout') })).svc.validateSnapshot({})).state, 'timeout')
    assert.equal((await make(stub(() => { throw err('request_too_large') })).svc.validateSnapshot({})).state, 'invalid-request')
  })

  test('malformed replies give malformed-reply', async () => {
    const bad = [null, 'x', 5, {}, { ...okReply, schema_version: 2 }, { ...okReply, status: 'bad' }, { ...okReply, dtcs: [1] },
      { ...okReply, readings: { coolant_c: { value: 'x', unit: 'C', state: 'ok' } } }, { ...okReply, warnings: [{ code: 1 }] }, { ...okReply, missing: 'x' }]
    for (const b of bad) assert.equal((await make(stub(() => b)).svc.validateSnapshot({})).state, 'malformed-reply', JSON.stringify(b))
    assert.equal((await make(stub(() => { throw err('invalid_params') })).svc.validateSnapshot({})).state, 'malformed-reply')
  })

  test('reply is copied through an allowlist and capped', async () => {
    const r = await make(stub(() => ({ ...okReply, secret: CANARY, readings: { ...okReply.readings, vin: { value: 1, unit: 'x', state: 'ok' } }, warnings: [{ code: 'a', path: 'b', message: 'm'.repeat(1000), extra: CANARY }] }))).svc.validateSnapshot({})
    assert.ok(!JSON.stringify(r).includes(CANARY))
    assert.deepEqual(Object.keys(r.readings), ['coolant_c'])
    assert.equal(r.warnings[0].message.length, 200)
  })
})

describe('request validation', () => {
  const bad = [
    null, 'x', [], 5, { extra: 1 }, { dtcs: 'P0299' }, { dtcs: [1] }, { dtcs: ['P'.repeat(17)] },
    { dtcs: Array(65).fill('P0299') }, { coolant_c: '90' }, { coolant_c: NaN }, { engine_rpm: Infinity },
    { __proto__: { x: 1 }, dtcs: [] }, { dtcs: [], vin: CANARY },
  ]
  test('rejected without calling the backend', async () => {
    for (const raw of bad) {
      const b = stub(() => okReply)
      assert.equal((await make(b).svc.validateSnapshot(raw)).state, 'invalid-request', JSON.stringify(raw))
      assert.equal(b.calls.length, 0)
    }
  })

  test('does not enforce DTC syntax or ranges (python owns that)', () => {
    assert.equal(validateRequest({ dtcs: ['zzz'], coolant_c: 9999 }).ok, true)
  })

  test('result is a fresh object', () => {
    const raw = { dtcs: ['P0299'] }
    const r = validateRequest(raw)
    assert.notEqual(r.snapshot, raw)
    assert.notEqual(r.snapshot.dtcs, raw.dtcs)
  })
})

describe('logging and trust', () => {
  test('canary never reaches the log', async () => {
    const paths = [
      () => { throw err(CANARY, { issues: [{ code: CANARY, path: CANARY, message: CANARY }] }) },
      () => { throw err('invalid_params', { issues: [{ code: CANARY, path: CANARY, message: CANARY }] }) },
      () => ({ ...okReply, status: CANARY }),
      () => { throw Object.assign(new Error(CANARY), { code: 'timeout' }) },
    ]
    for (const p of paths) {
      const { svc, logs } = make(stub(p))
      await svc.validateSnapshot({ dtcs: [CANARY.slice(0, 16)] })
      await svc.validateSnapshot({ dtcs: [CANARY] })
      assert.ok(!JSON.stringify(logs).includes(CANARY))
      assert.ok(logs.every(([lvl, msg]) => lvl === 'warn' && /^diagnostics: validate-snapshot [a-z-]+$/.test(msg)))
    }
  })

  test('register rejects untrusted senders and serves trusted ones', async () => {
    const handlers = new Map()
    const ipcMain = { handle: (c, f) => handlers.set(c, f) }
    const b = stub(() => okReply)
    register({ ipcMain, isTrusted: (u) => u === 'app://good', backend: b, log: () => {} })
    const h = handlers.get(CHANNEL)
    assert.deepEqual(await h({ senderFrame: { url: 'https://evil.example' } }, { dtcs: [] }), { state: 'invalid-request' })
    assert.deepEqual(await h({}, { dtcs: [] }), { state: 'invalid-request' })
    assert.equal(b.calls.length, 0)
    assert.equal((await h({ senderFrame: { url: 'app://good' } }, { dtcs: ['P0299'] })).state, 'ok')
  })
})

describe('with the real backend', () => {
  test('a disabled real backend rejects not_ready, which reads as unavailable (main passes null when off)', async () => {
    const backend = createPythonBackend({ enabled: false, log: () => {} })
    assert.equal((await make(backend).svc.validateSnapshot({ dtcs: [] })).state, 'unavailable')
  })

  test('enabled but not started gives unavailable', async () => {
    const backend = createPythonBackend({ enabled: true, isPackaged: false, workerDir: '/nonexistent/python/src', log: () => {} })
    assert.equal((await make(backend).svc.validateSnapshot({ dtcs: [] })).state, 'unavailable')
  })
})
