import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { safeStatus } from './scripts/gev-safe-log.mjs'
const { safeObservation, PROBES } = createRequire(import.meta.url)('./lib/gev-selftest.cjs')
test('diagnostic event and scenario logs exclude page text, coordinates and paths', () => {
  const input = { phase: 'ready', ok: true, lat: 51, lon: 2, text: 'private', file: '/private', result: { ok: true, spoken: 'private', camera: { lat: 51 } } }
  assert.deepEqual(safeObservation(input), { phase: 'ready', ok: true, result: { ok: true } })
  assert.deepEqual(safeStatus(input), { phase: 'ready', ok: true })
  assert.doesNotMatch(PROBES.shapes, /private/)
})
