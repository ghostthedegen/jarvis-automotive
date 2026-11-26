import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { FakeContents } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const adapter = require('./lib/gev-adapter.cjs')
const { VOICE_IDS } = require('./lib/gev-catalog.cjs')

const rad = (d) => (d * Math.PI) / 180

/** A fake God's Eye page with layers, a camera layer, a zoom runner and a start view, in a vm context. */
function fakePage({ cameras = [], zoomFactor = 0.5, zoomResult = { ok: true }, layerFlips = true, layerResult = { ok: true } } = {}) {
  // Advance VM timers in deadline order, giving promise continuations a turn between timers.
  let now = Date.now()
  const timers = []
  let scheduled = false
  const fakeSetTimeout = (callback, ms) => {
    timers.push({ callback, at: now + ms })
    timers.sort((a, b) => a.at - b.at)
    if (!scheduled) {
      scheduled = true
      setImmediate(function tick() {
        const timer = timers.shift()
        now = timer.at
        timer.callback()
        if (timers.length) setImmediate(tick)
        else scheduled = false
      })
    }
  }
  class FakeDate extends Date {
    static now() { return now }
  }
  const pose = { lat: 51.5, lon: -0.12, height: 100_000, heading: 0, pitch: -0.6 }
  const rows = new Map(VOICE_IDS.map((id) => [id, { id, name: id, enabled: false, stats: {} }]))
  const state = { active: null, cctvReads: 0 }
  const Cesium = { Cartesian2: class {}, Cartographic: { fromCartesian: (c) => ({ latitude: rad(c.lat), longitude: rad(c.lon) }) } }
  const camera = {
    get positionCartographic() { return { latitude: rad(pose.lat), longitude: rad(pose.lon), height: pose.height } },
    get heading() { return pose.heading },
    get pitch() { return pose.pitch },
    pickEllipsoid: () => ({ lat: pose.lat, lon: pose.lon }),
  }
  const cctvModule = {
    getUIState: () => {
      state.cctvReads++
      const ui = { count: cameras.length, loading: { active: false }, activeCamera: state.active ? cameras.find((c) => c.id === state.active) : null }
      Object.defineProperty(ui, 'cameras', { enumerable: true, get: () => cameras })
      return ui
    },
  }
  const runner = async (name, a) => {
    if (name === 'adjust_camera_zoom') {
      if (zoomResult.ok) pose.height *= a.direction === 'in' ? zoomFactor : 1 / zoomFactor
      return zoomResult
    }
    if (name === 'set_layer_visibility') {
      if (layerFlips && layerResult.ok) Object.assign(rows.get(a.layerId), { enabled: a.enabled, stats: a.enabled ? { count: 142, lastUpdate: Date.now(), source: 'USGS' } : {} })
      return layerResult
    }
    if (name === 'control_cctv') {
      const hit = cameras.find((c) => c.id === a.cameraQuery)
      if (hit) state.active = hit.id
      return hit ? { ok: true } : { ok: false, error: 'No camera matched' }
    }
    return { ok: true }
  }
  const window = {
    Cesium,
    __godsEyeView: {
      viewer: { camera, scene: { canvas: { clientWidth: 800, clientHeight: 600 }, globe: { ellipsoid: {} } } },
      dataManager: { getAll: () => [...rows.values()], isEnabled: (id) => rows.get(id)?.enabled === true, layers: new Map([['cctv', { module: cctvModule }]]) },
      voiceCommands: { runner },
      styleManager: { homeView: { lat: 35, lon: -82.5, height: 23_000_000 }, returnToStart: async () => Object.assign(pose, { lat: 35, lon: -82.5, height: 23_000_000 }) },
    },
  }
  const ctx = vm.createContext({ window, setTimeout: fakeSetTimeout, Date: FakeDate, Math, Promise, JSON, Number, Object, Array, String })
  return { rows, pose, state, now: () => now, run: (code) => vm.runInContext(code, ctx) }
}

