import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { FakeContents } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const adapter = require('./lib/gev-adapter.cjs')

const rad = (d) => (d * Math.PI) / 180

/** A fake God's Eye page: a camera that the fake runner moves, in a vm context. */
function fakePage({ ready = true, move = true, runnerResult = { ok: true }, startAt = { lat: 20, lon: 0 } } = {}) {
  const pose = { lat: startAt.lat, lon: startAt.lon, height: 20_000_000, heading: 0, pitch: -1.5 }
  const runs = []
  const Cesium = {
    Cartesian2: class { constructor(x, y) { this.x = x; this.y = y } },
    Cartographic: { fromCartesian: (c) => ({ latitude: rad(c.lat), longitude: rad(c.lon) }) },
  }
  const camera = {
    get positionCartographic() { return { latitude: rad(pose.lat), longitude: rad(pose.lon), height: pose.height } },
    get heading() { return pose.heading },
    get pitch() { return pose.pitch },
    pickEllipsoid: () => ({ lat: pose.lat, lon: pose.lon }),
  }
  const window = {
    Cesium,
    __godsEyeView: ready
      ? {
          viewer: { camera, scene: { canvas: { clientWidth: 800, clientHeight: 600 }, globe: { ellipsoid: {} } } },
          dataManager: { getAll: () => [{ enabled: true }, { enabled: false }, { enabled: true }] },
          voiceCommands: { runner: async (name, args) => { runs.push([name, args]); if (move && runnerResult.ok) Object.assign(pose, { lat: args.latitude, lon: args.longitude, height: args.rangeM * 1.2 }); return runnerResult } },
        }
      : undefined,
  }
  let now = 1_000_000
  class FakeDate extends Date { static now() { return now } }
  const fakeSetTimeout = (callback, ms) => setImmediate(() => { now += ms; callback() })
  const ctx = vm.createContext({ window, setTimeout: fakeSetTimeout, Date: FakeDate, Math, Promise, JSON, Number, Object })
  return { ctx, window, runs, pose, run: (code) => vm.runInContext(code, ctx) }
}

function contentsFor(page) {
  const c = new FakeContents()
  c.executeJavaScript = (code) => Promise.resolve(page.run(code))
  return c
}

test('status reads the camera and layer counts back from the page', async () => {
  const page = fakePage()
  const c = contentsFor(page)
  await adapter.injectAdapter(c)
  const r = await adapter.callAdapter(c, { op: 'status' })
  assert.equal(r.outcome, 'confirmed')
  assert.deepEqual([r.observed.camera.lookLat, r.observed.camera.heightM, r.observed.layers, r.observed.enabled], [20, 20_000_000, 3, 2])
})

test('flyTo is confirmed only when the camera ends up looking at the target', async () => {
  const page = fakePage()
  const c = contentsFor(page)
  await adapter.injectAdapter(c)
  const r = await adapter.callAdapter(c, { op: 'flyTo', lat: 51.5074, lon: -0.1278, rangeM: 150000 })
  assert.equal(r.outcome, 'confirmed')
  assert.deepEqual(JSON.parse(JSON.stringify(page.runs)), [['fly_to_location', { latitude: 51.5074, longitude: -0.1278, rangeM: 150000, waitForArrival: true }]])
  assert.ok(r.observed.offTargetKm < 0.01)
  assert.equal(r.observed.camera.lookLat, 51.5074)
})

test('a camera that did not move is unconfirmed; a refusing runner is failed; a thrown error is failed', async () => {
  const still = fakePage({ move: false })
  const c1 = contentsFor(still)
  await adapter.injectAdapter(c1)
  const u = await adapter.callAdapter(c1, { op: 'flyTo', lat: 51.5, lon: -0.1, rangeM: 150000 })
  assert.deepEqual([u.outcome, u.reason], ['unconfirmed', 'camera-not-at-target'])
  assert.ok(u.observed.offTargetKm > 1000)
  const refused = fakePage({ runnerResult: { ok: false, error: 'no' } })
  const c2 = contentsFor(refused)
  await adapter.injectAdapter(c2)
  assert.equal((await adapter.callAdapter(c2, { op: 'flyTo', lat: 1, lon: 1 })).outcome, 'failed')
  const boom = fakePage()
  boom.window.__godsEyeView.voiceCommands.runner = () => { throw new Error('page error with details') }
  const c3 = contentsFor(boom)
  await adapter.injectAdapter(c3)
  const t = await adapter.callAdapter(c3, { op: 'flyTo', lat: 1, lon: 1 })
  assert.deepEqual([t.outcome, t.reason], ['failed', 'adapter-error'])
  assert.ok(!JSON.stringify(t).includes('details'))
})

