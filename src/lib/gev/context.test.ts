import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gevRoute, matchGevIntent, type GevCtx, type GevIntent } from './intent'
import { matchDisplayCommand, squash } from '../assistant/displayCommands'
import { matchNavCommand } from '../assistant/navigation'

const GLOBE: GevCtx = { area: 'globe' }
const route = (said: string, ctx: GevCtx = GLOBE) => gevRoute(true, said, ctx)
const kind = (said: string, ctx: GevCtx = GLOBE) => route(said, ctx)?.kind ?? null

test('compound: open the globe and show London, in one sentence, from any area', () => {
  for (const area of ['home', 'library', 'globe']) {
    const i = route("open God's Eye and show London", { area })
    assert.equal(i?.kind, 'open', area)
    const then = i?.kind === 'open' ? i.then : undefined
    assert.ok(then?.kind === 'goto' && then.name === 'London' && Math.abs(then.lat - 51.5) < 0.1, area)
  }
  const z = route('open the globe and zoom in', { area: 'home' })
  assert.deepEqual(z, { kind: 'open', then: { kind: 'zoom', dir: 'in', amount: 'medium' } })
  assert.deepEqual(route('open the globe and show earthquakes', { area: 'home' }), { kind: 'open', then: { kind: 'layer', op: 'add', id: 'earthquakes' } })
  assert.deepEqual(route('open God’s Eye and bake a cake', { area: 'home' }), { kind: 'open', then: { kind: 'unknown' } })
  assert.equal(kind('open God’s Eye and show me a camera in London', { area: 'home' }), 'open')
})

test('zoom reaches the globe while its tab is open, ahead of maximise and restore', () => {
  assert.deepEqual(route('zoom in'), { kind: 'zoom', dir: 'in', amount: 'medium' })
  assert.deepEqual(route('zoom out'), { kind: 'zoom', dir: 'out', amount: 'medium' })
  assert.deepEqual(route('zoom in a little'), { kind: 'zoom', dir: 'in', amount: 'little' })
  assert.deepEqual(route('can you zoom out a lot'), { kind: 'zoom', dir: 'out', amount: 'lot' })
  assert.deepEqual(route('zoom in on the globe', { area: 'home' }), { kind: 'zoom', dir: 'in', amount: 'medium' })
  // elsewhere the same words keep their old meaning
  assert.equal(route('zoom in', { area: 'home' }), null)
  assert.ok(matchDisplayCommand('zoom in', { walking: false }))
  assert.ok(matchDisplayCommand('zoom out', { walking: false }))
  // and a zoom on something else is not the globe's
  assert.equal(route('zoom in on that chart'), null)
})

test('go home is the globe home view only on the globe tab; the home screen phrases stay navigation', () => {
  for (const s of ['go home', 'home view', 'reset the view', 'zoom all the way out', 'show me the whole world']) assert.equal(kind(s), 'home', s)
  assert.equal(route('go home', { area: 'home' }), null)
  assert.equal(matchNavCommand(squash('go home'))?.area, 'home')
  for (const s of ['home screen', 'go to the home screen', 'return home', 'go back home', 'go back to the home page', 'open home']) {
    assert.equal(kind(s), null, s)
    assert.equal(matchNavCommand(squash(s))?.area, 'home', s)
  }
})

test('describe, places, layers and cameras without saying "on the globe"', () => {
  for (const s of ['what am I looking at', "what's this", 'where am I', 'what can I see', 'describe the view']) assert.equal(kind(s), 'describe', s)
  assert.deepEqual(route('take me to Tokyo'), { kind: 'goto', name: 'Tokyo', lat: 35.6762, lon: 139.6503, alt: 150000 })
  assert.equal(kind('show me London'), 'goto')
  assert.deepEqual(route('fly to Llandudno'), { kind: 'search', query: 'llandudno' })
  assert.deepEqual(route('turn on earthquakes'), { kind: 'layer', op: 'add', id: 'earthquakes' })
  assert.deepEqual(route('turn off wind'), { kind: 'layer', op: 'remove', id: 'wind' })
  assert.deepEqual(route('turn wind on'), { kind: 'layer', op: 'add', id: 'wind' })
  assert.deepEqual(route('hide the weather radar'), { kind: 'layer', op: 'remove', id: 'weather-radar' })
  assert.deepEqual(route('show flights'), { kind: 'layer', op: 'add', id: 'flights' })
})

test('cameras: a place the table knows, a name to look up, or here', () => {
  const london = route('show me a camera in London')
  assert.ok(london?.kind === 'cameras' && typeof london.near === 'object' && 'name' in london.near && london.near.name === 'London')
  assert.deepEqual(route('show me a camera near Llandudno'), { kind: 'cameras', near: { query: 'llandudno' } })
  assert.deepEqual(route('show me cameras here'), { kind: 'cameras', near: 'here' })
  assert.deepEqual(route('show cameras'), { kind: 'cameras', near: 'here' })
  assert.deepEqual(route('find me a traffic camera around this area'), { kind: 'cameras', near: 'here' })
  assert.equal(route('show me a camera in London', { area: 'home' }), null, 'only on the globe tab')
})

