import { layerByPhrase } from './catalog'
import { resolvePlace } from './places'
import { norm } from './norm'
import { matchContext, type GevCtx } from './intentContext'

/**
 * What a sentence means for the God's Eye globe, decided here with no model.
 *
 * Only a whole utterance that names the globe ("the globe", "God's Eye") is
 * caught, so "what is a globe valve" or "show me how to bleed the brakes"
 * keep going to the conversation. Place names and layers are looked up in
 * JARVIS's own tables; anything it does not know is an honest "unknown".
 */

export type ZoomAmount = 'little' | 'medium' | 'lot'
/** Where to look for cameras: the place on screen, a place JARVIS knows, or a name for the globe's own place list. */
export type CameraNear = 'here' | { name: string; lat: number; lon: number } | { query: string }

export type GevIntent =
  /** `then` is the rest of a compound ("open God's Eye and show London"), run once the globe is up. */
  | { kind: 'open'; then?: GevIntent }
  | { kind: 'close' | 'reload' | 'status' | 'home' | 'describe' }
  | { kind: 'goto'; name: string; lat: number; lon: number; alt: number }
  /** A place name the offline table lacks: looked up in the globe's own place list (ambiguity is asked about). */
  | { kind: 'search'; query: string }
  | { kind: 'layer'; op: 'add' | 'remove'; id: string }
  | { kind: 'layer_info'; id: string }
  | { kind: 'zoom'; dir: 'in' | 'out'; amount: ZoomAmount }
  | { kind: 'cameras'; near: CameraNear }
  /** The n-th (0-based) place offered by the last search. */
  | { kind: 'pick_place'; index: number }
  /** The n-th (0-based) camera listed, or the next or previous one. */
  | { kind: 'pick_camera'; index?: number; rel?: 1 | -1 }
  | { kind: 'unknown' }

const MAX_WORDS = 14
const COORD_ALT = 1_000_000
/**
 * The globe's names. "God's I" / "Gods I" is how the recogniser often writes "God's Eye"; it only counts inside a whole
 * globe command (every pattern below is anchored and needs an action), so the words alone never trigger anything.
 */
const G = String.raw`(?:the )?(?:(?:god(?:'s|s)? eye|god(?:'s|s) i)(?: view)?|globe|earth view)`
/** Polite openings ("can you", "could you just"); "please" and "Jarvis" are already dropped by norm(). */
const POL = String.raw`(?:(?:can|could|would|will) you (?:just )?)?(?:just )?`
/** Harmless endings: "… for me", "… now". */
const END = String.raw`(?: for me)?(?: now)?(?: for me)?`
const OPEN_VERB = String.raw`(?:open(?: up)?|show me|show|launch|display|bring up|pull up|go to|switch to|take me to|start(?: up)?|load(?: up)?)`
const re = (body: string) => new RegExp(`^${body}$`)

const OPEN = re(`${POL}${OPEN_VERB} ${G}${END}`)
const CLOSE = re(`${POL}(?:close|leave|hide|exit|dismiss|shut|get out of) ${G}${END}`)
const ZOOM_Q = [re(`${POL}zoom (in|out)(?: on| in| the)? ${G}`), re(`${G} zoom (in|out)`)]
const DESCRIBE_Q = re(`what (?:am i (?:looking|seeing)|can i see|is this|is that) (?:at )?(?:on|in) ${G}`)
const COMPOUND = re(`${POL}${OPEN_VERB} ${G}(?: for me)?,? (?:and(?: then)?|then) (.+)`)
const RELOAD = re(`${POL}(?:reload|refresh) ${G}${END}`)
const STATUS = re(
  `(?:what(?:'s| is) (?:on|showing on|enabled on|running on) ${G}|${G} status|(?:is|are) ${G} (?:running|up|working|available)|(?:what|which) layers are (?:on|showing|enabled)(?: on)? ${G})`,
)
const INFO = [
  re(`(?:is|are|does|do) (.+?) (?:layer )?(?:working|live|running|available|real|accurate|any good|real data) on ${G}`),
  re(`(?:does|do) (.+?) (?:layer )?work on ${G}`),
  re(`can ${G} (?:show|display|do) (.+)`),
]
const REMOVE = [
  re(`${POL}(?:turn off|switch off|disable|hide|remove|stop showing|clear|get rid of) (.+?) (?:on|from|off|in) ${G}`),
  re(`${POL}(?:turn|switch) (.+?) off(?: on| in)? ${G}`),
  re(`${G} (?:turn off|switch off|disable|hide|remove|clear) (.+)`),
]
const ADD = [
  re(`${POL}(?:turn on|switch on|enable|show me|show|add|display|bring up) (.+?) (?:on|in|to) ${G}`),
  re(`${POL}(?:turn|switch) (.+?) on(?: on| in)? ${G}`),
  re(`${G} (?:turn on|switch on|enable|show me|show|add|display) (.+)`),
]
const FLY = [
  re(`${POL}(?:fly(?: me)? to|go to|zoom (?:in )?(?:to|on)|focus on|look at|centre on|center on|move to|take me to) (.+?) on ${G}`),
  re(`(?:take|move|send|fly) ${G} to (.+)`),
  re(`${G} (?:zoom (?:in )?(?:to|on)|go to|fly(?: me)? to|take me to|focus on|look at|centre on|center on|move to) (.+)`),
]

const first = (list: RegExp[], t: string): string | null => {
  for (const r of list) {
    const m = r.exec(t)
    if (m) return m[1]
  }
  return null
}

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
}
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
const DIGIT = /^-?\d+(?:\.\d+)?$/

