import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fakeElectron } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { validateRequest, createGev } = require('./lib/gev.cjs')
const v = (raw) => validateRequest(raw)

test('new actions: exact keys, ranges, defaults and nothing else', () => {
  assert.deepEqual(v({ action: 'search', query: "St. John's" }).req, { action: 'search', query: "St. John's" })
  assert.deepEqual(v({ action: 'zoom', dir: 'in' }).req, { action: 'zoom', dir: 'in', amount: 'little' })
  assert.deepEqual(v({ action: 'layer', id: 'earthquakes', enabled: false }).req, { action: 'layer', id: 'earthquakes', enabled: false })
  assert.deepEqual(v({ action: 'cameras', lat: 51.5, lon: -0.1 }).req, { action: 'cameras', lat: 51.5, lon: -0.1, radiusKm: 25, limit: 20 })
  assert.deepEqual(v({ action: 'choose', index: 4 }).req, { action: 'choose', index: 4 })
  assert.deepEqual(v({ action: 'selectCamera', id: 'tfl:JamCams_00001.05' }).req, { action: 'selectCamera', id: 'tfl:JamCams_00001.05' })
  assert.ok(v({ action: 'home' }).ok && v({ action: 'describe' }).ok)
  const bad = [
    { action: 'search' }, { action: 'search', query: '' }, { action: 'search', query: 'x'.repeat(81) }, { action: 'search', query: 'a;b' }, { action: 'search', query: 'a', extra: 1 }, { action: 'search', query: 7 },
    { action: 'choose', index: 5 }, { action: 'choose', index: -1 }, { action: 'choose', index: 1.5 }, { action: 'choose' },
    { action: 'zoom', dir: 'up' }, { action: 'zoom', dir: 'in', amount: 'max' }, { action: 'zoom' },
    { action: 'layer', id: 'google-places', enabled: true }, { action: 'layer', id: 'wind' }, { action: 'layer', id: 'wind', enabled: 1 },
    { action: 'cameras', lat: 91, lon: 0 }, { action: 'cameras', lat: 0, lon: 0, radiusKm: 201 }, { action: 'cameras', lat: 0, lon: 0, radiusKm: 0 }, { action: 'cameras', lat: 0, lon: 0, limit: 51 }, { action: 'cameras', lat: 0, lon: 0, limit: 2.5 },
    { action: 'selectCamera', id: '' }, { action: 'selectCamera', id: 'a b; rm' }, { action: 'selectCamera', id: 'x'.repeat(65) }, { action: 'selectCamera' },
    { action: 'home', x: 1 }, { action: 'describe', verbose: true },
  ]
  for (const raw of bad) assert.equal(v(raw).ok, false, JSON.stringify(raw))
})

const CAM = (id, provider, extra = {}) => ({ kind: 'camera', id, name: `Cam ${id}`, provider, lat: 51.5, lon: -0.1, isVideo: false, feedType: 'image', distKm: 1, ...extra })

function setup({ replies = {}, selection = null } = {}) {
  const clock = { t: 1_000_000 }
  const calls = []
  const f = fakeElectron()
  const view = {
    isAlive: () => true, ensure: () => true, destroy() {}, release() {}, reload: () => true, layout() {}, phase: () => 'ready', contents: () => null,
    snapshot: () => ({ phase: 'ready', camera: null, rows: [], selection }),
    call: async (req) => {
      calls.push(req)
      const r = replies[req.op]
      return typeof r === 'function' ? r(req, calls) : r ?? { id: 1, outcome: 'confirmed', observed: null }
    },
  }
  const rows = [
    ['London', 51.507, -0.128, 8_799_728, 'GB'], ['Cambridge', 52.2, 0.117, 123_867, 'GB'], ['Cambridge', 42.373, -71.11, 118_403, 'US'],
  ]
  const { createPlaces } = require('./lib/gev-places.cjs')
  const places = createPlaces({ dir: '/x', fsImpl: { readFileSync: () => JSON.stringify({ rows }) } })
  const gev = createGev({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, dir: '/x', createView: ({ onChange }) => { view.changed = onChange; return view }, createServer: () => ({ state: () => 'ready', start: async () => ({ ok: true }), stop() {}, endpoint: () => null }), register: () => null, places, now: () => clock.t, cameraWaitMs: 5000, sleep: async () => { clock.t += 1000 } })
  return { gev, calls, clock, view, win: f.win, dispatch: (raw) => gev.dispatch(validateRequest(raw).req) }
}

