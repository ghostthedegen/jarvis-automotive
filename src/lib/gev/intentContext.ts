import { layerByPhrase } from './catalog'
import { resolvePlace } from './places'
import { norm, ordinal } from './norm'
import type { CameraNear, GevIntent, ZoomAmount } from './intent'

/**
 * The phrases God's Eye answers while its tab is the one on screen, without
 * having to say "on the globe": "zoom in", "go home", "what am I looking at",
 * "show me a camera in London". They claim only whole short utterances (nine
 * words or fewer) and only a place JARVIS knows or a verb that can only mean
 * the globe ("fly to"), so everything else falls through to the ordinary
 * commands: "go to settings", "zoom in on that chart", "go to bed".
 */

export type GevCtx = {
  /** The area on screen (navStore). Everything here applies only when it is 'globe'. */
  area: string
  /** Countries of the places the last place search offered, while that choice is still open. */
  choices?: string[]
  /** How many cameras the last camera search listed. */
  cameras?: number
}

const MAX_WORDS = 9
const POL = String.raw`(?:(?:can|could|would|will) you )?`
const re = (body: string) => new RegExp(`^${POL}${body}$`)

const ZOOM = re(String.raw`(?:zoom|move|go) (in|out)(?: (a little(?: bit)?|a bit|slightly|a lot(?: more)?|more|some more|further|all the way|a bit more|a little more))?`)
const HOME = re(String.raw`(?:go home|home view|go to the home view|reset (?:the )?(?:view|globe)|zoom all the way out|show (?:me )?the whole (?:world|globe|earth)|whole world)`)
const DESCRIBE = re(String.raw`(?:what am i (?:looking at|seeing)|what(?:'s| is) (?:this|that|here|selected|on (?:the )?(?:screen|map|view))|where am i|what can i see|describe (?:this|the view|what i(?:'m| am) looking at))`)
const FLY = re(String.raw`(fly to|zoom to|look at|centre on|center on|move to|take me to|go to|show me|show) (.+)`)
const ON = re(String.raw`(?:turn on|switch on|enable|show me|show|add|display|bring up) (?:the )?(.+)`)
const OFF = re(String.raw`(?:turn off|switch off|disable|hide|remove|clear|stop showing|get rid of) (?:the )?(.+)`)
const OFF2 = re(String.raw`(?:turn|switch) (?:the )?(.+) (on|off)`)
const CAMERAS = re(String.raw`(?:show|find|get|give|bring up|pull up|look for)(?: me)?(?: (?:a|an|the|some))?(?: (?:public|traffic|live|road|street))* (?:cameras?|cctv|webcams?)(?: feeds?)?(?: (?:here|nearby|near me))?(?: (?:in|near|around|at|by|close to|next to) (.+))?`)
const CAMERAS2 = re(String.raw`(?:cameras?|cctv) (?:in|near|around|at) (.+)`)
const HERE = /^(?:here|this area|this place|the screen|where i(?:'m| am) looking|this view|the view|me)$/
const PICK_PLACE = re(String.raw`(?:(?:the|number|option|choice) )?(first|second|third|fourth|fifth|[1-5]|one|two|three|four|five)(?: one)?`)
const PICK_CAMERA = re(String.raw`(?:(?:open|select|show|pick|choose|use|view|take)(?: me)?(?: to)? )?(?:the )?(?:camera|number|option|cam) (\w+)|(?:open|select|show|pick|choose|use|view)(?: me)?(?: the)? (first|second|third|fourth|fifth) (?:one|camera)|the (first|second|third|fourth|fifth) camera`)
const NEXT_CAM = re(String.raw`(next|previous|last|other) camera|(?:the )?next one`)

function amountOf(w: string | undefined): ZoomAmount {
  if (!w) return 'medium'
  if (/little|bit|slightly/.test(w)) return 'little'
  return /lot|all the way/.test(w) ? 'lot' : 'medium'
}

/** A place the offline table knows, or a name to look up with the globe's own place list. */
function place(target: string, lookup: boolean): CameraNear | null {
  if (HERE.test(target)) return 'here'
  const p = resolvePlace(target)
  if (p) return { name: p.name, lat: p.lat, lon: p.lon }
  return lookup && /^[a-z .,'-]{2,60}$/.test(target) ? { query: target } : null
}

function flyIntent(verb: string, target: string): GevIntent | null {
  const showy = verb === 'show' || verb === 'show me'
  const layer = layerByPhrase(target)
  if (showy && layer) return { kind: 'layer', op: 'add', id: layer.id }
  const p = resolvePlace(target)
  if (p) return { kind: 'goto', ...p }
  // Only verbs that can mean nothing else look up a name the table does not have.
  if (!showy && verb !== 'go to' && verb !== 'take me to' && /^[a-z .,'-]{2,60}$/.test(target)) return { kind: 'search', query: target }
  return null
}

function layerIntent(t: string): GevIntent | null {
  const on = ON.exec(t)
  const off = OFF.exec(t)
  const sw = OFF2.exec(t)
  const target = on?.[1] ?? off?.[1] ?? sw?.[1]
  const layer = target ? layerByPhrase(target) : undefined
  if (!layer) return null
  const add = on ? true : off ? false : sw?.[2] === 'on'
  return { kind: 'layer', op: add ? 'add' : 'remove', id: layer.id }
}

function pickPlace(t: string, ctx: GevCtx): GevIntent | null {
  const choices = ctx.choices ?? []
  if (choices.length === 0) return null
  const m = PICK_PLACE.exec(t)
  const n = m ? ordinal(m[1]) : null
  if (n !== null && n <= choices.length) return { kind: 'pick_place', index: n - 1 }
  const country = t.replace(/^(?:the |in |from )/, '')
  const i = choices.findIndex((c) => norm(c) === country)
  return i >= 0 ? { kind: 'pick_place', index: i } : null
}

function pickCamera(t: string, ctx: GevCtx): GevIntent | null {
  if ((ctx.cameras ?? 0) === 0) return null
  const next = NEXT_CAM.exec(t)
  if (next) return { kind: 'pick_camera', rel: next[1] === 'previous' || next[1] === 'last' ? -1 : 1 }
  const m = PICK_CAMERA.exec(t)
  const n = m ? ordinal(m[1] ?? m[2] ?? m[3] ?? '') : null
  return n !== null && n <= (ctx.cameras ?? 0) ? { kind: 'pick_camera', index: n - 1 } : null
}

/** The context grammar. Null for anything that is not clearly about the globe. */
export function matchContext(said: string, ctx: GevCtx): GevIntent | null {
  if (ctx.area !== 'globe') return null
  const t = norm(said)
  if (!t || t.split(' ').length > MAX_WORDS) return null
  const zoom = ZOOM.exec(t)
  if (zoom) return { kind: 'zoom', dir: zoom[1] as 'in' | 'out', amount: amountOf(zoom[2]) }
  if (HOME.test(t)) return { kind: 'home' }
  if (DESCRIBE.test(t)) return { kind: 'describe' }
  const cam = CAMERAS.exec(t) ?? CAMERAS2.exec(t)
  if (cam) {
    const near = cam[1] ? place(cam[1], true) : 'here'
    return near ? { kind: 'cameras', near } : { kind: 'unknown' }
  }
  return pickPlace(t, ctx) ?? pickCamera(t, ctx) ?? layerIntent(t) ?? flyOf(t)
}

function flyOf(t: string): GevIntent | null {
  const m = FLY.exec(t)
  return m ? flyIntent(m[1], m[2]) : null
}
