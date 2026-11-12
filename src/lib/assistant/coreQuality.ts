/**
 * Keeping the particle core smooth on the machine it runs on.
 *
 * The core starts with the most particles and watches its own frame times. A
 * sustained slow patch steps down a tier (fewer particles); a long run of
 * comfortable frames steps back up. Single hitches — a garbage collection, a
 * window drag — are smoothed out by averaging over a window of frames and by
 * capping any one frame's weight.
 */

/** Particle counts, most first. */
export const TIERS = [16000, 11000, 7000, 4000, 2200] as const

/** Frames averaged per decision. */
export const WINDOW = 90
/** Slower than this on average (about 48 fps) steps down. */
export const SLOW_MS = 1000 / 48
/** Faster than this on average (about 57 fps) counts as comfortable. */
export const FAST_MS = 1000 / 57
/** Comfortable windows in a row before stepping back up. */
export const RECOVER_WINDOWS = 5

export type Quality = {
  tier: number
  frames: number
  totalMs: number
  good: number
  /** The last window's average, for the developer readout. */
  avgMs: number
}

export const START: Quality = { tier: 0, frames: 0, totalMs: 0, good: 0, avgMs: 0 }

export function observe(q: Quality, frameMs: number): Quality {
  // One long frame (a stall, the window coming back) must not count for more
  // than a few ordinary ones.
  const ms = Math.min(Math.max(frameMs, 0), 100)
  const frames = q.frames + 1
  const totalMs = q.totalMs + ms
  if (frames < WINDOW) return { ...q, frames, totalMs }
  const avgMs = totalMs / frames
  if (avgMs > SLOW_MS && q.tier < TIERS.length - 1) {
    return { tier: q.tier + 1, frames: 0, totalMs: 0, good: 0, avgMs }
  }
  if (avgMs < FAST_MS) {
    const good = q.good + 1
    if (good >= RECOVER_WINDOWS && q.tier > 0) return { tier: q.tier - 1, frames: 0, totalMs: 0, good: 0, avgMs }
    return { tier: q.tier, frames: 0, totalMs: 0, good, avgMs }
  }
  return { tier: q.tier, frames: 0, totalMs: 0, good: 0, avgMs }
}

export function particlesFor(q: Quality): number {
  return TIERS[q.tier]
}

/**
 * The developer readout (Diagnostics panel, D key). Never on the normal
 * screen. Updated by the scene about once a second.
 */
export const corePerf = { fps: 0, frameMs: 0, particles: TIERS[0] as number, tier: 0, dpr: 1, paused: false }
