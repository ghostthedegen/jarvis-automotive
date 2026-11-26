import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gevRoute, matchGevIntent as m } from './intent'
import { matchDisplayCommand, squash } from '../assistant/displayCommands'
import { matchNavCommand } from '../assistant/navigation'

const kind = (s: string) => m(s)?.kind ?? null

test('open, close, reload and status', () => {
  for (const s of ["open God's Eye", 'open gods eye', 'open god eye', 'show me the globe', 'open the globe', 'go to the globe', "go to god's eye view", 'can you show me the earth view', 'launch the globe'])
    assert.equal(kind(s), 'open', s)
  for (const s of ['close the globe', "close God's Eye", 'leave the globe', 'hide the globe']) assert.equal(kind(s), 'close', s)
  assert.equal(kind('reload the globe'), 'reload')
  for (const s of ["what's on the globe", 'globe status', "is God's Eye running", 'what layers are on the globe']) assert.equal(kind(s), 'status', s)
})

test('fly to a place from the gazetteer', () => {
  for (const s of ['show Tokyo on the globe', 'fly to Tokyo on the globe', 'take the globe to Tokyo', 'globe, zoom to Tokyo', 'go to Tokyo on the globe']) {
    const i = m(s)
    assert.equal(i?.kind, 'goto', s)
    assert.ok(i?.kind === 'goto' && i.name === 'Tokyo' && Math.abs(i.lat - 35.68) < 0.1, s)
  }
})

test('fly to coordinates, digits and number words, clamped', () => {
  assert.deepEqual(m('show 35.68 139.69 on the globe'), { kind: 'goto', name: '', lat: 35.68, lon: 139.69, alt: 1_000_000 })
  assert.deepEqual(m('show 51.5 minus 0.12 on the globe'), { kind: 'goto', name: '', lat: 51.5, lon: -0.12, alt: 1_000_000 })
  const a = m('globe, go to latitude 51.5 longitude minus 0.12')
  assert.ok(a?.kind === 'goto' && a.lat === 51.5 && a.lon === -0.12)
  const w = m('go to fifty one point five minus zero point one two on the globe')
  assert.ok(w?.kind === 'goto' && w.lat === 51.5 && w.lon === -0.12, JSON.stringify(w))
  const h = m('show 35 south 139 east on the globe')
  assert.ok(h?.kind === 'goto' && h.lat === -35 && h.lon === 139)
  const swapped = m('show longitude 10 latitude 20 on the globe')
  assert.ok(swapped?.kind === 'goto' && swapped.lat === 20 && swapped.lon === 10)
  const big = m('show 95 200 on the globe')
  assert.ok(big?.kind === 'goto' && big.lat === 90 && big.lon === 180)
})

test('layers on and off, and honesty questions', () => {
  assert.deepEqual(m('show earthquakes on the globe'), { kind: 'layer', op: 'add', id: 'earthquakes' })
  assert.deepEqual(m('turn on flights on the globe'), { kind: 'layer', op: 'add', id: 'flights' })
  assert.deepEqual(m('hide the weather radar on the globe'), { kind: 'layer', op: 'remove', id: 'weather-radar' })
  assert.deepEqual(m('globe, turn off wind'), { kind: 'layer', op: 'remove', id: 'wind' })
  assert.deepEqual(m('globe, show lightning'), { kind: 'layer', op: 'add', id: 'weather-lightning' })
  assert.deepEqual(m('turn wind off on the globe'), { kind: 'layer', op: 'remove', id: 'wind' })
  assert.deepEqual(m('is the satellite layer working on the globe'), { kind: 'layer_info', id: 'satellites' })
  assert.deepEqual(m('can the globe show traffic'), { kind: 'layer_info', id: 'traffic' })
})

test('a name the offline table lacks is looked up in the globe place list; an unknown layer is an honest unknown', () => {
  for (const s of ['show Springfield on the globe', 'show unicorns on the globe', 'fly to Narnia on the globe']) assert.equal(kind(s), 'search', s)
  assert.deepEqual(m('fly to Llandudno on the globe'), { kind: 'search', query: 'llandudno' })
  assert.equal(kind('hide the weather on the globe'), 'unknown')
})

test('only whole utterances that name the globe', () => {
  const no = [
    'what is a globe valve', 'show me how to bleed the brakes', 'open settings', 'close it', 'go back', 'stop', 'show it', 'open the globe valve',
    'the globe is round', 'tell me about the globe', 'turn off the lights', 'show me the report', 'open google maps', 'open youtube',
    'hide the chart', 'close the screen', 'maximise the chart', 'next', 'what time is it', 'zoom to tokyo', 'show tokyo', 'fly to london',
    'show earthquakes', 'turn off wind', 'globe', "god's eye", 'is the earth round', 'show me the world', 'open the god', 'how does a globe valve work',
    'close the globe valve please sir', 'research the globe', 'what does the ABS light mean', 'read me the codes', 'show me the live data',
    'a b c d e f g h i j k l m n o p show tokyo on the globe', 'return home', 'open automotive', 'switch to settings',
  ]
  for (const s of no) assert.equal(m(s), null, s)
})

test('existing commands are untouched: display and navigation still match as before', () => {
  assert.equal(matchNavCommand(squash('open automotive'))?.area, 'automotive')
  assert.equal(matchNavCommand(squash('open settings'))?.area, 'settings')
  assert.equal(matchNavCommand(squash('return home'))?.area, 'home')
  assert.ok(matchDisplayCommand('show it', { walking: false }))
  assert.ok(matchDisplayCommand('close it', { walking: false }))
  assert.ok(matchDisplayCommand('go back', { walking: false }))
  assert.ok(matchDisplayCommand('maximise the chart', { walking: false }))
  // The globe phrases are not display or navigation commands either.
  for (const s of ['close the globe', 'open the globe', "open God's Eye"]) {
    assert.equal(matchDisplayCommand(s, { walking: false }), null, s)
    assert.equal(matchNavCommand(squash(s)), null, s)
  }
})

test('flag off: with no globe API the matcher never runs', () => {
  assert.equal(gevRoute(undefined, "open God's Eye"), null)
  assert.equal(gevRoute(null, 'show Tokyo on the globe'), null)
  assert.deepEqual(gevRoute({}, 'open the globe'), { kind: 'open' })
})
