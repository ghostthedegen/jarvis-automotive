import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createPlaces, fold, km } = require('./lib/gev-places.cjs')
const { authorise, kindOf } = require('./lib/gev-cameras.cjs')

// name, lat, lon, population, country, id
const ROWS = [
  ['London', 51.507, -0.128, 8_799_728, 'GB', 'Q84'],
  ['London', 42.983, -81.25, 422_324, 'CA', 'Q92561'],
  ['Paris', 48.857, 2.352, 2_103_778, 'FR', 'Q90'],
  ['Paris', 33.66, -95.555, 24_171, 'US', 'Q830149'],
  ['Cambridge', 52.2, 0.117, 123_867, 'GB', 'Q350'],
  ['Cambridge', 42.373, -71.11, 118_403, 'US', 'Q49111'],
  ['Cambridge', 43.36, -80.31, 138_479, 'CA', 'Q1'],
  ['Springfield', 37.195, -93.286, 169_176, 'US', 'Q1'],
  ['Springfield', 42.112, -72.547, 155_929, 'US', 'Q2'],
  ['Springfield', 39.8, -89.64, 114_394, 'US', 'Q3'],
  ['Tokyo', 35.689, 139.692, 14_264_798, 'JP', 'Q1490'],
  ['Tokyo', 35.684, 139.774, 9_640_742, 'JP', 'Q7'],
  ['São Paulo', -23.55, -46.634, 11_451_999, 'BR', 'Q174'],
  ['Slough', 51.51, -0.595, 164_000, 'GB', 'Q1'],
]
const fsImpl = { readFileSync: () => JSON.stringify({ meta: {}, rows: ROWS }) }
const places = () => createPlaces({ dir: '/nowhere', fsImpl })

test('one clear answer: an unambiguous name, or a place at least three times the next', () => {
  const p = places()
  const london = p.search('London')
  assert.deepEqual([london.kind, london.candidates[0].country, london.candidates[0].lat], ['one', 'United Kingdom', 51.507])
  assert.equal(p.search('paris').candidates[0].country, 'France')
  assert.equal(p.search('Tokyo').kind, 'one', 'a city and its special wards are one place')
  assert.equal(p.search('Sao Paulo').candidates[0].name, 'São Paulo', 'accents and case fold')
})

test('ambiguity is a short list, never a guess; same-country repeats stay a list too', () => {
  const p = places()
  const cam = p.search('Cambridge')
  assert.equal(cam.kind, 'many')
  assert.deepEqual(cam.candidates.map((c) => c.country).sort(), ['Canada', 'United Kingdom', 'United States'])
  const spring = p.search('Springfield')
  assert.equal(spring.kind, 'many')
  assert.equal(new Set(spring.candidates.map((c) => c.country)).size, 1)
})

test('a country qualifier narrows; a region the file does not hold is no match, never a guess', () => {
  const p = places()
  assert.equal(p.search('Cambridge, United States').candidates[0].lat, 42.373)
  assert.equal(p.search('Cambridge in Canada').kind, 'one')
  assert.equal(p.search('Paris, USA').candidates[0].country, 'United States')
  assert.deepEqual([p.search('Paris, Texas').kind, p.search('Paris, Texas').reason], ['none', 'unknown-region'])
  assert.equal(p.search('London, France').kind, 'none')
  assert.equal(p.search('Atlantis').kind, 'none')
})

test('bad queries are refused without touching the data', () => {
  const p = places()
  for (const q of ['', 'x'.repeat(81), 'London; DROP', '../etc/passwd', 'a<b', null, 42]) assert.equal(p.search(q).kind, 'none', String(q))
  assert.equal(createPlaces({ dir: '/x', fsImpl: { readFileSync: () => { throw new Error('missing') } } }).search('London').reason, 'no-places')
  assert.equal(createPlaces({ dir: '/x', fsImpl: { readFileSync: () => 'not json' } }).search('London').kind, 'none')
})

test('describe names the nearest city within 60 km, preferring the largest within 12 km', () => {
  const p = places()
  assert.deepEqual(p.describe(51.5081, -0.1278), { name: 'London', country: 'United Kingdom', distKm: 0.1 })
  assert.equal(p.describe(51.51, -0.57).name, 'Slough', 'Slough is nearer than London from here')
  assert.equal(p.describe(0, 0), null)
  assert.equal(p.describe(NaN, 1), null)
})

test('helpers: folding and distance', () => {
  assert.equal(fold('  The São-Paulo! '), 'sao paulo')
  assert.ok(Math.abs(km(51.5, -0.12, 48.85, 2.35) - 340) < 10)
})

test('camera policy: only providers with stated terms are offered, each with its credit; the rest are counted, never listed', () => {
  const cams = [
    { id: 'a', provider: 'Transport for London', isVideo: true, feedType: 'mp4' },
    { id: 'b', provider: 'Transport for London', isVideo: false, feedType: 'image' },
    { id: 'c', provider: 'Caltrans', isVideo: false },
    { id: 'd', provider: 'Austin Transportation & Public Works' },
    { id: 'e', provider: 'Vegagerðin (IRCA)', feedType: 'mjpeg' },
    { id: 'f', provider: '' },
    { id: 'g' },
  ]
  const { offered, withheld } = authorise(cams)
  assert.deepEqual(offered.map((c) => [c.id, c.cameraKind]), [['a', 'video'], ['b', 'still'], ['e', 'motion']])
  assert.equal(withheld, 4)
  assert.equal(offered[0].creditLine, 'Powered by TfL Open Data')
  assert.ok(offered.every((c) => c.terms))
  assert.equal(kindOf({ isVideo: true }), 'video')
  assert.deepEqual(authorise(null), { offered: [], withheld: 0 })
})
