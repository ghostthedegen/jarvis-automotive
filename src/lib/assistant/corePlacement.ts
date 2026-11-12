import type { Area } from './navigation'

/**
 * Where the particle core sits on screen, in CSS pixels: its centre and radius.
 *
 * - Home, nothing on stage: dead centre, large. It is the whole screen.
 * - Home, a result presented: it rises and shrinks to the top, so the answer
 *   below it has the room and nothing overlaps.
 * - Automotive, Library, Settings: a small living presence in the top-left
 *   corner, beside the area's title. Still JARVIS, never in the way.
 *
 * The scene eases towards this; the page lays out around the same numbers
 * through --core-x, --core-y and --core-r (Shell.tsx), so the two never disagree.
 */
export type CorePlace = { x: number; y: number; r: number }

export function corePlacement(area: Area, presenting: boolean, w: number, h: number): CorePlace {
  const short = Math.max(1, Math.min(w, h))
  if (area !== 'home') {
    const r = 15
    return { x: 26 + r, y: 22 + r, r }
  }
  if (presenting) {
    const r = clamp(short * 0.07, 30, 64)
    return { x: w / 2, y: 18 + r, r }
  }
  return { x: w / 2, y: h / 2, r: clamp(short * 0.21, 90, 260) }
}

/** The space a presented result has below the raised core. */
export function stageTop(place: CorePlace): number {
  return Math.round(place.y + place.r + 22)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/**
 * Where the page wants the core now. Written by Shell when the area, the stage
 * or the window size changes; read by the scene every frame and eased towards.
 * Zero radius until the page has said, so the scene centres it by itself.
 */
export const coreTarget: CorePlace = { x: 0, y: 0, r: 0 }
