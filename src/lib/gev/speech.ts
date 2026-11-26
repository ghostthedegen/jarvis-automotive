import { layerById, type GevLayer, type LayerClass } from './catalog'
import type { GevCamera, GevCard, GevLayerRow, GevObserved, GevPlaces, GevReply } from './client'

/**
 * What JARVIS says about the globe. Layer health comes from a dated snapshot,
 * so each sentence says "in my last check"; a layer being switched on is never
 * presented as it working.
 */

const CLASS_LINE: Record<LayerClass, (n: string) => string> = {
  live: (n) => `The ${n} layer was live in my last check.`,
  partial: (n) => `The ${n} layer works in part; some of its feeds were empty or failing in my last check.`,
  reachable: (n) => `The ${n} layer's source answered in my last check, but I couldn't confirm data was drawing.`,
  down: (n) => `The ${n} layer was failing in my last check.`,
  needs_key: (n) => `The ${n} layer needs a free key entered in God's Eye's setup panel. I can switch it on, but nothing will show until then. I never see or store keys.`,
  simulated: (n) => `The ${n} layer is simulated, not real data.`,
  paid: (n) => `The ${n} layer needs a paid key.`,
}

export function classLine(layer: GevLayer): string {
  return CLASS_LINE[layer.cls](layer.name.toLowerCase())
}

export function layerInfoLine(id: string): string {
  const l = layerById(id)
  return l ? classLine(l) : 'I don’t know that layer.'
}

/** What a spoken line needs from a reply: whether the globe confirmed it, why not, and what it observed. */
export type LayerOutcome = { ok: boolean; verified?: boolean; reason?: string; observed?: GevObserved; camera?: GevCamera | null }

