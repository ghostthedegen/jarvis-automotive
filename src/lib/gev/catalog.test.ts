import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { LAYERS, layerById, layerByPhrase } from './catalog'

const require = createRequire(import.meta.url)
const main = require('../../../desktop/lib/gev-catalog.cjs') as { LAYERS: { id: string; voice: boolean }[]; VOICE_IDS: string[]; GEV_COMMIT: string }

test('the renderer catalog and the main-process table agree on the voice allowlist', () => {
  assert.deepEqual([...LAYERS.map((l) => l.id)].sort(), [...main.VOICE_IDS].sort())
  assert.equal(main.VOICE_IDS.length, 18)
  for (const l of main.LAYERS) assert.equal(l.voice, LAYERS.some((x) => x.id === l.id), l.id)
})

test('layer ids are unique, carry no share-link token any more, and the pin is the audited commit', () => {
  const ids = main.LAYERS.map((l) => l.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(main.LAYERS.every((l) => !('token' in l)))
  assert.equal(main.GEV_COMMIT, 'd011646')
})

test('spoken aliases never collide between layers', () => {
  const seen = new Map<string, string>()
  for (const l of LAYERS) for (const p of l.spoken) {
    assert.ok(!seen.has(p), `${p}: ${seen.get(p)} vs ${l.id}`)
    seen.set(p, l.id)
  }
})

test('lookup tolerates "the" and a trailing "layer"', () => {
  assert.equal(layerByPhrase('the weather radar layer')?.id, 'weather-radar')
  assert.equal(layerByPhrase('satellite')?.id, 'satellites')
  assert.equal(layerByPhrase('satellite clouds')?.id, 'weather-satellite')
  assert.equal(layerByPhrase('news'), undefined)
  assert.equal(layerById('flights')?.note, 'non-commercial data')
})