test('zoom, home, layer and selectCamera go to the page as the same adapter ops, and the reply says what was observed', async () => {
  const t = setup({ replies: { zoom: { id: 1, outcome: 'unconfirmed', observed: null, reason: 'at-limit' }, layer: { id: 2, outcome: 'confirmed', observed: { layer: { id: 'earthquakes', name: 'Earthquakes', enabled: true, feedState: 'nominal', count: 142, source: 'USGS', ageSec: 1 } } } } })
  const z = await t.dispatch({ action: 'zoom', dir: 'in', amount: 'lot' })
  assert.deepEqual([z.ok, z.outcome, z.reason], [false, 'unconfirmed', 'at-limit'])
  const l = await t.dispatch({ action: 'layer', id: 'earthquakes', enabled: true })
  assert.deepEqual([l.ok, l.observed.layer.count], [true, 142])
  await t.dispatch({ action: 'home' })
  assert.equal((await t.dispatch({ action: 'selectCamera', id: 'c1' })).reason, 'refused')
  assert.deepEqual(t.calls.map((c) => c.op), ['zoom', 'layer', 'home'])
  assert.deepEqual(t.calls[0], { op: 'zoom', dir: 'in', amount: 'lot' })
  assert.deepEqual(t.calls[1], { op: 'layer', layerId: 'earthquakes', enabled: true })
})

test('search: one place is returned plainly; an ambiguous name is offered, never guessed, and the offer expires', async () => {
  const t = setup()
  const one = await t.dispatch({ action: 'search', query: 'London' })
  assert.deepEqual([one.places.kind, one.places.candidates[0].country], ['one', 'United Kingdom'])
  assert.equal(t.calls.length, 0, 'a search never touches the globe')
  const many = await t.dispatch({ action: 'search', query: 'Cambridge' })
  assert.equal(many.places.kind, 'many')
  assert.deepEqual(Object.keys(many.places.candidates[0]).sort(), ['country', 'lat', 'lon', 'name', 'rangeM'])
  const c = await t.dispatch({ action: 'choose', index: 1 })
  assert.equal(t.calls[0].op, 'flyTo')
  assert.equal(c.places.candidates[0].name, 'Cambridge')
  const again = await t.dispatch({ action: 'choose', index: 1 })
  assert.deepEqual([again.ok, again.reason], [false, 'no-pending'], 'a choice is used once')
  await t.dispatch({ action: 'search', query: 'Cambridge' })
  t.clock.t += 31_000
  assert.equal((await t.dispatch({ action: 'choose', index: 0 })).reason, 'no-pending', 'expires after 30 s')
  await t.dispatch({ action: 'search', query: 'Cambridge' })
  assert.equal((await t.dispatch({ action: 'choose', index: 4 })).reason, 'no-pending', 'an index that was not offered')
  assert.equal((await t.dispatch({ action: 'search', query: 'Paris, Texas' })).reason, 'unknown-region')
  assert.equal((await t.dispatch({ action: 'search', query: 'Narnia' })).places.kind, 'none')
})

test('describe adds the nearest city from the offline list', async () => {
  const camera = { eyeLat: 50.4, eyeLon: -0.12, heightM: 87_000, headingDeg: 0, pitchDeg: -36, lookLat: 51.508, lookLon: -0.128 }
  const t = setup({ replies: { status: { id: 1, outcome: 'confirmed', observed: { camera, rows: [], selection: null } } } })
  const d = await t.dispatch({ action: 'describe' })
  assert.deepEqual([d.ok, d.place.name, d.place.country], [true, 'London', 'United Kingdom'])
  const far = setup({ replies: { status: { id: 1, outcome: 'confirmed', observed: { camera: { ...camera, lookLat: 0, lookLon: 0 } } } } })
  assert.equal((await far.dispatch({ action: 'describe' })).place, null)
})

