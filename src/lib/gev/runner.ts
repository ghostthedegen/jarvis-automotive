import type { CameraNear, GevIntent } from './intent'
import { OFF, type GevCard, type GevPlace, type GevReply } from './client'
import { CLOSE_LINE, NOT_FOUND_LINE, OPEN_LINE, REGION_LINE, UNKNOWN_LINE, camerasLine, chooseLine, describeLine, gotoLine, homeLine, layerInfoLine, layerLine, notReadyLine, notRunningLine, selectCameraLine, statusLine, zoomLine } from './speech'

/** The few calls the runner needs; gevClient provides them, tests fake them. */
export type GevApi = {
  open: () => Promise<GevReply>
  close: () => Promise<GevReply>
  reload: () => Promise<GevReply>
  status: () => Promise<GevReply>
  goto: (lat: number, lon: number, alt: number) => Promise<GevReply>
  layer: (op: 'add' | 'remove', id: string) => Promise<GevReply>
  search: (query: string) => Promise<GevReply>
  choose: (index: number) => Promise<GevReply>
  zoom: (dir: 'in' | 'out', amount: 'little' | 'medium' | 'lot') => Promise<GevReply>
  home: () => Promise<GevReply>
  describe: () => Promise<GevReply>
  cameras: (lat: number, lon: number, radiusKm?: number, limit?: number) => Promise<GevReply>
  selectCamera: (id: string) => Promise<GevReply>
}

/** Prevent a superseded turn from starting any further globe operation. */
export function guardGevApi(api: GevApi, live: () => boolean): GevApi {
  return new Proxy(api, {
    get(target, key: keyof GevApi) {
      const fn = target[key]
      return (...args: never[]) => live() ? (fn as (...a: never[]) => Promise<GevReply>)(...args) : Promise.resolve(OFF)
    },
  })
}

/** What the runner may need to know from earlier turns: the cameras last listed and the one selected. */
export type GevRunEnv = { cameras: GevCard[]; selectedId: string }

export type GevRun = { line: string; area: 'globe' | 'home' | null }

const READY_WAIT_MS = 90_000
const READY_STEP_MS = 250
const CAMERA_RADIUS_KM = 30
const CAMERA_VIEW_M = 30_000
const NO_ENV: GevRunEnv = { cameras: [], selectedId: '' }

/** Whether this intent should put the globe on screen. */
export const showsGlobe = (i: GevIntent): boolean =>
  i.kind === 'open' || i.kind === 'goto' || i.kind === 'layer' || i.kind === 'reload' || i.kind === 'search' || i.kind === 'cameras' || i.kind === 'zoom' || i.kind === 'home' || i.kind === 'describe' || i.kind === 'pick_place' || i.kind === 'pick_camera'

