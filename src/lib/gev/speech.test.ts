import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LAYERS, type LayerClass } from './catalog'
import { classLine, gotoLine, layerInfoLine, layerLine, notReadyLine, notRunningLine, statusLine, UNKNOWN_LINE } from './speech'

const CLASSES: LayerClass[] = ['live', 'partial', 'reachable', 'down', 'needs_key', 'simulated', 'paid']
const sample = (cls: LayerClass) => ({ id: 'x', name: 'Sample', spoken: [], cls })

test('every class has its own honest sentence; "live" and "now" only for live data', () => {
  const lines = CLASSES.map((c) => classLine(sample(c)))
  assert.equal(new Set(lines).size, CLASSES.length)
  for (const c of CLASSES) {
    const line = classLine(sample(c))
    assert.ok(!/\bnow\b|right now|currently/i.test(line), line)
    if (c !== 'live') assert.ok(!/\blive\b/i.test(line), line)
    if (c === 'live') assert.match(line, /in my last check/)
  }
  assert.match(classLine(sample('needs_key')), /free key/)
  assert.match(classLine(sample('needs_key')), /never see or store keys/)
  assert.match(classLine(sample('simulated')), /simulated/)
})

test('a layer being on is never presented as working', () => {
  const ships = layerLine('add', 'ais-live-vessels', { ok: true, verified: true })
  assert.match(ships, /needs a free key/)
  assert.match(layerLine('add', 'traffic', { ok: true, verified: true }), /simulated/)
  assert.match(layerLine('add', 'earthquakes', { ok: true, verified: true }), /in part/)
  assert.match(layerLine('add', 'earthquakes', { ok: true, verified: false }), /didn’t confirm/)
  assert.match(layerLine('remove', 'wind', { ok: true, verified: true }), /is off/)
  assert.match(layerLine('add', 'wind', { ok: false, reason: 'not-ready' }), /isn’t open and ready/)
  for (const l of LAYERS) assert.ok(layerInfoLine(l.id).length > 10, l.id)
})

test('moving the globe says what it confirmed', () => {
  assert.equal(gotoLine('Tokyo', { ok: true, verified: true }), 'The globe is over Tokyo.')
  assert.match(gotoLine('', { ok: true, verified: false }), /those coordinates, but it didn’t confirm/)
})

test('not running says why in words and never names a command or a path; status reads the camera', () => {
  assert.match(notRunningLine('not-built'), /isn’t part of this copy/)
  assert.match(notRunningLine('unsupported'), /newer runtime/)
  assert.match(notRunningLine(), /isn’t answering/)
  assert.match(notReadyLine('server-failed'), /isn’t answering/)
  assert.match(notReadyLine('globe-loading'), /isn’t open and ready/)
  assert.match(notReadyLine('not-supported'), /can’t do that on the globe yet/)
  for (const line of [notRunningLine(), notRunningLine('not-built'), statusLine({ phase: 'failed' })]) assert.ok(!/gev-ctl|\/home|4173/.test(line), line)
  assert.match(statusLine({ phase: 'unavailable' }), /isn’t part of this copy/)
  assert.equal(statusLine({ phase: 'loading' }), 'The globe isn’t open yet.')
  const camera = { eyeLat: 40, eyeLon: -1, heightM: 150_000, headingDeg: 0, pitchDeg: -35, lookLat: null, lookLon: null }
  assert.equal(statusLine({ phase: 'ready', camera }), 'The globe is over 40.00 north, 1.00 west, 150 km up.')
  assert.match(UNKNOWN_LINE, /city name, coordinates/)
})
