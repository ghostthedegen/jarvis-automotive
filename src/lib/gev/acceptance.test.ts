import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OFF, parseReply, type GevCamera, type GevCard, type GevReply } from './client'
import { runGev, type GevApi } from './runner'
import { describeLine, gotoLine, homeLine, layerLine, selectCameraLine, zoomLine, chooseLine } from './speech'

const cam = (o: Partial<GevCamera> = {}): GevCamera => ({ eyeLat: 50.4, eyeLon: -0.13, heightM: 87_267, headingDeg: 0, pitchDeg: -36, lookLat: 51.508, lookLon: -0.128, ...o })
const reply = (o: Partial<GevReply> = {}): GevReply => ({ ...OFF, ok: true, outcome: 'confirmed', phase: 'ready', enabled: true, built: true, verified: true, ...o })
const card = (o: Partial<GevCard> = {}): GevCard => ({ kind: 'camera', id: 'c1', name: 'Oxford Circus', lat: 51.5, lon: -0.14, city: 'London', provider: 'Transport for London', cameraKind: 'still', terms: 'Open Government Licence', creditLine: 'Powered by TfL Open Data', ...o })
const nap = async () => {}

function api(o: Partial<GevApi> = {}): GevApi & { calls: string[] } {
  const calls: string[] = []
  const rec = (n: string, r: GevReply) => async () => (calls.push(n), r)
  return {
    calls,
    open: rec('open', reply({ verified: false })),
    close: rec('close', reply({ phase: 'off' })),
    reload: rec('reload', reply()),
    status: rec('status', reply({ camera: cam() })),
    goto: async () => (calls.push('goto'), reply({ observed: { camera: cam(), offTargetKm: 0.09 } })),
    layer: async () => (calls.push('layer'), reply()),
    search: async () => (calls.push('search'), reply({ places: { kind: 'one', candidates: [{ name: 'Llandudno', country: 'United Kingdom', lat: 53.32, lon: -3.83, rangeM: 150000 }] } })),
    choose: async () => (calls.push('choose'), reply({ observed: { camera: cam(), offTargetKm: 0 }, places: { kind: 'one', candidates: [{ name: 'Cambridge', country: 'Canada', lat: 43.36, lon: -80.31, rangeM: 150000 }] } })),
    zoom: async () => (calls.push('zoom'), reply({ observed: { camera: cam({ heightM: 40_000 }), offTargetKm: null } })),
    home: async () => (calls.push('home'), reply({ observed: { camera: cam({ heightM: 20_000_000 }), offTargetKm: null } })),
    describe: async () => (calls.push('describe'), reply()),
    cameras: async () => (calls.push('cameras'), reply({ observed: { camera: null, offTargetKm: null, cameras: [card(), card({ id: 'c2', name: 'Bank', cameraKind: 'video', isVideo: true })], cameraWithheld: 0 } })),
    selectCamera: async () => (calls.push('selectCamera'), reply({ observed: { camera: null, offTargetKm: null, selection: card() } })),
    ...o,
  }
}

test('acceptance 1: "open God\'s Eye and show London" speaks once, after the camera look-at is read back, naming the place and the height', async () => {
  const a = api()
  const r = await runGev({ kind: 'open', then: { kind: 'goto', name: 'London', lat: 51.5072, lon: -0.1276, alt: 150000 } }, a, nap)
  assert.equal(r.line, 'The globe is over London, 87 km up.')
  assert.equal(r.area, 'globe')
  assert.ok(a.calls.indexOf('open') < a.calls.indexOf('goto'))
  assert.ok(!/opening/i.test(r.line), 'no early "opening" line: the reply comes after the read-back')
})

test('acceptance 1b: a fly that the globe did not confirm is never reported as done, and says where the globe actually is', async () => {
  const a = api({ goto: async () => reply({ ok: false, outcome: 'unconfirmed', verified: false, reason: 'camera-not-at-target', observed: { camera: cam({ lookLat: 10, lookLon: 10, heightM: 20_000_000 }), offTargetKm: 5000 } }) })
  const r = await runGev({ kind: 'open', then: { kind: 'goto', name: 'London', lat: 51.5, lon: -0.1, alt: 150000 } }, a, nap)
  assert.match(r.line, /asked the globe to move to London, but it didn’t confirm/)
  assert.match(r.line, /10\.00 north, 10\.00 east, 20,000 km up/)
  assert.ok(!/The globe is over London/.test(r.line))
})

