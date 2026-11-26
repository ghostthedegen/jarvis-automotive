import { desktop } from '../desktop'

/**
 * The renderer's side of the globe: a thin, typed wrapper over the one preload
 * function. Nothing here throws; any failure reads as "not ok". Only numbers and
 * layer ids are ever sent, never a place name or an address, and every answer
 * describes what the globe was observed to do.
 */

export type GevPhase = 'off' | 'starting' | 'loading' | 'ready' | 'degraded' | 'failed' | 'unavailable'
const PHASES: readonly string[] = ['off', 'starting', 'loading', 'ready', 'degraded', 'failed', 'unavailable']
export type GevOutcome = 'confirmed' | 'unconfirmed' | 'failed' | 'not_ready'
const OUTCOMES: readonly string[] = ['confirmed', 'unconfirmed', 'failed', 'not_ready']

export type GevCamera = { eyeLat: number | null; eyeLon: number | null; heightM: number | null; headingDeg: number | null; pitchDeg: number | null; lookLat: number | null; lookLon: number | null }
export type GevFeed = 'off' | 'nominal' | 'loading' | 'degraded' | 'stale' | 'partial' | 'fallback' | 'unavailable'
const FEEDS: readonly string[] = ['off', 'nominal', 'loading', 'degraded', 'stale', 'partial', 'fallback', 'unavailable']
/** One layer as the globe reports it: switched on or off, its feed state, how many items, and where from. */
export type GevLayerRow = { id: string; name: string; enabled: boolean; feedState: GevFeed; count: number; source: string; ageSec: number | null }
export type CameraKind = 'video' | 'motion' | 'still'
export type GevCard = {
  kind: 'camera' | 'entity'
  id: string
  name: string
  lat: number | null
  lon: number | null
  layerId?: string
  city?: string
  provider?: string
  feedType?: string
  isVideo?: boolean
  sourceLabel?: string
  sourceStatus?: string
  credit?: string
  /** Camera policy (main): what kind of feed it is, its stated terms and the credit line to show. */
  cameraKind?: CameraKind
  terms?: string
  creditLine?: string
  distKm?: number | null
}
export type GevObserved = {
  camera: GevCamera | null
  offTargetKm: number | null
  beforeHeightM?: number | null
  rows?: GevLayerRow[]
  layer?: GevLayerRow | null
  selection?: GevCard | null
  cameras?: GevCard[]
  cameraTotal?: number | null
  cameraMatches?: number | null
  cameraOffered?: number | null
  cameraWithheld?: number | null
  cameraLoading?: boolean
}
export type GevPlace = { name: string; country: string; lat: number; lon: number; rangeM: number }
export type GevPlaces = { kind: 'one' | 'many' | 'none'; candidates: GevPlace[] }
export type GevNearest = { name: string; country: string; distKm: number } | null
export type GevState = { phase: GevPhase; camera: GevCamera | null; rows: GevLayerRow[]; selection: GevCard | null }
export type GevReply = GevState & {
  ok: boolean
  outcome: GevOutcome
  enabled: boolean
  built: boolean
  verified: boolean
  reason?: string
  observed?: GevObserved
  places?: GevPlaces
  place?: GevNearest
}
export type Rect = { x: number; y: number; width: number; height: number; visible: boolean }

export const OFF: GevReply = { ok: false, outcome: 'failed', phase: 'off', camera: null, rows: [], selection: null, enabled: false, built: false, verified: false }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const KEYS: (keyof GevCamera)[] = ['eyeLat', 'eyeLon', 'heightM', 'headingDeg', 'pitchDeg', 'lookLat', 'lookLon']
function parseCamera(v: unknown): GevCamera | null {
  if (!isRecord(v)) return null
  return Object.fromEntries(KEYS.map((k) => [k, num(v[k])])) as GevCamera
}

const str = (v: unknown, n: number): string => (typeof v === 'string' ? v.slice(0, n) : '')

function parseRow(v: unknown): GevLayerRow | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null
  const feedState = typeof v.feedState === 'string' && FEEDS.includes(v.feedState) ? (v.feedState as GevFeed) : 'unavailable'
  return { id: str(v.id, 40), name: str(v.name, 40), enabled: v.enabled === true, feedState, count: num(v.count) ?? 0, source: str(v.source, 60), ageSec: num(v.ageSec) }
}

const KINDS: readonly string[] = ['video', 'motion', 'still']
function parseCard(v: unknown): GevCard | null {
  if (!isRecord(v)) return null
  const card: GevCard = { kind: v.kind === 'camera' ? 'camera' : 'entity', id: str(v.id, 64), name: str(v.name, 80), lat: num(v.lat), lon: num(v.lon) }
  if (card.kind === 'entity') return { ...card, layerId: str(v.layerId, 32) }
  card.city = str(v.city, 40)
  card.provider = str(v.provider, 60)
  card.feedType = str(v.feedType, 12)
  card.isVideo = v.isVideo === true
  card.sourceLabel = str(v.sourceLabel, 60)
  card.sourceStatus = str(v.sourceStatus, 24)
  card.credit = str(v.credit, 80)
  const k = v.cameraKind
  if (typeof k === 'string' && KINDS.includes(k)) card.cameraKind = k as CameraKind
  if (typeof v.terms === 'string') card.terms = str(v.terms, 40)
  if (typeof v.creditLine === 'string') card.creditLine = str(v.creditLine, 140)
  if ('distKm' in v) card.distKm = num(v.distKm)
  return card
}

const rows = (v: unknown, max: number): GevLayerRow[] => (Array.isArray(v) ? v.slice(0, max).map(parseRow).filter((r): r is GevLayerRow => r !== null) : [])