async function boot(opts) {
  const page = fakePage(opts)
  const c = new FakeContents()
  c.executeJavaScript = (code) => Promise.resolve(page.run(code))
  await adapter.injectAdapter(c)
  return { page, call: (req) => adapter.callAdapter(c, req) }
}

const cam = (id, lat, lon, extra = {}) => ({ id, name: `Cam ${id}`, city: 'London', provider: 'Transport for London', lat, lon, feedType: 'image', isVideo: false, sourceKind: 'x', sourceStatus: 'ok', sourceLabel: 'TfL', credit: '', ...extra })

test('the adapter reports on exactly the layers the catalog lets JARVIS switch', () => {
  const m = /const LAYER_IDS = \[([^\]]*)\]/.exec(adapter.SOURCE)
  const ids = m[1].split(',').map((s) => s.trim().replace(/'/g, ''))
  assert.deepEqual([...ids].sort(), [...VOICE_IDS].sort())
})

test('zoom is confirmed only by a real height change in the right direction', async () => {
  const { call, page } = await boot()
  const inn = await call({ op: 'zoom', dir: 'in', amount: 'medium' })
  assert.equal(inn.outcome, 'confirmed')
  assert.equal(inn.observed.before.heightM, 100_000)
  assert.equal(inn.observed.camera.heightM, 50_000)
  const out = await call({ op: 'zoom', dir: 'out', amount: 'little' })
  assert.equal(out.outcome, 'confirmed')
  assert.equal(page.pose.height, 100_000)
})

test('zoom: a runner that says ok but moves nothing is unconfirmed; the minimum distance is its own reason; a throw is failed', async () => {
  const still = await boot({ zoomFactor: 1 })
  const started = still.page.now()
  const same = await still.call({ op: 'zoom', dir: 'in', amount: 'lot' })
  assert.deepEqual([same.outcome, same.reason], ['unconfirmed', 'height-unchanged'])
  assert.ok(still.page.now() - started >= 500, 'camera stability was observed for the settle period')
  const limit = await boot({ zoomResult: { ok: false, error: 'Camera is already at the minimum target distance' } })
  const r = await limit.call({ op: 'zoom', dir: 'in', amount: 'little' })
  assert.deepEqual([r.outcome, r.reason], ['unconfirmed', 'at-limit'])
  const refused = await boot({ zoomResult: { ok: false } })
  const o = await refused.call({ op: 'zoom', dir: 'out', amount: 'little' })
  assert.deepEqual([o.outcome, o.reason], ['failed', 'refused'])
})

test('home is confirmed against the pinned start view', async () => {
  const { call, page } = await boot()
  const r = await call({ op: 'home' })
  assert.equal(r.outcome, 'confirmed')
  assert.equal(r.observed.camera.heightM, 23_000_000)
  const lost = await boot()
  lost.page.run('window.__godsEyeView.styleManager.returnToStart = async () => {}')
  const u = await lost.call({ op: 'home' })
  assert.deepEqual([u.outcome, u.reason], ['unconfirmed', 'camera-not-home'])
  assert.ok(page.pose.height > 1e7)
})

test('a layer is confirmed by its own switch; the feed state and count come from the page, not the request', async () => {
  const { call, page } = await boot()
  const on = await call({ op: 'layer', layerId: 'earthquakes', enabled: true })
  assert.equal(on.outcome, 'confirmed')
  assert.deepEqual([on.observed.layer.enabled, on.observed.layer.count, on.observed.layer.feedState, on.observed.layer.source], [true, 142, 'nominal', 'USGS'])
  const off = await call({ op: 'layer', layerId: 'earthquakes', enabled: false })
  assert.deepEqual([off.outcome, off.observed.layer.enabled, off.observed.layer.feedState], ['confirmed', false, 'off'])
  const stuck = await boot({ layerFlips: false })
  const s = await stuck.call({ op: 'layer', layerId: 'wind', enabled: true })
  assert.deepEqual([s.outcome, s.reason], ['unconfirmed', 'layer-not-switched'])
  const no = await boot({ layerFlips: false, layerResult: { ok: false, error: 'x' } })
  assert.deepEqual([(await no.call({ op: 'layer', layerId: 'wind', enabled: true })).outcome], ['failed'])
  assert.ok(page.rows.get('earthquakes'))
})

test('status carries every layer row with a feed state read from its stats', async () => {
  const { call, page } = await boot()
  Object.assign(page.rows.get('flights'), { enabled: true, stats: { count: 5, lastUpdate: Date.now(), source: 'adsb' } })
  Object.assign(page.rows.get('wind'), { enabled: true, stats: { loading: true } })
  Object.assign(page.rows.get('traffic'), { enabled: true, stats: { error: 'boom' } })
  Object.assign(page.rows.get('radio'), { enabled: true, stats: { count: 3, partial: true } })
  const r = await call({ op: 'status' })
  const by = Object.fromEntries(r.observed.rows.map((x) => [x.id, x.feedState]))
  assert.deepEqual([by.flights, by.wind, by.traffic, by.radio, by.earthquakes], ['nominal', 'loading', 'unavailable', 'partial', 'off'])
  assert.equal(r.observed.rows.length, VOICE_IDS.length)
  assert.equal(r.observed.selection, null)
})

test('cameras: nearest first, inside the radius, capped, from one read of the camera layer', async () => {
  const list = [cam('far', 52.5, -0.12), cam('b', 51.52, -0.12), cam('a', 51.505, -0.12), cam('c', 51.55, -0.2)]
  const { call, page } = await boot({ cameras: list })
  await call({ op: 'layer', layerId: 'cctv', enabled: true })
  const r = await call({ op: 'cameras', lat: 51.5, lon: -0.12, radiusKm: 20, limit: 2 })
  assert.equal(r.outcome, 'confirmed')
  assert.deepEqual(r.observed.cameras.map((c) => c.id), ['a', 'b'])
  assert.equal(r.observed.cameraMatches, 3)
  assert.equal(r.observed.cameraTotal, 4)
  assert.ok(r.observed.cameras[0].distKm < r.observed.cameras[1].distKm)
  await call({ op: 'cameras', lat: 51.5, lon: -0.12, radiusKm: 20, limit: 5 })
  assert.equal(page.state.cctvReads, 1, 'the camera layer is read once and cached')
})

test('cameras: layer off is a failure with its own reason; none nearby is an honest empty list', async () => {
  const off = await boot({ cameras: [cam('a', 51.5, -0.12)] })
  const r = await off.call({ op: 'cameras', lat: 51.5, lon: -0.12, radiusKm: 10, limit: 5 })
  assert.deepEqual([r.outcome, r.reason], ['failed', 'layer-off'])
  const empty = await boot({ cameras: [cam('a', 10, 10)] })
  await empty.call({ op: 'layer', layerId: 'cctv', enabled: true })
  const e = await empty.call({ op: 'cameras', lat: 51.5, lon: -0.12, radiusKm: 10, limit: 5 })
  assert.deepEqual([e.outcome, e.observed.cameras.length], ['confirmed', 0])
})

test('selectCamera: confirmed by the page reporting that camera active; a wrong id is never confirmed', async () => {
  const { call, page } = await boot({ cameras: [cam('jam-1', 51.5, -0.12, { isVideo: true, feedType: 'mp4' })] })
  const ok = await call({ op: 'selectCamera', cameraId: 'jam-1' })
  assert.equal(ok.outcome, 'confirmed')
  assert.deepEqual([ok.observed.selection.kind, ok.observed.selection.id, ok.observed.selection.isVideo], ['camera', 'jam-1', true])
  const wrong = await call({ op: 'selectCamera', cameraId: 'nope' })
  assert.notEqual(wrong.outcome, 'confirmed')
  assert.equal(wrong.reason, 'camera-not-selected')
  assert.equal(page.state.active, 'jam-1', 'the previous selection is untouched')
  const status = await call({ op: 'status' })
  assert.equal(status.observed.selection.id, 'jam-1')
})

test('negative requests never reach the page: wrong enums, ids, ranges and text', async () => {
  const c = new FakeContents()
  const bad = [
    { op: 'zoom', dir: 'sideways', amount: 'lot' }, { op: 'zoom', dir: 'in', amount: 'huge' }, { op: 'zoom', dir: 'in' },
    { op: 'layer', layerId: 'openai-realtime', enabled: true }, { op: 'layer', layerId: 'wind', enabled: 'yes' }, { op: 'layer', layerId: '__proto__', enabled: true },
    { op: 'cameras', lat: 0, lon: 0, radiusKm: 0, limit: 5 }, { op: 'cameras', lat: 0, lon: 0, radiusKm: 500, limit: 5 }, { op: 'cameras', lat: 0, lon: 0, radiusKm: 5, limit: 0 }, { op: 'cameras', lat: 0, lon: 0, radiusKm: 5, limit: 51 },
    { op: 'selectCamera', cameraId: "x'); alert(1); ('" }, { op: 'selectCamera', cameraId: '' }, { op: 'selectCamera', cameraId: 'a'.repeat(65) }, { op: 'selectCamera', cameraId: 7 },
  ]
  for (const b of bad) assert.deepEqual([(await adapter.callAdapter(c, b)).reason], ['invalid'], JSON.stringify(b))
  assert.equal(c.executed, undefined)
  const request = adapter.buildRequest(1, { op: 'cameras', lat: 1, lon: 2, radiusKm: 5, limit: 3, note: 'x' })
  assert.equal(request.note, undefined)
  assert.ok(request.providers.includes('transport for london'))
  assert.deepEqual(adapter.buildRequest(1, { op: 'zoom', dir: 'in', amount: 'lot', x: 1 }), { id: 1, op: 'zoom', dir: 'in', amount: 'lot' })
})

test('replies keep only known rows and fields, with strings bounded', () => {
  const r = adapter.cleanResult({
    outcome: 'confirmed',
    observed: {
      rows: [{ id: 'wind', name: 'Wind', enabled: true, feedState: 'nominal', count: 3, source: 'x'.repeat(200), evil: 1 }, { id: 'not-a-layer', enabled: true }, { id: 'wind', feedState: 'bogus' }],
      selection: { kind: 'camera', id: 'a\u0000b', name: 'N'.repeat(500), provider: 'P', isVideo: true, secret: 's' },
      cameras: [{ id: 'c1', name: 'n', distKm: 1.5, feedType: 'mp4', terms: 'ignored' }],
    },
  }, 4)
  assert.deepEqual(r.observed.rows.map((x) => [x.id, x.feedState]), [['wind', 'nominal'], ['wind', 'unavailable']])
  assert.equal(r.observed.rows[0].source.length, 60)
  assert.ok(!('evil' in r.observed.rows[0]))
  assert.equal(r.observed.selection.id, '')
  assert.equal(r.observed.selection.name.length, 80)
  assert.ok(!('secret' in r.observed.selection))
  assert.equal(r.observed.cameras[0].distKm, 1.5)
  assert.ok(!('terms' in r.observed.cameras[0]))
})

 test('camera policy filters before the nearest 50 limit', async () => {
  const list = Array.from({ length: 51 }, (_, i) => cam(`blocked-${i}`, 51.5 + i * 0.00001, -0.12, { provider: 'Withheld' }))
  list.push(cam('eligible', 51.51, -0.12, { provider: 'Transport for London' }))
  const { call } = await boot({ cameras: list })
  await call({ op: 'layer', layerId: 'cctv', enabled: true })
  const r = await call({ op: 'cameras', lat: 51.5, lon: -0.12, radiusKm: 20, limit: 50 })
  assert.deepEqual(r.observed.cameras.map((c) => c.id), ['eligible'])
})