test('a globe that never comes up: the compound says why and does nothing else', async () => {
  const a = api({ open: async () => reply({ ok: false, phase: 'unavailable', reason: 'not-built' }) })
  const r = await runGev({ kind: 'open', then: { kind: 'goto', name: 'London', lat: 51.5, lon: -0.1, alt: 1 } }, a, nap)
  assert.match(r.line, /isn’t part of this copy/)
  assert.deepEqual(a.calls, [])
})

test('acceptance 2: zoom is read back from the height; the limit and a no-op are different, honest answers', async () => {
  assert.equal((await runGev({ kind: 'zoom', dir: 'in', amount: 'medium' }, api(), nap)).line, 'Zoomed in. The globe is now 40 km up.')
  assert.equal((await runGev({ kind: 'zoom', dir: 'out', amount: 'lot' }, api({ zoom: async () => reply({ observed: { camera: cam({ heightM: 7_300_000 }), offTargetKm: null } }) }), nap)).line, 'Zoomed out. The globe is now 7,300 km up.')
  const limit = await runGev({ kind: 'zoom', dir: 'in', amount: 'lot' }, api({ zoom: async () => reply({ ok: false, outcome: 'unconfirmed', verified: false, reason: 'at-limit' }) }), nap)
  assert.equal(limit.line, 'The globe is already as close as it goes.')
  const same = await runGev({ kind: 'zoom', dir: 'in', amount: 'lot' }, api({ zoom: async () => reply({ ok: false, outcome: 'unconfirmed', verified: false, reason: 'height-unchanged' }) }), nap)
  assert.match(same.line, /its height didn’t change/)
  assert.equal(homeLine(reply({ observed: { camera: cam({ heightM: 20_000_000 }), offTargetKm: null } })), 'The globe is back at its home view, 20,000 km up.')
  assert.match(homeLine(reply({ ok: false, verified: false, outcome: 'unconfirmed', reason: 'camera-not-home' })), /didn’t confirm/)
})

test('acceptance 3: cameras: count, kind of feed, who they belong to; the globe flies there first', async () => {
  const a = api()
  const r = await runGev({ kind: 'cameras', near: { name: 'London', lat: 51.5, lon: -0.1 } }, a, nap)
  assert.deepEqual(a.calls.filter((c) => c === 'goto' || c === 'cameras'), ['goto', 'cameras'])
  assert.equal(r.line, 'I found 2 public cameras near London: 1 is a still image refreshed every few minutes and 1 is live video. From Transport for London. Which one?')
  assert.equal(r.area, 'globe')
})

test('acceptance 3b: none found says so honestly, mentions what was left out and a layer still loading', async () => {
  const none = (extra: Partial<NonNullable<GevReply['observed']>> = {}, reason?: string) => api({ cameras: async () => reply({ reason, observed: { camera: null, offTargetKm: null, cameras: [], ...extra } }) })
  assert.equal((await runGev({ kind: 'cameras', near: { name: 'Springfield', lat: 1, lon: 1 } }, none(), nap)).line, 'I have no authorised public camera feeds near Springfield.')
  assert.match((await runGev({ kind: 'cameras', near: { name: 'Rome', lat: 41.9, lon: 12.5 } }, none({ cameraWithheld: 3 }), nap)).line, /left out 3 cameras from sources that don’t state their terms/)
  assert.match((await runGev({ kind: 'cameras', near: { name: 'Rome', lat: 41.9, lon: 12.5 } }, none({}, 'cameras-loading'), nap)).line, /still loading, so try again/)
})

test('acceptance 3c: cameras here, by name lookup, and an unconfirmed fly never lists cameras', async () => {
  const a = api()
  await runGev({ kind: 'cameras', near: 'here' }, a, nap)
  assert.ok(!a.calls.includes('goto'))
  const q = api()
  await runGev({ kind: 'cameras', near: { query: 'llandudno' } }, q, nap)
  assert.deepEqual(q.calls.filter((c) => ['search', 'goto', 'cameras'].includes(c)), ['search', 'goto', 'cameras'])
  const stuck = api({ goto: async () => reply({ ok: false, outcome: 'unconfirmed', verified: false }) })
  const r = await runGev({ kind: 'cameras', near: { name: 'London', lat: 51.5, lon: -0.1 } }, stuck, nap)
  assert.ok(!stuck.calls.includes('cameras'))
  assert.match(r.line, /didn’t confirm/)
})

