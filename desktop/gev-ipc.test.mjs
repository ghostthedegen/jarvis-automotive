import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fakeElectron } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { validateRequest, createGev, CHANNEL, STATE_CHANNEL } = require('./lib/gev.cjs')
const v = (raw) => validateRequest(raw).ok

test('capabilities, status, open, close and reload take no other keys', () => {
  for (const a of ['capabilities', 'status', 'open', 'close', 'reload']) {
    assert.ok(v({ action: a }), a)
    assert.ok(!v({ action: a, url: 'http://evil' }), a)
    assert.ok(!v({ action: a, extra: 1 }), a)
  }
})

test('flyTo: finite numbers in range, rangeM optional, nothing else', () => {
  assert.ok(v({ action: 'flyTo', lat: 51.5074, lon: -0.1278 }))
  assert.ok(v({ action: 'flyTo', lat: -90, lon: 180, rangeM: 100 }))
  const bad = [
    { lat: 91 }, { lat: -91 }, { lon: 181 }, { lon: -181 }, { rangeM: 99 }, { rangeM: 20000001 }, { lat: NaN }, { lon: Infinity }, { rangeM: -Infinity },
    { lat: '35' }, { lat: null }, { lat: undefined }, { lat: [] }, { lon: {} }, { rangeM: '1000' },
  ]
  for (const b of bad) assert.ok(!v({ action: 'flyTo', lat: 1, lon: 1, rangeM: 1000, ...b }), JSON.stringify(b))
  assert.ok(!v({ action: 'flyTo', lat: 1 }), 'missing lon')
  assert.ok(!v({ action: 'flyTo', lat: 1, lon: 1, place: 'London' }), 'a place name never crosses')
  assert.ok(!v({ action: 'goto', lat: 1, lon: 1, alt: 1000 }), 'the old attach-era action is gone')
  assert.ok(!v({ action: 'layers', op: 'add', id: 'wind' }), 'layers arrive with the next checkpoint')
})

test('layout: integers 0-20000 and a boolean', () => {
  const ok = { action: 'layout', x: 0, y: 74, width: 800, height: 600, visible: true }
  assert.ok(v(ok))
  for (const b of [{ x: -1 }, { y: 20001 }, { width: 1.5 }, { height: NaN }, { x: '1' }, { visible: 1 }, { visible: 'true' }, { width: Infinity }]) assert.ok(!v({ ...ok, ...b }), JSON.stringify(b))
})

test('malformed envelopes are refused', () => {
  const bad = [
    null, undefined, 0, 'status', [], [{ action: 'status' }], {}, { action: 'nope' }, { action: 5 }, { action: 'toString' }, { action: '__proto__' },
    JSON.parse('{"action":"status","__proto__":{"x":1}}'), Object.create({ action: 'status' }), new (class X { action = 'status' })(), { action: 'flyTo', lat: 1, lon: 1, pad: 'x'.repeat(700) },
  ]
  for (const b of bad) assert.ok(!v(b), String(JSON.stringify(b)).slice(0, 40))
  assert.ok(v(Object.assign(Object.create(null), { action: 'status' })))
  const cyc = { action: 'status' }
  cyc.self = cyc
  assert.ok(!v(cyc))
})

test('validateRequest returns a fresh object', () => {
  const raw = { action: 'flyTo', lat: 1, lon: 2, rangeM: 1000 }
  const r = validateRequest(raw)
  assert.notEqual(r.req, raw)
  assert.deepEqual(r.req, raw)
})

function setup({ trusted = true, dir = '/tmp/does-not-matter', child } = {}) {
  const f = fakeElectron({ child })
  const registered = []
  const gev = createGev({
    electron: f.electron, getWindow: () => f.win, isTrusted: (u) => trusted && u.startsWith('app://jarvis'), dir, log: () => {},
    register: (o) => registered.push(o), serverIdleMs: 30,
  })
  const event = { sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame }
  return { ...f, gev, event, registered, call: (raw, e = event) => gev.handle(e, raw) }
}

// verifyBuild reads real files; these tests point at a folder that has none, so use `dir: ''` for "not built".
test('senders other than the trusted main frame of the JARVIS window are rejected', async () => {
  const t = setup({ dir: '' })
  const other = { webContents: { mainFrame: { url: 'app://jarvis/' } } }
  assert.equal((await t.call({ action: 'status' }, { sender: other.webContents, senderFrame: other.webContents.mainFrame })).reason, 'rejected')
  assert.equal((await t.call({ action: 'status' }, { sender: t.win.webContents, senderFrame: { url: 'app://jarvis/' } })).reason, 'rejected')
  assert.equal((await t.call({ action: 'status' }, {})).reason, 'rejected')
  assert.equal((await t.call({ action: 'status' }, null)).reason, 'rejected')
  assert.equal((await setup({ trusted: false, dir: '' }).call({ action: 'status' })).reason, 'rejected')
  // the globe's own page can never call it
  const gevFrame = { url: 'app://gev/index.html?embed=1' }
  assert.equal((await t.call({ action: 'status' }, { sender: t.win.webContents, senderFrame: gevFrame })).reason, 'rejected')
})

test('capabilities says enabled; with no build, open reports unavailable and starts nothing', async () => {
  const t = setup({ dir: '' })
  const c = await t.call({ action: 'capabilities' })
  assert.deepEqual([c.ok, c.enabled, c.built], [true, true, false])
  const o = await t.call({ action: 'open' })
  assert.deepEqual([o.ok, o.phase, o.reason], [false, 'unavailable', 'not-built'])
  assert.equal(t.forks.length, 0)
  assert.equal(t.views.length, 0)
  assert.equal((await t.call({ action: 'flyTo', lat: 1, lon: 1 })).outcome, 'not_ready')
})

test('replies are field-whitelisted and small; the server secret and port never appear', async () => {
  const t = setup({ dir: '' })
  const r = await t.call({ action: 'status' })
  assert.deepEqual(Object.keys(r).sort(), ['built', 'enabled', 'ok', 'outcome', 'phase'])
  assert.ok(JSON.stringify(r).length < 2048)
  assert.equal(CHANNEL, 'jarvis:gev')
  assert.equal(STATE_CHANNEL, 'jarvis:gev-state')
})