test('a page that is not ready answers not_ready and nothing is run', async () => {
  const page = fakePage({ ready: false })
  const c = contentsFor(page)
  await adapter.injectAdapter(c)
  assert.equal((await adapter.callAdapter(c, { op: 'status' })).outcome, 'not_ready')
  assert.equal((await adapter.callAdapter(c, { op: 'flyTo', lat: 1, lon: 1 })).outcome, 'not_ready')
  assert.deepEqual(page.runs, [])
  const none = new FakeContents()
  assert.equal((await adapter.callAdapter(none, { op: 'status' })).outcome, 'not_ready', 'no adapter in the page')
})

test('requests are rebuilt from whitelisted, in-range fields; anything else is refused before the page', async () => {
  const c = new FakeContents()
  for (const bad of [null, {}, { op: 'eval', code: 'alert(1)' }, { op: 'flyTo', lat: 91, lon: 0 }, { op: 'flyTo', lat: 0, lon: 181 }, { op: 'flyTo', lat: 0, lon: 0, rangeM: 1 }, { op: 'flyTo', lat: '1', lon: 0 }, { op: 'flyTo', lat: NaN, lon: 0 }]) {
    const r = await adapter.callAdapter(c, bad)
    assert.deepEqual([r.outcome, r.reason], ['failed', 'invalid'], JSON.stringify(bad))
  }
  assert.equal(c.executed, undefined, 'nothing reached the page')
  assert.deepEqual(adapter.buildRequest(7, { op: 'flyTo', lat: 1, lon: 2, rangeM: 500, extra: 'x' }), { id: 7, op: 'flyTo', lat: 1, lon: 2, rangeM: 500 })
  // the literal handed to the page is a JSON string of clean numbers, never the caller's text
  const probe = new FakeContents()
  probe.scripts = [['__jarvisGev', null]]
  await adapter.callAdapter(probe, { op: 'flyTo', lat: 1, lon: 2, note: '"; alert(1); "' })
  assert.ok(!probe.executed[0].includes('alert'))
})

test('replies are copied field by field: unknown keys, bad numbers and long reasons do not pass', () => {
  const r = adapter.cleanResult({ outcome: 'confirmed', secret: 'x', observed: { camera: { eyeLat: 1, heightM: 'big', evil: 1 }, layers: 3, extra: 1, target: { lat: 1, lon: 2, rangeM: 3, x: 4 } }, reason: 'a b/c' + 'x'.repeat(100) }, 9)
  assert.deepEqual(Object.keys(r).sort(), ['id', 'observed', 'outcome', 'reason'])
  assert.equal(r.observed.camera.heightM, null)
  assert.ok(!('evil' in r.observed.camera))
  assert.ok(r.reason.length <= 32 && !/[ /]/.test(r.reason))
  assert.equal(adapter.cleanResult({ outcome: 'bogus' }, 1).outcome, 'failed')
})

test('main rejects forged confirmations and invalid observed values', async () => {
  const invoke = async (req, observed) => adapter.callAdapter({ executeJavaScript: async () => ({ outcome: 'confirmed', observed }) }, req)
  const cam = { eyeLat: 0, eyeLon: 0, lookLat: 0, lookLon: 0, heightM: 1000 }
  for (const [req, observed] of [
    [{ op: 'flyTo', lat: 51, lon: 0 }, { camera: cam, offTargetKm: 0 }],
    [{ op: 'zoom', dir: 'in', amount: 'little' }, { camera: cam, before: { heightM: 1000 } }],
    [{ op: 'home' }, { camera: { ...cam, heightM: 23000000 } }],
    [{ op: 'layer', layerId: 'wind', enabled: true }, { layer: { id: 'wind', enabled: false } }],
    [{ op: 'selectCamera', cameraId: 'wanted' }, { selection: { kind: 'camera', id: 'other' } }],
  ]) assert.equal((await invoke(req, observed)).outcome, 'unconfirmed', req.op)
  const r = await invoke({ op: 'flyTo', lat: 90, lon: 180 }, { camera: { eyeLat: 900, eyeLon: 1800, lookLat: 999, lookLon: 999, heightM: 1e9 }, layers: 1000001, rows: [{ id: 'wind', count: -1 }], selection: { kind: 'camera', id: 'bad\u0000id', lat: 91, lon: -181 } })
  assert.equal(r.outcome, 'unconfirmed')
  assert.deepEqual([r.observed.camera.eyeLat, r.observed.camera.heightM, r.observed.layers, r.observed.selection.lat, r.observed.selection.lon], [null, null, null, null, null])
  assert.equal(r.observed.selection.id, '')
})