test('acceptance 3d: picking a camera shows it and says whether it is live video or a refreshed still; a wrong pick is not confirmed', async () => {
  const cams = [card(), card({ id: 'c2', name: 'Bank', cameraKind: 'video', isVideo: true, creditLine: 'Powered by TfL Open Data' })]
  const a = api({ selectCamera: async () => reply({ observed: { camera: null, offTargetKm: null, selection: card({ id: 'c2', name: 'Bank', isVideo: true }) } }) })
  const live = await runGev({ kind: 'pick_camera', index: 1 }, a, nap, { cameras: cams, selectedId: '' })
  assert.equal(live.line, 'Showing Bank. It is live video. Powered by TfL Open Data.')
  const still = await runGev({ kind: 'pick_camera', index: 0 }, api(), nap, { cameras: cams, selectedId: '' })
  assert.match(still.line, /It is a still image refreshed every few minutes/)
  const next = api()
  await runGev({ kind: 'pick_camera', rel: 1 }, next, nap, { cameras: cams, selectedId: 'c1' })
  assert.ok(next.calls.includes('selectCamera'))
  const wrong = await runGev({ kind: 'pick_camera', index: 0 }, api({ selectCamera: async () => reply({ ok: false, outcome: 'failed', verified: false, reason: 'camera-not-selected' }) }), nap, { cameras: cams, selectedId: '' })
  assert.match(wrong.line, /didn’t confirm/)
  const nothing = await runGev({ kind: 'pick_camera', index: 0 }, api(), nap, { cameras: [], selectedId: '' })
  assert.match(nothing.line, /don’t have a camera listed/)
})

test('places: an ambiguous name asks which one; choosing flies and names the country; an expired offer is said so', async () => {
  const many = api({ search: async () => reply({ places: { kind: 'many', candidates: [{ name: 'Cambridge', country: 'United Kingdom', lat: 52.2, lon: 0.1, rangeM: 1 }, { name: 'Cambridge', country: 'Canada', lat: 43.3, lon: -80.3, rangeM: 1 }, { name: 'Cambridge', country: 'United States', lat: 42.3, lon: -71.1, rangeM: 1 }] } }) })
  const r = await runGev({ kind: 'search', query: 'cambridge' }, many, nap)
  assert.equal(r.line, 'cambridge could be in United Kingdom, Canada or United States. Which one?')
  assert.ok(!many.calls.includes('goto'), 'no guess')
  assert.equal((await runGev({ kind: 'pick_place', index: 1 }, api(), nap)).line, 'The globe is over Cambridge, Canada, 87 km up.')
  const gone = await runGev({ kind: 'pick_place', index: 0 }, api({ choose: async () => reply({ ok: false, verified: false, reason: 'no-pending' }) }), nap)
  assert.match(gone.line, /lost track/)
  assert.match(chooseLine('springfield', { kind: 'many', candidates: [{ name: 'S', country: 'United States', lat: 0, lon: 0, rangeM: 1 }, { name: 'S', country: 'United States', lat: 1, lon: 1, rangeM: 1 }] }), /only hold countries, not regions/)
  const none = await runGev({ kind: 'search', query: 'narnia' }, api({ search: async () => reply({ ok: false, places: { kind: 'none', candidates: [] } }) }), nap)
  assert.equal(none.line, 'I couldn’t find a place called narnia in my offline list.')
  const unavailable = await runGev({ kind: 'search', query: 'narnia' }, api({ search: async () => reply({ ok: false, reason: 'no-places', places: { kind: 'none', candidates: [] } }) }), nap)
  assert.equal(unavailable.line, 'Place lookup is unavailable right now.')
  const region = await runGev({ kind: 'search', query: 'paris, texas' }, api({ search: async () => reply({ ok: false, reason: 'unknown-region', places: { kind: 'none', candidates: [] } }) }), nap)
  assert.match(region.line, /only narrow places down by country/)
})

test('layers: what is said comes from the globe\'s own row (switch, feed state, count), and caveats stay for simulated or key-gated layers', () => {
  const row = (o = {}) => ({ id: 'earthquakes', name: 'Earthquakes', enabled: true, feedState: 'nominal' as const, count: 142, source: 'USGS', ageSec: 3, ...o })
  const L = (o = {}, id = 'earthquakes') => layerLine('add', id, { ok: true, verified: true, observed: { camera: null, offTargetKm: null, layer: row(o) } })
  assert.equal(L(), 'Earthquakes is on and showing 142 items from USGS.')
  assert.equal(L({ count: 0 }), 'Earthquakes is switched on, but the feed returned nothing yet.')
  assert.equal(L({ count: 0, feedState: 'loading' }), 'Earthquakes is switched on and its feed is still loading.')
  assert.equal(L({ count: 0, feedState: 'unavailable' }), 'Earthquakes is switched on, but its feed is unavailable.')
  assert.match(L({ feedState: 'stale' }), /showing 142 items from USGS, and the feed is stale/)
  assert.match(L({ id: 'traffic', name: 'Traffic' }, 'traffic'), /simulated/)
  assert.equal(layerLine('remove', 'earthquakes', { ok: true, verified: true, observed: { camera: null, offTargetKm: null, layer: row({ enabled: false, count: 0, feedState: 'off' }) } }), 'Earthquakes is off.')
  assert.equal(layerLine('add', 'earthquakes', { ok: false, verified: false, reason: 'layer-not-switched', observed: { camera: null, offTargetKm: null } }), 'I asked for earthquakes, but the globe didn’t confirm it.')
})