/** Open if needed, then wait for the page to finish loading. */
async function ready(api: GevApi, sleep: (ms: number) => Promise<void>): Promise<GevReply> {
  let r = await api.open()
  for (let waited = 0; r.ok && r.phase !== 'ready' && waited < READY_WAIT_MS; waited += READY_STEP_MS) {
    await sleep(READY_STEP_MS)
    r = await api.status()
    if (r.phase === 'unavailable' || r.phase === 'degraded' || r.phase === 'failed' || r.phase === 'off') return { ...r, ok: false }
  }
  return r
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const globe = (line: string): GevRun => ({ line, area: 'globe' })
const none = (line: string): GevRun => ({ line, area: null })
const placeName = (p: GevPlace) => `${p.name}, ${p.country}`

type Up = { line: string; up: false } | { up: true }
async function globeUp(api: GevApi, sleep: (ms: number) => Promise<void>): Promise<Up> {
  const r = await ready(api, sleep)
  return !r.ok || r.phase !== 'ready' ? { line: notReadyLine(r.reason ?? r.phase), up: false } : { up: true }
}

/** A place name looked up offline: the place, or the sentence to say instead. */
async function lookUp(query: string, api: GevApi): Promise<{ place: GevPlace } | { line: string }> {
  const r = await api.search(query)
  const places = r.places
  if (r.ok && places?.kind === 'one') return { place: places.candidates[0] }
  if (r.ok && places?.kind === 'many') return { line: chooseLine(query, places) }
  return { line: r.reason === 'unknown-region' ? REGION_LINE(query) : places?.kind === 'none' && !r.reason ? NOT_FOUND_LINE(query) : 'Place lookup is unavailable right now.' }
}

async function cameraTarget(near: CameraNear, api: GevApi): Promise<{ lat: number; lon: number; name: string; fly: boolean } | { line: string }> {
  if (near === 'here') {
    const s = await api.status()
    const c = s.observed?.camera ?? s.camera
    const lat = c?.lookLat ?? c?.eyeLat ?? null
    const lon = c?.lookLon ?? c?.eyeLon ?? null
    return lat === null || lon === null ? { line: 'I can’t tell where the globe is looking.' } : { lat, lon, name: 'here', fly: false }
  }
  if ('query' in near) {
    const found = await lookUp(near.query, api)
    return 'line' in found ? found : { lat: found.place.lat, lon: found.place.lon, name: placeName(found.place), fly: true }
  }
  return { lat: near.lat, lon: near.lon, name: near.name, fly: true }
}

async function runCameras(near: CameraNear, api: GevApi, sleep: (ms: number) => Promise<void>): Promise<GevRun> {
  const up = await globeUp(api, sleep)
  if (!up.up) return none(up.line)
  const t = await cameraTarget(near, api)
  if ('line' in t) return globe(t.line)
  if (t.fly) {
    const f = await api.goto(t.lat, t.lon, CAMERA_VIEW_M)
    if (f.outcome !== 'confirmed') return globe(gotoLine(t.name, f))
  }
  return globe(camerasLine(t.name === 'here' ? 'here' : t.name, await api.cameras(t.lat, t.lon, CAMERA_RADIUS_KM)))
}

async function runPickCamera(i: Extract<GevIntent, { kind: 'pick_camera' }>, api: GevApi, env: GevRunEnv): Promise<GevRun> {
  const at = i.index ?? env.cameras.findIndex((c) => c.id === env.selectedId) + (i.rel ?? 1)
  const cam = env.cameras[at]
  if (!cam) return globe('I don’t have a camera listed to pick. Ask me to show cameras near a place first.')
  const r = await api.selectCamera(cam.id)
  return globe(selectCameraLine({ ok: r.ok, verified: r.verified, reason: r.reason, observed: r.observed, card: { ...cam, ...(r.observed?.selection?.kind === 'camera' ? { name: r.observed.selection.name || cam.name } : {}) } }))
}

/** Do what was asked and say it honestly. Never throws. */
export async function runGev(intent: GevIntent, api: GevApi, sleep: (ms: number) => Promise<void> = sleepFor, env: GevRunEnv = NO_ENV): Promise<GevRun> {
  switch (intent.kind) {
    case 'unknown':
      return none(UNKNOWN_LINE)
    case 'layer_info':
      return none(layerInfoLine(intent.id))
    case 'status':
      return none(statusLine(await api.status()))
    case 'close':
      await api.close()
      return { line: CLOSE_LINE, area: 'home' }
    case 'open': {
      const r = await api.open()
      if (!r.ok) return none(notRunningLine(r.reason))
      if (!intent.then) return globe(OPEN_LINE)
      const inner = await runGev(intent.then, api, sleep, env)
      return { line: inner.line, area: inner.area ?? 'globe' }
    }
    case 'reload': {
      const r = await api.reload()
      return r.ok ? globe('Reloading the globe.') : none(notRunningLine(r.reason))
    }
    case 'cameras':
      return runCameras(intent.near, api, sleep)
    case 'pick_camera':
      return runPickCamera(intent, api, env)
    case 'pick_place': {
      const r = await api.choose(intent.index)
      const p = r.places?.candidates[0]
      if (r.reason === 'no-pending' || !p) return globe('I’ve lost track of which places I offered. Say the place name again.')
      return globe(gotoLine(placeName(p), r))
    }
    default:
      return runOnGlobe(intent, api, sleep)
  }
}

/** The intents that need the globe up and ready first. */
async function runOnGlobe(intent: GevIntent, api: GevApi, sleep: (ms: number) => Promise<void>): Promise<GevRun> {
  const up = await globeUp(api, sleep)
  if (!up.up) return none(up.line)
  switch (intent.kind) {
    case 'goto':
      return globe(gotoLine(intent.name, await api.goto(intent.lat, intent.lon, intent.alt)))
    case 'search': {
      const found = await lookUp(intent.query, api)
      if ('line' in found) return globe(found.line)
      return globe(gotoLine(placeName(found.place), await api.goto(found.place.lat, found.place.lon, found.place.rangeM)))
    }
    case 'layer':
      return globe(layerLine(intent.op, intent.id, await api.layer(intent.op, intent.id)))
    case 'zoom':
      return globe(zoomLine(intent.dir, await api.zoom(intent.dir, intent.amount)))
    case 'home':
      return globe(homeLine(await api.home()))
    case 'describe':
      return globe(describeLine(await api.describe()))
    default:
      return none(UNKNOWN_LINE)
  }
}