function parseObserved(v: Record<string, unknown>): GevObserved {
  const o: GevObserved = { camera: parseCamera(v.camera), offTargetKm: num(v.offTargetKm) }
  if (isRecord(v.before)) o.beforeHeightM = num(v.before.heightM)
  if (Array.isArray(v.rows)) o.rows = rows(v.rows, 40)
  if (v.layer !== undefined) o.layer = parseRow(v.layer)
  if (v.selection !== undefined) o.selection = parseCard(v.selection)
  if (Array.isArray(v.cameras)) {
    o.cameras = v.cameras.slice(0, 50).map(parseCard).filter((c): c is GevCard => c !== null)
    o.cameraTotal = num(v.cameraTotal)
    o.cameraMatches = num(v.cameraMatches)
    o.cameraOffered = num(v.cameraOffered)
    o.cameraWithheld = num(v.cameraWithheld)
    o.cameraLoading = v.cameraLoading === true
  }
  return o
}

function parsePlaces(v: unknown): GevPlaces | undefined {
  if (!isRecord(v) || !Array.isArray(v.candidates)) return undefined
  const kind = v.kind === 'one' || v.kind === 'many' ? v.kind : 'none'
  const candidates = v.candidates.slice(0, 5).flatMap((c): GevPlace[] => {
    if (!isRecord(c) || typeof c.name !== 'string' || num(c.lat) === null || num(c.lon) === null) return []
    return [{ name: str(c.name, 80), country: str(c.country, 60), lat: c.lat as number, lon: c.lon as number, rangeM: num(c.rangeM) ?? 150_000 }]
  })
  return { kind, candidates }
}

function parseNearest(v: unknown): GevNearest | undefined {
  if (v === null) return null
  if (!isRecord(v) || typeof v.name !== 'string') return undefined
  return { name: str(v.name, 80), country: str(v.country, 60), distKm: num(v.distKm) ?? 0 }
}

/** A reply from main, copied field by field; anything unexpected reads as off. */
export function parseReply(v: unknown): GevReply {
  if (!isRecord(v) || typeof v.phase !== 'string' || !PHASES.includes(v.phase)) return OFF
  const outcome = typeof v.outcome === 'string' && OUTCOMES.includes(v.outcome) ? (v.outcome as GevOutcome) : 'failed'
  const observed = isRecord(v.observed) ? parseObserved(v.observed) : undefined
  const out: GevReply = {
    ok: v.ok === true,
    outcome,
    phase: v.phase as GevPhase,
    camera: parseCamera(v.camera) ?? observed?.camera ?? null,
    rows: rows(v.rows ?? observed?.rows, 40),
    selection: parseCard(v.selection) ?? (observed?.selection ?? null),
    enabled: v.enabled === true,
    built: v.built === true,
    verified: outcome === 'confirmed',
  }
  if (observed) out.observed = observed
  const places = parsePlaces(v.places)
  if (places) out.places = places
  const place = parseNearest(v.place)
  if (place !== undefined) out.place = place
  if (typeof v.reason === 'string') out.reason = v.reason.slice(0, 40)
  return out
}

const listeners = new Set<(action: string, r: GevReply) => void>()
/** The store listens here to keep the tab and the voice in step with every answer; returns an unsubscribe. */
export function onGevReply(fn: (action: string, r: GevReply) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

async function call(request: Record<string, unknown>): Promise<GevReply> {
  let r: GevReply = OFF
  try {
    const api = desktop()?.gev
    r = api ? parseReply(await api.call(request)) : OFF
  } catch {
    r = OFF
  }
  for (const fn of listeners) {
    try {
      fn(String(request.action), r)
    } catch {
      // a listener must never break a call
    }
  }
  return r
}

export const gevClient = {
  /** Whether this JARVIS offers the globe at all (JARVIS_GEV=1 in the shell). */
  capabilities: () => call({ action: 'capabilities' }),
  status: () => call({ action: 'status' }),
  open: () => call({ action: 'open' }),
  close: () => call({ action: 'close' }),
  reload: () => call({ action: 'reload' }),
  /** `alt` is read as the viewing distance in metres. */
  goto: (lat: number, lon: number, alt: number) => call({ action: 'flyTo', lat, lon, rangeM: Math.min(20_000_000, Math.max(100, alt)) }),
  /** Offline place lookup (main); nothing is sent to the globe. */
  search: (query: string) => call({ action: 'search', query }),
  /** Fly to the n-th place the last search offered (0-based, 30 s window). */
  choose: (index: number) => call({ action: 'choose', index }),
  zoom: (dir: 'in' | 'out', amount: 'little' | 'medium' | 'lot' = 'little') => call({ action: 'zoom', dir, amount }),
  home: () => call({ action: 'home' }),
  layer: (op: 'add' | 'remove', id: string) => call({ action: 'layer', id, enabled: op === 'add' }),
  describe: () => call({ action: 'describe' }),
  cameras: (lat: number, lon: number, radiusKm = 25, limit = 20) => call({ action: 'cameras', lat, lon, radiusKm, limit }),
  selectCamera: (id: string) => call({ action: 'selectCamera', id }),
  layout: (r: Rect) => call({ action: 'layout', ...r }),
  /** Pushes from main; returns an unsubscribe. */
  onState(fn: (s: GevState) => void): () => void {
    try {
      return desktop()?.gev?.onState((s) => {
        const r = parseReply(s)
        fn({ phase: r.phase, camera: r.camera, rows: r.rows, selection: r.selection })
      }) ?? (() => {})
    } catch {
      return () => {}
    }
  },
}