test('"what am I looking at": the place from the offline list, the camera height, the selection and the layers that are on', () => {
  const r = reply({ place: { name: 'London', country: 'United Kingdom', distKm: 0.1 }, observed: { camera: cam(), offTargetKm: null, selection: card(), rows: [{ id: 'wind', name: 'Wind', enabled: true, feedState: 'nominal', count: 1, source: '', ageSec: 0 }, { id: 'radio', name: 'Radio', enabled: false, feedState: 'off', count: 0, source: '', ageSec: null }] } })
  assert.equal(describeLine(r), 'The globe is over London, United Kingdom, 87 km up. A camera is selected: Oxford Circus. Layers on: Wind.')
  const open = describeLine(reply({ place: null, observed: { camera: cam({ lookLat: 0, lookLon: 0, heightM: 2_500_000 }), offTargetKm: null, rows: [] } }))
  assert.equal(open, 'The globe is over 0.00 north, 0.00 east, 2,500 km up. No data layers are on.')
})

test('property: no spoken line claims success when the globe did not confirm', () => {
  const bad = { ok: false, verified: false as const, reason: 'timed-out', observed: { camera: cam(), offTargetKm: 9 } }
  const lines = [
    gotoLine('London', bad), zoomLine('in', { ...bad, reason: 'height-unchanged' }), homeLine(bad), layerLine('add', 'wind', bad), layerLine('remove', 'wind', bad),
    selectCameraLine({ ...bad, card: card() }), selectCameraLine({ ok: true, verified: false, card: card() }),
  ]
  for (const line of lines) {
    assert.ok(!/^The globe is over|^Zoomed|is on and|is off\.|^Showing|back at its home view/.test(line), line)
    assert.match(line, /didn’t|isn’t|height didn’t|asked/, line)
  }
})

test('client: camera cards, policy fields and places are copied field by field', () => {
  const r = parseReply({
    ok: true, outcome: 'confirmed', phase: 'ready', enabled: true, built: true, evil: 1,
    rows: [{ id: 'wind', name: 'Wind', enabled: true, feedState: 'nominal', count: 3, source: 'x', ageSec: 1, junk: 1 }, { id: 5 }],
    observed: { camera: null, cameras: [{ kind: 'camera', id: 'c1', name: 'A', provider: 'P', cameraKind: 'video', terms: 'T', creditLine: 'C', secret: 'x', distKm: 2 }, { kind: 'camera', id: 'c2', name: 'B', cameraKind: 'bogus' }], cameraWithheld: 2 },
    places: { kind: 'many', candidates: [{ name: 'X', country: 'Y', lat: 1, lon: 2, rangeM: 3, extra: 1 }, { name: 'bad' }] },
    place: { name: 'London', country: 'UK', distKm: 1.5, extra: 1 },
  })
  assert.equal(r.rows.length, 1)
  assert.ok(!('junk' in r.rows[0]))
  assert.deepEqual(r.observed?.cameras?.map((c) => [c.id, c.cameraKind]), [['c1', 'video'], ['c2', undefined]])
  assert.ok(!('secret' in (r.observed?.cameras?.[0] ?? {})))
  assert.equal(r.observed?.cameraWithheld, 2)
  assert.deepEqual(r.places?.candidates.length, 1)
  assert.deepEqual(r.place, { name: 'London', country: 'UK', distKm: 1.5 })
  assert.equal(parseReply({ ...r, phase: 'ready', places: 'x', place: 5 }).places, undefined)
})

test('description withholds an unauthorised camera selection', () => {
  const r = reply({ observed: { camera: cam(), offTargetKm: null, selection: card({ name: 'Secret camera', terms: undefined }) } })
  assert.doesNotMatch(describeLine(r), /Secret camera/)
})