test('cameras: switches the camera layer on, waits for it to load, offers only authorised feeds and counts the rest', async () => {
  let reads = 0
  const t = setup({
    replies: {
      layer: { id: 1, outcome: 'confirmed', observed: { layer: null } },
      cameras: () => {
        reads++
        const cameras = [CAM('a', 'Transport for London', { isVideo: true }), CAM('b', 'Transport for London'), CAM('c', 'Caltrans'), CAM('d', 'Austin Transportation & Public Works')]
        return { id: 2, outcome: 'confirmed', observed: { cameras, cameraTotal: 900, cameraMatches: 4, cameraLoading: reads < 3 } }
      },
    },
  })
  const r = await t.dispatch({ action: 'cameras', lat: 51.5, lon: -0.1, radiusKm: 25, limit: 20 })
  assert.equal(t.calls[0].op, 'layer')
  assert.deepEqual([t.calls[0].layerId, t.calls[0].enabled], ['cctv', true])
  assert.equal(reads, 3, 'polled until the layer finished loading')
  assert.deepEqual(r.observed.cameras.map((c) => [c.id, c.cameraKind, c.creditLine]), [['a', 'video', 'Powered by TfL Open Data'], ['b', 'still', 'Powered by TfL Open Data']])
  assert.deepEqual([r.observed.cameraOffered, r.observed.cameraWithheld], [2, 2])
  assert.equal(r.reason, undefined)
  const capped = await t.dispatch({ action: 'cameras', lat: 51.5, lon: -0.1, radiusKm: 25, limit: 1 })
  assert.equal(capped.observed.cameras.length, 1)
})

test('cameras: still loading at the deadline says so; a layer that would not switch on is a failure, not an empty list', async () => {
  const slow = setup({ replies: { layer: { id: 1, outcome: 'confirmed', observed: null }, cameras: { id: 2, outcome: 'confirmed', observed: { cameras: [], cameraLoading: true } } } })
  const r = await slow.dispatch({ action: 'cameras', lat: 1, lon: 1, radiusKm: 5, limit: 5 })
  assert.deepEqual([r.ok, r.reason, r.observed.cameras.length], [true, 'cameras-loading', 0])
  const refused = setup({ replies: { layer: { id: 1, outcome: 'unconfirmed', observed: null, reason: 'layer-not-switched' } } })
  const f = await refused.dispatch({ action: 'cameras', lat: 1, lon: 1, radiusKm: 5, limit: 5 })
  assert.deepEqual([f.ok, f.outcome, f.reason], [false, 'unconfirmed', 'layer-not-switched'])
  assert.equal(refused.calls.length, 1, 'no camera read after a failed switch')
})

test('selected camera is authorised in descriptions and snapshots', async () => {
  const withheld = CAM('x', 'Caltrans')
  const t = setup({ replies: { status: { outcome: 'confirmed', observed: { selection: withheld } } } })
  assert.equal((await t.dispatch({ action: 'describe' })).observed.selection, null)
  assert.equal((await t.dispatch({ action: 'status' })).observed.selection, null)
  const allowed = setup({ replies: { status: { outcome: 'confirmed', observed: { selection: CAM('t', 'Transport for London') } } } })
  assert.equal((await allowed.dispatch({ action: 'describe' })).observed.selection.terms, 'Open Government Licence')
})

 test('native selection snapshot withholds an unauthorised camera from renderer state', () => {
  const t = setup({ selection: CAM('secret-camera', 'Caltrans') })
  t.view.changed()
  assert.equal(t.win.sent.length, 1)
  assert.equal(t.win.sent[0][1].selection, null)
  assert.doesNotMatch(JSON.stringify(t.win.sent), /secret-camera|Caltrans/)
})
