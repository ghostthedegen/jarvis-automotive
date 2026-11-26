import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OFF, parseReply, type GevReply } from './client'
import { runGev, showsGlobe, type GevApi } from './runner'

const reply = (o: Partial<GevReply>): GevReply => ({ ...OFF, ok: true, outcome: 'confirmed', phase: 'ready', enabled: true, built: true, ...o })
const api = (o: Partial<GevApi> = {}): GevApi & { calls: string[] } => {
  const calls: string[] = []
  const rec = (n: string, r: GevReply) => async () => (calls.push(n), r)
  return {
    calls,
    open: rec('open', reply({})),
    close: rec('close', reply({ phase: 'off' })),
    reload: rec('reload', reply({})),
    status: rec('status', reply({})),
    goto: async () => (calls.push('goto'), reply({ outcome: 'confirmed', verified: true })),
    layer: async () => (calls.push('layer'), reply({ outcome: 'confirmed', verified: true })),
    search: rec('search', reply({ places: { kind: 'none', candidates: [] } })),
    choose: rec('choose', reply({})),
    zoom: rec('zoom', reply({})),
    home: rec('home', reply({})),
    describe: rec('describe', reply({})),
    cameras: rec('cameras', reply({})),
    selectCamera: rec('selectCamera', reply({})),
    ...o,
  }
}
const nap = async () => {}

test('not available: open says so honestly and goes nowhere', async () => {
  const a = api({ open: async () => reply({ ok: false, phase: 'unavailable', reason: 'not-built' }) })
  const r = await runGev({ kind: 'open' }, a, nap)
  assert.equal(r.area, null)
  assert.match(r.line, /isn’t part of this copy of JARVIS/)
})

test('goto waits for the page, then moves and says it is confirmed', async () => {
  let n = 0
  const a = api({ open: async () => reply({ phase: 'loading' }), status: async () => reply({ phase: ++n < 3 ? 'loading' : 'ready' }) })
  const r = await runGev({ kind: 'goto', name: 'Tokyo', lat: 35.7, lon: 139.7, alt: 150000 }, a, nap)
  assert.equal(r.line, 'The globe is over Tokyo.')
  assert.ok(a.calls.includes('goto'))
})

test('a layer that did not confirm is not reported as done; one that failed to load is not attempted', async () => {
  const a = api({ layer: async () => reply({ outcome: 'unconfirmed', verified: false }) })
  assert.match((await runGev({ kind: 'layer', op: 'add', id: 'wind' }, a, nap)).line, /didn’t confirm/)
  const down = api({ open: async () => reply({ phase: 'loading' }), status: async () => reply({ ok: true, phase: 'failed' }) })
  const r = await runGev({ kind: 'layer', op: 'add', id: 'wind' }, down, nap)
  assert.ok(!down.calls.includes('layer'))
  assert.match(r.line, /data service isn’t answering/)
})

test('local answers never call main; close goes home; status reads the live state', async () => {
  const a = api()
  assert.match((await runGev({ kind: 'layer_info', id: 'traffic' }, a, nap)).line, /simulated/)
  assert.match((await runGev({ kind: 'unknown' }, a, nap)).line, /city name, coordinates/)
  assert.deepEqual(a.calls, [])
  assert.equal((await runGev({ kind: 'close' }, a, nap)).area, 'home')
  const camera = { eyeLat: 51, eyeLon: 0, heightM: 3_100_000, headingDeg: 0, pitchDeg: -90, lookLat: 51.5, lookLon: -0.13 }
  const s = api({ status: async () => reply({ camera, observed: { camera, offTargetKm: null } }) })
  assert.equal((await runGev({ kind: 'status' }, s, nap)).line, 'The globe is over 51.50 north, 0.13 west, 3,100 km up.')
})

test('which intents bring the globe forward', () => {
  assert.ok(showsGlobe({ kind: 'open' }) && showsGlobe({ kind: 'goto', name: '', lat: 0, lon: 0, alt: 1e6 }))
  assert.ok(!showsGlobe({ kind: 'close' }) && !showsGlobe({ kind: 'status' }) && !showsGlobe({ kind: 'unknown' }))
})

test('parseReply copies only the expected fields and reads anything odd as off', () => {
  assert.equal(parseReply(null), OFF)
  assert.equal(parseReply({ phase: 'bogus' }), OFF)
  const r = parseReply({ ok: true, outcome: 'confirmed', phase: 'ready', enabled: true, built: true, url: 'http://evil', port: 5, reason: 'x'.repeat(100), observed: { camera: { heightM: 5, eyeLat: 'x', extra: 1 }, offTargetKm: 0.4 } })
  assert.deepEqual(Object.keys(r).sort(), ['built', 'camera', 'enabled', 'observed', 'ok', 'outcome', 'phase', 'reason', 'rows', 'selection', 'verified'])
  assert.equal(r.reason?.length, 40)
  assert.equal(r.verified, true)
  assert.equal(r.observed?.camera?.eyeLat, null)
  assert.equal(r.observed?.camera?.heightM, 5)
  assert.equal('extra' in (r.observed?.camera ?? {}), false)
  assert.equal(parseReply({ ok: true, outcome: 'bogus', phase: 'ready' }).outcome, 'failed')
})

test('superseded globe turn cannot start a later operation', async () => {
  const { guardGevApi } = await import('./runner')
  let live = true
  const calls: string[] = []
  const guarded = guardGevApi(api({ open: async () => { calls.push('open'); live = false; return reply({ phase: 'ready' }) }, goto: async () => { calls.push('goto'); return reply({}) } }), () => live)
  await runGev({ kind: 'open', then: { kind: 'goto', name: 'London', lat: 51, lon: 0, alt: 1000 } }, guarded)
  assert.deepEqual(calls, ['open'])
})
