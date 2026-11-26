/**
 * The God's Eye layers JARVIS may switch by voice, and what its own test
 * evidence said about each. A dated snapshot, never a live reading: every
 * sentence built from it says "in my last check".
 *
 * Ids are God's Eye's own layer ids (MIT-licensed project, pinned to commit
 * GEV_COMMIT); the allowlist is mirrored in desktop/lib/gev-catalog.cjs, and
 * catalog.test.ts keeps the two lists in step. Regenerate both on an update.
 */

export const GEV_COMMIT = 'd011646'
export const SNAPSHOT = '2026-11-25'

export type LayerClass = 'live' | 'partial' | 'reachable' | 'down' | 'needs_key' | 'simulated' | 'paid'

export type GevLayer = {
  id: string
  /** How it is said aloud. */
  name: string
  /** Normalised phrases that mean this layer (lower case, no punctuation). */
  spoken: string[]
  cls: LayerClass
  /** Licence note: flights data is non-commercial, so a public build may omit it. */
  note?: string
}

export const LAYERS: readonly GevLayer[] = [
  { id: 'flights', name: 'Flights', spoken: ['flights', 'flight', 'aircraft', 'planes', 'aeroplanes', 'airplanes', 'live flights'], cls: 'live', note: 'non-commercial data' },
  { id: 'military', name: 'Military flights', spoken: ['military flights', 'military aircraft', 'military planes', 'military'], cls: 'live' },
  { id: 'satellites', name: 'Satellites', spoken: ['satellites', 'satellite', 'orbits', 'satellite orbits'], cls: 'down' },
  { id: 'rocket-launches', name: 'Space missions', spoken: ['rocket launches', 'launches', 'space missions', 'rockets', 'rocket launch'], cls: 'partial' },
  { id: 'earthquakes', name: 'Earthquakes', spoken: ['earthquakes', 'earthquake', 'quakes', 'seismic activity'], cls: 'partial' },
  { id: 'weather-cyclones', name: 'Cyclones', spoken: ['cyclones', 'cyclone', 'hurricanes', 'hurricane', 'storms', 'typhoons'], cls: 'partial' },
  { id: 'wind', name: 'Wind', spoken: ['wind', 'winds'], cls: 'reachable' },
  { id: 'weather-radar', name: 'Rain radar', spoken: ['weather radar', 'rain radar', 'radar', 'rain', 'precipitation'], cls: 'live' },
  { id: 'weather-satellite', name: 'Satellite clouds', spoken: ['weather satellite', 'satellite clouds', 'cloud cover', 'clouds', 'satellite imagery of clouds'], cls: 'partial' },
  { id: 'weather-lightning', name: 'Lightning', spoken: ['lightning', 'lightning strikes', 'thunderstorms'], cls: 'live' },
  { id: 'air-quality', name: 'Air quality', spoken: ['air quality', 'pollution', 'air pollution'], cls: 'partial' },
  { id: 'fire-perimeters', name: 'Fire perimeters', spoken: ['fire perimeters', 'fire perimeter', 'wildfire perimeters', 'wildfires'], cls: 'partial' },
  { id: 'drone-airspace', name: 'Restricted airspace', spoken: ['drone airspace', 'restricted airspace', 'airspace', 'no fly zones', 'drone zones'], cls: 'partial' },
  { id: 'ais-live-vessels', name: 'Ships', spoken: ['ships', 'ship', 'vessels', 'boats', 'shipping', 'ship traffic'], cls: 'needs_key' },
  { id: 'traffic', name: 'Traffic', spoken: ['traffic', 'street traffic', 'road traffic'], cls: 'simulated' },
  { id: 'cctv', name: 'Cameras', spoken: ['cameras', 'cctv', 'camera', 'cctv cameras', 'traffic cameras'], cls: 'partial' },
  { id: 'radio', name: 'Radio', spoken: ['radio', 'radio stations'], cls: 'partial' },
  { id: 'local-firms', name: 'Active fires', spoken: ['active fires', 'fires', 'fire hotspots', 'hotspots', 'firms'], cls: 'needs_key' },
]

const BY_PHRASE = new Map<string, GevLayer>()
for (const l of LAYERS) for (const p of l.spoken) BY_PHRASE.set(p, l)

export function layerById(id: string): GevLayer | undefined {
  return LAYERS.find((l) => l.id === id)
}

/** A layer from a normalised phrase, with a leading "the" or trailing "layer" tolerated. */
export function layerByPhrase(phrase: string): GevLayer | undefined {
  const p = phrase.replace(/^(?:the|all|any) /, '').replace(/ (?:layer|layers|data)$/, '').trim()
  return BY_PHRASE.get(p)
}