test('choices and camera picks exist only while something is on offer', () => {
  assert.equal(route('the first one'), null)
  assert.equal(route('camera 2'), null)
  const choices: GevCtx = { area: 'globe', choices: ['Canada', 'United Kingdom', 'United States'] }
  assert.deepEqual(route('the second one', choices), { kind: 'pick_place', index: 1 })
  assert.deepEqual(route('canada', choices), { kind: 'pick_place', index: 0 })
  assert.deepEqual(route('the united states', choices), { kind: 'pick_place', index: 2 })
  assert.equal(route('the fourth one', choices), null)
  assert.equal(route('france', choices), null)
  const cams: GevCtx = { area: 'globe', cameras: 3 }
  assert.deepEqual(route('camera 2', cams), { kind: 'pick_camera', index: 1 })
  assert.deepEqual(route('open the first camera', cams), { kind: 'pick_camera', index: 0 })
  assert.deepEqual(route('select camera three', cams), { kind: 'pick_camera', index: 2 })
  assert.deepEqual(route('next camera', cams), { kind: 'pick_camera', rel: 1 })
  assert.deepEqual(route('previous camera', cams), { kind: 'pick_camera', rel: -1 })
  assert.equal(route('camera 4', cams), null)
})

// ~70 ordinary JARVIS commands and questions: on the globe tab none of them may be taken by the globe.
const ORDINARY = [
  'open settings', 'open the library', 'open automotive', 'open garage records', 'open customers', 'go to settings', 'go to the library', 'take me to settings',
  'go back', 'back', 'return home', 'go back to the home screen', 'home screen', 'show it', 'show me it again', 'close it', 'hide it', 'maximise the chart', 'restore it',
  'minimise the report', 'zoom in on that chart', 'zoom out of the report', 'walk me through it', 'take me through the report', 'hide the sources', 'show the sources',
  'show all', 'show me everything', 'open the last report', 'show me the last diagnosis', 'go to sleep', 'stand down', "that's all", 'stop', 'cancel', 'confirm', 'yes', 'no',
  'what time is it', "what's the weather like", 'tell me a joke', 'how do I bleed the brakes', 'what does P0301 mean', 'what is a globe valve', 'read me the codes',
  'show me the live data', 'show me the report', 'show me how to change the oil', 'what is the torque for the wheel nuts', 'turn off the lights', 'turn on the heating',
  'show me the receipts', 'scan this number plate', 'research the brake fluid', 'go to bed', 'go to the shop', 'take me to the garage', 'show settings', 'hide the chart',
  'close the report', 'clear the screen', 'switch to settings', 'enable voice id', 'disable the microphone', 'next', 'previous', 'the first one', 'show me a camera',
  'what is this code', 'where is the fuse box', 'who are you', 'hello', 'thanks', 'be quiet', 'say that again',
]

test('collision sweep: on the globe tab, ordinary commands are not taken by the globe', () => {
  const taken = ORDINARY.filter((s) => route(s) !== null && !['show me a camera', 'what is this code'].includes(s))
  assert.deepEqual(taken, [])
  // The two borderline sentences are the globe's own (cameras here, describe) and are the only exceptions.
  assert.equal(kind('show me a camera'), 'cameras')
  assert.equal(kind('what is this code'), null, 'a longer question about something else')
})

test('collision sweep: off the globe tab the context grammar claims nothing; display and navigation answers are unchanged', () => {
  for (const area of ['home', 'automotive', 'library', 'settings']) {
    const claimed = ORDINARY.filter((s) => route(s, { area }) !== null)
    assert.deepEqual(claimed, [], area)
  }
  const display = ORDINARY.filter((s) => matchDisplayCommand(s, { walking: false }) !== null)
  assert.ok(display.length >= 12, 'the sweep includes real display commands')
  for (const s of display) assert.equal(route(s, { area: 'home' }), null, s)
  const nav = ORDINARY.filter((s) => matchNavCommand(squash(s)) !== null)
  assert.ok(nav.length >= 8, 'the sweep includes real navigation commands')
  for (const s of nav) assert.equal(route(s, { area: 'library' }), null, s)
})

test('flag off: nothing is routed', () => {
  assert.equal(gevRoute(false, 'zoom in', GLOBE), null)
  assert.equal(gevRoute(undefined, "open God's Eye and show London", GLOBE), null)
  assert.equal(matchGevIntent('zoom in'), null)
})

test('long utterances are never the globe\'s', () => {
  const long = 'zoom in and then tell me everything you know about the history of this place please'
  assert.equal(route(long), null)
  const i: GevIntent | null = route('can you please zoom in a bit more')
  assert.equal(i?.kind, 'zoom')
})
