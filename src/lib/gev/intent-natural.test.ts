// Natural ways of asking for God's Eye (owner, 2026-11-27): a spoken "could you open up God's Eye…" reached the AI,
// which opened Google Maps instead. These must open the globe here, with no model, and ordinary talk about maps,
// God or eyes must not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gevRoute, matchGevIntent as m } from './intent'

const kind = (s: string) => m(s)?.kind ?? null
/** As App.tsx routes a sentence said on Home (the globe enabled, not showing). */
const fromHome = (s: string) => gevRoute(true, s, { area: 'home' })

test('natural requests to open God\'s Eye open it', () => {
  for (const s of [
    "Open God's Eye.",
    "Open up God's Eye.",
    "Launch God's Eye.",
    "Show God's Eye.",
    "Bring up God's Eye.",
    "Can you open God's Eye?",
    "Could you please open up God's Eye?",
    "Jarvis, open God's Eye.",
    "Hi Jarvis, could you open God's Eye for me?",
    "Open God's Eye, please.",
    "Please open up God's Eye for me.",
    "Can you open God's Eye for me?",
    'Open Gods Eye',
    "Open God's I.",
    'Open up Gods I for me.',
    "Could you just bring up God's Eye now?",
  ]) {
    assert.equal(kind(s), 'open', s)
    assert.equal(fromHome(s)?.kind, 'open', `routed from Home: ${s}`)
  }
})

test('a combined request opens the globe and still finds London', () => {
  for (const s of [
    "Could you open up God's Eye and show me London?",
    "Open God's Eye and show me London.",
    "Jarvis, could you please open up God's I and then show me London?",
    "Bring up God's Eye for me and fly to London.",
  ]) {
    const i = m(s)
    assert.equal(i?.kind, 'open', s)
    const then = i?.kind === 'open' ? i.then : undefined
    assert.ok(then?.kind === 'goto' && then.name === 'London' && Math.abs(then.lat - 51.51) < 0.1 && Math.abs(then.lon + 0.13) < 0.1, `${s} -> ${JSON.stringify(then)}`)
  }
  const plain = m('fly to London on the globe')
  assert.ok(plain?.kind === 'goto' && plain.name === 'London', 'the existing location form still returns London')
})

test('the name alone, or an action without the name, does not trigger the globe', () => {
  for (const s of ["God's I", "God's I.", 'Gods I', "God's Eye", 'Gods eye', "God's eye view", 'open', 'open up', 'show me London', 'could you open it for me'])
    assert.equal(fromHome(s), null, s)
})

test('ordinary Google Maps requests stay with the normal web and AI path', () => {
  for (const s of ['open Google Maps', 'show me London on Google Maps', 'open Google Maps and show me London', 'can you open maps for me', 'show me a map of London', 'open Google Earth'])
    assert.equal(fromHome(s), null, s)
})

test('religious phrases and other uses of "God" are not globe commands', () => {
  for (const s of [
    "God's eye is on the sparrow",
    "I believe God's eye is watching over us",
    'open your heart to God',
    'oh my God',
    'thank God I got the car started',
    'God I love this car',
    "is God's eye a real thing",
    "what does God's eye mean in the Bible",
    'show me a picture of a gods eye craft',
    "God's I think it's broken",
  ])
    assert.equal(fromHome(s), null, s)
})

test('eyesight and other uses of "eye" are not globe commands', () => {
  for (const s of [
    'my eye is sore',
    'I need an eye test',
    'open your eyes',
    'can you open my eyes to this',
    'show me eye drops',
    'keep an eye on the oil pressure',
    'open the eye bolt on the engine mount',
    'bring up the eye test results',
  ])
    assert.equal(fromHome(s), null, s)
})
