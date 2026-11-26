import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYS, PLACES, normalisePlace, resolvePlace } from './places'

test('a modest gazetteer, every coordinate and altitude in range, names unique', () => {
  assert.ok(PLACES.length >= 110 && PLACES.length <= 170, String(PLACES.length))
  const names = new Set<string>()
  for (const p of PLACES) {
    assert.ok(p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180, p.name)
    assert.ok(p.alt >= 100 && p.alt <= 40_000_000, p.name)
    assert.ok(!names.has(p.name), `duplicate ${p.name}`)
    names.add(p.name)
  }
})

test('no key (name or alias) points at two different places', () => {
  const seen = new Map<string, string>()
  for (const [key, name] of KEYS) {
    assert.ok(!seen.has(key) || seen.get(key) === name, `${key}: ${seen.get(key)} vs ${name}`)
    seen.set(key, name)
  }
})

test('exact matches only: case, accents and "the" are folded; nothing is guessed', () => {
  assert.equal(resolvePlace('TOKYO')?.name, 'Tokyo')
  assert.equal(resolvePlace('São Paulo')?.name, 'Sao Paulo')
  assert.equal(resolvePlace('the alps')?.name, 'the Alps')
  assert.equal(resolvePlace('nyc')?.name, 'New York')
  assert.equal(resolvePlace('washington dc')?.name, 'Washington DC')
  for (const bad of ['springfield', 'georgia', 'washington', 'tokyo japan', 'tokio', 'lond', '', 'paris texas']) assert.equal(resolvePlace(bad), null, bad)
  assert.equal(normalisePlace('  Zürich!! '), 'zurich')
})
