'use strict'
/**
 * The God's Eye layer ids: interface facts, copied as data from the MIT-licensed
 * God's Eye View project (pinned to GEV_COMMIT, desktop/gev/PIN.json).
 *
 * `voice: true` marks the layers JARVIS may switch. If God's Eye is updated,
 * regenerate this table and src/lib/gev/catalog.ts.
 */

const GEV_COMMIT = 'd011646'
const SNAPSHOT = '2026-11-25'

const VOICE = new Set([
  'flights', 'military', 'satellites', 'rocket-launches', 'earthquakes', 'weather-cyclones', 'wind',
  'weather-radar', 'weather-satellite', 'weather-lightning', 'air-quality', 'fire-perimeters',
  'drone-airspace', 'ais-live-vessels', 'traffic', 'cctv', 'radio', 'local-firms',
])

const ROWS = [
  'air-quality', 'ais-live-vessels', 'alpr-cameras', 'bhote-koshi-2026',
  'bhote-koshi-locator', 'bikeshare', 'cctv', 'directions',
  'drone-airspace', 'earthquakes', 'fire-perimeters', 'flights',
  'gnss-integrity', 'local-dams', 'local-datacenters', 'local-firms',
  'military', 'military-awareness', 'military-installations', 'news',
  'radio', 'rail', 'recent-imagery', 'rocket-launches',
  's2-ghostmaps', 'satellites', 'sea-marks', 'shipwrecks',
  'ski-pistes', 'street-level', 'telegeography-submarine-cables', 'traffic',
  'transit', 'weather-cyclones', 'weather-lightning', 'weather-radar',
  'weather-satellite', 'wildlife-sightings', 'wind',
]

/** In God's Eye's own URL order. */
const LAYERS = Object.freeze(ROWS.map((id, order) => Object.freeze({ id, order, voice: VOICE.has(id) })))
const BY_ID = new Map(LAYERS.map((l) => [l.id, l]))

module.exports = { GEV_COMMIT, SNAPSHOT, LAYERS, BY_ID, VOICE_IDS: Object.freeze([...VOICE]) }