const heightWords = (m: number | null | undefined): string => {
  if (m === null || m === undefined || !Number.isFinite(m)) return ''
  if (m >= 10_000) return `${Math.round(m / 1000).toLocaleString('en-GB')} km up`
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km up`
  return `${Math.round(m)} metres up`
}

const coords = (lat: number | null, lon: number | null) =>
  lat === null || lon === null ? 'somewhere I can’t place' : `${Math.abs(lat).toFixed(2)} ${lat >= 0 ? 'north' : 'south'}, ${Math.abs(lon).toFixed(2)} ${lon >= 0 ? 'east' : 'west'}`

/** "over 51.50 north, 0.13 west, 3,100 km up" from a camera read back from the globe. */
const overCamera = (c: GevCamera | null | undefined): string => {
  if (!c) return ''
  const h = heightWords(c.heightM)
  return `${coords(c.lookLat ?? c.eyeLat, c.lookLon ?? c.eyeLon)}${h ? `, ${h}` : ''}`
}

const cameraOf = (r: LayerOutcome): GevCamera | null => r.observed?.camera ?? r.camera ?? null

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const LAYER_STATE_WORDS: Record<string, string> = { degraded: 'degraded', stale: 'stale', partial: 'partial', fallback: 'on a fallback source', unavailable: 'unavailable', loading: 'still loading' }

/** After switching a layer: what the globe reports back (its switch, feed state and item count), never what was asked. */
export function layerLine(op: 'add' | 'remove', id: string, r: LayerOutcome): string {
  const l = layerById(id)
  if (!l) return 'I can’t switch that layer.'
  if (!r.ok) return r.verified === false && r.reason !== 'not-ready' && r.reason !== 'globe-loading' && r.observed ? `I asked for ${l.name.toLowerCase()}, but the globe didn’t confirm it.` : notReadyLine(r.reason)
  const name = l.name
  if (r.verified !== true) return `I asked for ${name.toLowerCase()}, but the globe didn’t confirm it.`
  if (op === 'remove') return `${name} is off.`
  const row = r.observed?.layer ?? null
  if (!row) return `${name} is on. ${classLine(l)}`
  return `${name} ${row.enabled ? onClause(row) : 'is off'}${caveat(l)}`
}

function onClause(row: GevLayerRow): string {
  const src = row.source ? ` from ${row.source}` : ''
  if (row.feedState === 'loading') return 'is switched on and its feed is still loading.'
  if (row.feedState === 'unavailable') return 'is switched on, but its feed is unavailable.'
  if (row.count > 0) {
    const state = LAYER_STATE_WORDS[row.feedState]
    return `is on and showing ${plural(row.count, 'item')}${src}${state ? `, and the feed is ${state}` : ''}.`
  }
  return `is switched on, but the feed returned nothing yet${row.feedState !== 'nominal' && LAYER_STATE_WORDS[row.feedState] ? ` (${LAYER_STATE_WORDS[row.feedState]})` : ''}.`
}

/** Layers that can only ever be simulated or key-gated say so, whatever the feed state. */
function caveat(l: GevLayer): string {
  return l.cls === 'needs_key' || l.cls === 'simulated' || l.cls === 'paid' ? ` ${classLine(l)}` : ''
}

/** After flying: the place is named only when the globe's own look-at read back at it; otherwise what it did show. */
export function gotoLine(name: string, r: LayerOutcome): string {
  if (!r.ok && r.verified !== false) return notReadyLine(r.reason)
  const where = name || 'those coordinates'
  const c = cameraOf(r)
  if (r.verified === true) {
    const h = heightWords(c?.heightM)
    return `The globe is over ${where}${h ? `, ${h}` : ''}.`
  }
  const seen = c ? ` It is over ${overCamera(c)}.` : ''
  return `I asked the globe to move to ${where}, but it didn’t confirm.${seen}`
}

export function zoomLine(dir: 'in' | 'out', r: LayerOutcome): string {
  if (!r.ok && r.reason === 'at-limit') return 'The globe is already as close as it goes.'
  if (!r.ok && r.verified !== false) return notReadyLine(r.reason)
  if (r.reason === 'at-limit') return 'The globe is already as close as it goes.'
  const h = heightWords(cameraOf(r)?.heightM)
  if (r.verified === true) return `Zoomed ${dir}. The globe is now ${h || 'at a new height'}.`
  return `I asked the globe to zoom ${dir}, but its height didn’t change.`
}

export function homeLine(r: LayerOutcome): string {
  if (!r.ok && r.verified !== false) return notReadyLine(r.reason)
  const h = heightWords(cameraOf(r)?.heightM)
  return r.verified === true ? `The globe is back at its home view${h ? `, ${h}` : ''}.` : 'I asked the globe to go home, but it didn’t confirm.'
}

export const UNKNOWN_LINE =
  'I don’t know that as a place or a layer. Try a city name, coordinates, or a layer like earthquakes.'

export const NOT_FOUND_LINE = (query: string) => `I couldn’t find a place called ${query} in my offline list.`

/** The question asked when a place name matches several places. */
export function chooseLine(query: string, places: GevPlaces): string {
  const countries = [...new Set(places.candidates.map((c) => c.country))]
  if (countries.length === 1) return `There are several places called ${query} in ${countries[0]}, and I only hold countries, not regions. Name a larger city nearby instead.`
  const list = countries.length > 2 ? `${countries.slice(0, -1).join(', ')} or ${countries[countries.length - 1]}` : countries.join(' or ')
  return `${query} could be in ${list}. Which one?`
}

export const REGION_LINE = (query: string) => `I can only narrow places down by country, so I can’t pick ${query}. Try the country, like “Paris, France”.`

const FEED_WORDS: Record<string, string> = { video: 'live video', motion: 'a live motion stream', still: 'a still image refreshed every few minutes' }

export const feedWords = (card: GevCard): string => FEED_WORDS[card.cameraKind ?? (card.isVideo ? 'video' : 'still')]

/** The cameras found near a place: count, what kind of feed each is, and whose they are. Honest when there are none. */
export function camerasLine(placeName: string, r: LayerOutcome): string {
  const where = placeName || 'there'
  if (!r.ok) return r.reason === 'layer-off' || r.reason === 'no-camera-layer' ? 'The globe’s camera layer isn’t available.' : notReadyLine(r.reason)
  const cams = r.observed?.cameras ?? []
  const withheld = r.observed?.cameraWithheld ?? 0
  const loading = r.reason === 'cameras-loading' ? ' The camera layer is still loading, so try again in a moment.' : ''
  if (cams.length === 0) return `I have no authorised public camera feeds near ${where}.${loading}${withheld > 0 ? ` I left out ${plural(withheld, 'camera')} from sources that don’t state their terms.` : ''}`
  const n = (k: string) => cams.filter((c) => (c.cameraKind ?? 'still') === k).length
  const parts = [`${n('still')} ${n('still') === 1 ? 'is a still image' : 'are still images'} refreshed every few minutes`, `${n('video')} ${n('video') === 1 ? 'is live video' : 'are live video'}`, `${n('motion')} ${n('motion') === 1 ? 'is a live motion stream' : 'are live motion streams'}`].filter((_, i) => [n('still'), n('video'), n('motion')][i] > 0)
  const providers = [...new Set(cams.map((c) => c.provider).filter(Boolean))]
  const from = providers.length > 0 ? ` From ${providers.slice(0, 2).join(' and ')}.` : ''
  const kinds = cams.length === 1 ? `it is ${parts[0].replace(/^\d+ (?:is|are) /, '')}` : parts.join(' and ')
  return `I found ${plural(cams.length, 'public camera')} near ${where}: ${kinds}.${from}${loading} Which one?`
}

/** After selecting a camera: its name and kind of feed, and the credit, read back from the globe. */
export function selectCameraLine(r: LayerOutcome & { card?: GevCard | null }): string {
  if (!r.ok && r.verified !== false) return notReadyLine(r.reason)
  const card = r.card ?? (r.observed?.selection?.kind === 'camera' ? r.observed.selection : null)
  if (r.verified !== true || !card) return 'I asked for that camera, but the globe didn’t confirm it.'
  const credit = card.creditLine || card.credit || card.provider
  return `Showing ${card.name || 'the camera'}. It is ${feedWords(card)}.${credit ? ` ${credit}.` : ''}`
}

/** What the globe is looking at, from the camera, the selection and the nearest city (offline). */
export function describeLine(r: GevReply): string {
  if (!r.ok) return r.phase === 'ready' ? 'I couldn’t read the globe just now.' : notReadyLine(r.reason ?? r.phase)
  const c = r.observed?.camera ?? r.camera
  const city = r.place ? `${r.place.name}, ${r.place.country}` : ''
  const h = heightWords(c?.heightM)
  const over = city || overCamera(c).replace(/, [\d.,]+ (?:km|metres) up$/, '')
  const sel = r.observed?.selection ?? r.selection
  const on = (r.observed?.rows ?? r.rows).filter((x) => x.enabled).map((x) => x.name)
  const bits = [`The globe is over ${over}${h ? `, ${h}` : ''}.`]
  if (sel && (sel.kind !== 'camera' || sel.terms)) bits.push(sel.kind === 'camera' ? `A camera is selected: ${sel.name}.` : `${sel.name || 'Something'} is selected.`)
  bits.push(on.length > 0 ? `Layers on: ${on.join(', ')}.` : 'No data layers are on.')
  return bits.join(' ')
}

/** Why the globe is not up, in words. Reasons come from main; nothing about the machine is named. */
export function notRunningLine(reason?: string): string {
  if (reason === 'not-built' || reason === 'corrupt' || reason === 'unavailable') return 'The globe isn’t part of this copy of JARVIS, so I can’t open it.'
  if (reason === 'unsupported') return 'The globe’s data service needs a newer runtime than this copy of JARVIS has.'
  return 'The globe’s data service isn’t answering. You can try opening God’s Eye again.'
}

export function notReadyLine(reason?: string): string {
  if (reason === 'not-supported') return 'I can’t do that on the globe yet.'
  if (reason === 'server-failed' || reason === 'degraded' || reason === 'failed' || reason === 'not-built' || reason === 'corrupt' || reason === 'unsupported' || reason === 'unavailable') return notRunningLine(reason)
  return 'The globe isn’t open and ready yet.'
}

export const OPEN_LINE = 'Opening God’s Eye.'
export const CLOSE_LINE = 'Closing the globe.'

/** The status answer, from the camera that was just read back from the globe. */
export function statusLine(s: { phase: string; camera?: GevCamera | null; observed?: { camera: GevCamera | null } }): string {
  if (s.phase === 'unavailable' || s.phase === 'failed' || s.phase === 'degraded') return notRunningLine(s.phase === 'unavailable' ? 'unavailable' : undefined)
  const c = s.observed?.camera ?? s.camera ?? null
  if (s.phase !== 'ready' || !c) return 'The globe isn’t open yet.'
  return `The globe is over ${overCamera(c)}.`
}