/** A number from the words at `i` ("fifty one point five", "35.68"): [value, next index], or null. */
function numberAt(w: string[], i: number): [number, number] | null {
  if (i >= w.length) return null
  if (DIGIT.test(w[i])) return [Number(w[i]), i + 1]
  let total = 0
  let used = 0
  let j = i
  for (; j < w.length; j++) {
    const t = w[j]
    if (t in UNITS) total += UNITS[t]
    else if (t in TENS) total += TENS[t]
    else if (t === 'hundred' && used > 0) total *= 100
    else if (t === 'and' && used > 0 && (w[j + 1] in UNITS || w[j + 1] in TENS)) continue
    else break
    used++
  }
  if (used === 0) return null
  if (w[j] === 'point') {
    let frac = ''
    let k = j + 1
    for (; k < w.length; k++) {
      const d = DIGIT.test(w[k]) && w[k].length === 1 ? w[k] : w[k] in UNITS && UNITS[w[k]] < 10 ? String(UNITS[w[k]]) : null
      if (d === null) break
      frac += d
    }
    if (frac) return [Number(`${total}.${frac}`), k]
  }
  return [total, j]
}

const LABEL_LAT = /^(?:latitude|lat)$/
const LABEL_LON = /^(?:longitude|lon|long|lng)$/
const FILLER = /^(?:comma|and|at|by|degrees|degree)$/

/** "35.68 139.69", "latitude 51.5 longitude minus 0.12", "35 north 139 east": exactly two numbers, or null. */
function parseCoords(target: string): { lat: number; lon: number } | null {
  const w = target.split(' ')
  const found: { v: number; label: 'lat' | 'lon' | null }[] = []
  let label: 'lat' | 'lon' | null = null
  let sign = 1
  for (let i = 0; i < w.length; ) {
    const t = w[i]
    if (LABEL_LAT.test(t)) label = 'lat'
    else if (LABEL_LON.test(t)) label = 'lon'
    else if (t === 'minus' || t === 'negative') sign = -1
    else if (t === 'north' || t === 'east' || t === 'south' || t === 'west') {
      const last = found[found.length - 1]
      if (!last) return null
      last.v = Math.abs(last.v) * (t === 'south' || t === 'west' ? -1 : 1)
    } else if (FILLER.test(t)) {
      // spoken separators
    } else {
      const n = numberAt(w, i)
      if (!n) return null
      found.push({ v: sign * n[0], label })
      sign = 1
      label = null
      i = n[1]
      continue
    }
    i++
  }
  if (found.length !== 2) return null
  const swap = found[0].label === 'lon' || found[1].label === 'lat'
  const [a, b] = swap ? [found[1].v, found[0].v] : [found[0].v, found[1].v]
  const clamp = (v: number, m: number) => Math.min(m, Math.max(-m, v))
  return { lat: clamp(a, 90), lon: clamp(b, 180) }
}

/** A target that must be a place or coordinates; anything else is unknown. */
function placeIntent(target: string): GevIntent {
  const p = resolvePlace(target)
  if (p) return { kind: 'goto', ...p }
  const c = parseCoords(target)
  if (c) return { kind: 'goto', name: '', lat: c.lat, lon: c.lon, alt: COORD_ALT }
  // Not in the offline table: the globe's own place list is asked (it may be ambiguous, or have no such place).
  return /^[a-z .,'-]{2,60}$/.test(target) ? { kind: 'search', query: target } : { kind: 'unknown' }
}

/** A target after "show": a layer if it is one, otherwise a place or coordinates. */
function showIntent(target: string): GevIntent {
  const layer = layerByPhrase(target)
  return layer ? { kind: 'layer', op: 'add', id: layer.id } : placeIntent(target)
}

export function matchGevIntent(said: string): GevIntent | null {
  const t = norm(said)
  if (!t || t.split(' ').length > MAX_WORDS) return null
  if (OPEN.test(t)) return { kind: 'open' }
  const compound = COMPOUND.exec(t)
  if (compound) return { kind: 'open', then: matchContext(compound[1], { area: 'globe' }) ?? { kind: 'unknown' } }
  if (CLOSE.test(t)) return { kind: 'close' }
  if (RELOAD.test(t)) return { kind: 'reload' }
  if (STATUS.test(t)) return { kind: 'status' }
  if (DESCRIBE_Q.test(t)) return { kind: 'describe' }
  const zoom = first(ZOOM_Q, t)
  if (zoom !== null) return { kind: 'zoom', dir: zoom as 'in' | 'out', amount: 'medium' }
  const info = first(INFO, t)
  if (info !== null) {
    const l = layerByPhrase(info)
    return l ? { kind: 'layer_info', id: l.id } : { kind: 'unknown' }
  }
  const off = first(REMOVE, t)
  if (off !== null) {
    const l = layerByPhrase(off)
    return l ? { kind: 'layer', op: 'remove', id: l.id } : { kind: 'unknown' }
  }
  const fly = first(FLY, t)
  if (fly !== null) return placeIntent(fly)
  const on = first(ADD, t)
  return on !== null ? showIntent(on) : null
}

/**
 * The globe's phrases are only listened for when the desktop shell offers the globe at all. Phrases that name
 * the globe work anywhere; the shorter ones ("zoom in", "go home") only while the globe's own tab is showing.
 */
export function gevRoute(api: unknown, said: string, ctx?: GevCtx): GevIntent | null {
  if (!api) return null
  return matchGevIntent(said) ?? (ctx ? matchContext(said, ctx) : null)
}

export type { GevCtx }
