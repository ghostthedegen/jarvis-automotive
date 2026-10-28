import { fmt } from './numbers'
import { extent } from './series'
import type { Channel, Recording } from './types'

/**
 * What a live-data recording shows, worked out from its samples.
 *
 * Every result here is a calculation over the recorded numbers, and each one
 * says how it was made: the threshold a spike had to clear, the share of the
 * requested value a deviation had to exceed, the rows it starts and ends on.
 * Nothing is compared with a manufacturer specification, because the file
 * gives none and none is assumed. The output is therefore a list of measured
 * patterns — where a value dropped, where actual fell short of requested —
 * that tell the technician where to look. None of it is a diagnosis: a
 * shortfall in boost is a measurement, a split hose is a finding, and only a
 * test the technician records turns one into the other.
 *
 * Pure functions over a Recording, so the numbers are tested without Claude.
 */

/** One sample of one channel. */
export type Point = { i: number; t: number; v: number; line: number }

export type Trend = {
  kind: 'rising' | 'falling' | 'none' | 'constant'
  /** Least-squares slope, channel units per time unit. */
  slope: number
  /** The fitted line's change over the whole recording. */
  change: number
  /** How well a straight line fits, 0–1. */
  r2: number
}

export type Spike = {
  at: Point
  /** The mean of the two neighbouring samples. */
  expected: number
  deviation: number
  threshold: number
}

/** A rise or drop between a trough and a peak. */
export type Move = { dir: 'rise' | 'drop'; from: Point; to: Point; change: number }

export type ChannelSummary = {
  id: string
  name: string
  unit: string
  /** Samples with a number. */
  n: number
  /** Samples with no number: empty cells, cells past the end of a short row, text. */
  missing: number
  /** CSV rows of the missing samples. */
  missingLines: number[]
  min: Point | null
  max: Point | null
  mean: number | null
  first: Point | null
  last: Point | null
  /** Typical sample-to-sample movement: 1.4826 × median |difference|. */
  noise: number
  trend: Trend
  spikes: Spike[]
  moves: Move[]
  /** Count channels: the samples where the count went up. */
  increments?: Point[]
}

export type Gap = { fromLine: number; toLine: number; from: number; to: number; dt: number }

export type DeviationRun = {
  dir: 'below' | 'above'
  from: Point
  to: Point
  duration: number
  samples: number
  /** The largest difference in the run (actual − requested), and where. */
  worst: { at: Point; requested: number; diff: number; pct: number | null }
}

export type Comparison = {
  /** The channel the other is measured against: requested, specified, commanded. */
  reference: Channel
  /** The one that is measured: actual. */
  measured: Channel
  /** Whether a difference between them means anything, and if not, why. */
  comparable: boolean
  reason: string
  /** The unit the differences are in. */
  unit: string
  /** How measured was converted to reference's unit, if it had to be. */
  conversion: string
  /** Samples where both had a number. */
  n: number
  meanDiff: number | null
  /** Most negative actual − requested. */
  worstBelow: DeviationRun['worst'] | null
  /** Most positive actual − requested. */
  worstAbove: DeviationRun['worst'] | null
  runs: DeviationRun[]
  /** The rule a sustained deviation had to meet, in words. */
  rule: string
}

export type Settings = {
  /** A deviation counts when |actual − requested| exceeds this share of requested, in %. */
  deviationPct: number
  /** …for at least this long (time units of the recording). */
  minDuration: number
}

export const DEFAULT_SETTINGS: Settings = { deviationPct: 10, minDuration: 1 }

/** A spike must stand this many "noise" units off its neighbours. */
export const SPIKE_K = 4
/** …and at least this share of the channel's observed span. */
export const SPIKE_MIN_SPAN = 0.05
/** A rise or drop must reverse by this share of the observed span. */
export const MOVE_SPAN = 0.15
/** A gap is a step between timestamps this many times the median step. */
export const GAP_FACTOR = 3
/** A trend needs a line fit of at least this R²… */
export const TREND_R2 = 0.6
/** …that changes by at least this share of the observed span. */
export const TREND_SPAN = 0.3

// ------------------------------------------------------------------ basics

const median = (xs: number[]): number => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function pointsOf(rec: Recording, ch: Channel): Point[] {
  const out: Point[] = []
  ch.values.forEach((v, i) => {
    if (v != null && Number.isFinite(v)) out.push({ i, t: rec.t[i], v, line: rec.lines[i] })
  })
  return out
}

/** The smallest non-zero step between samples: the sensor's resolution, as recorded. */
function resolutionOf(pts: Point[]): number {
  let r = Infinity
  for (let k = 1; k < pts.length; k++) {
    const d = Math.abs(pts[k].v - pts[k - 1].v)
    if (d > 1e-12 && d < r) r = d
  }
  return Number.isFinite(r) ? r : 0
}

/** Robust typical step: 1.4826 × median of |sample-to-sample difference|. */
function noiseOf(pts: Point[]): number {
  const d: number[] = []
  for (let k = 1; k < pts.length; k++) d.push(Math.abs(pts[k].v - pts[k - 1].v))
  return 1.4826 * median(d)
}

export function trendOf(pts: Point[]): Trend {
  const none: Trend = { kind: 'none', slope: 0, change: 0, r2: 0 }
  if (pts.length < 3) return none
  const n = pts.length
  const mt = pts.reduce((a, p) => a + p.t, 0) / n
  const mv = pts.reduce((a, p) => a + p.v, 0) / n
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (const p of pts) {
    sxx += (p.t - mt) ** 2
    sxy += (p.t - mt) * (p.v - mv)
    syy += (p.v - mv) ** 2
  }
  if (syy === 0) return { kind: 'constant', slope: 0, change: 0, r2: 1 }
  if (sxx === 0) return none
  const slope = sxy / sxx
  const r2 = (sxy * sxy) / (sxx * syy)
  const change = slope * (pts[n - 1].t - pts[0].t)
  const e = extent(pts.map((p) => p.v))
  const span = e.max - e.min
  // A trend is a straight-line fit that explains most of the movement and
  // moves by a real share of the range; a rise-and-fall is not a trend.
  const kind = r2 >= TREND_R2 && Math.abs(change) >= TREND_SPAN * span ? (slope > 0 ? 'rising' : 'falling') : 'none'
  return { kind, slope, change, r2 }
}

/**
 * Single-sample spikes: a sample above (or below) both neighbours by more
 * than max(SPIKE_K × noise, SPIKE_MIN_SPAN × span). A step that stays is a
 * move, not a spike. The sample beside a spike sits below the spike too, so of
 * two neighbouring candidates only the larger counts — one spike, not its echo.
 */
export function spikesOf(pts: Point[], noise: number, span: number): Spike[] {
  const threshold = Math.max(SPIKE_K * noise, SPIKE_MIN_SPAN * span)
  if (!(threshold > 0)) return []
  const out: Spike[] = []
  for (let k = 1; k < pts.length - 1; k++) {
    const a = pts[k - 1]
    const p = pts[k]
    const b = pts[k + 1]
    // Neighbours in the recording, not across missing samples.
    if (p.i - a.i !== 1 || b.i - p.i !== 1) continue
    const up = p.v > a.v && p.v > b.v
    const down = p.v < a.v && p.v < b.v
    if (!up && !down) continue
    const expected = (a.v + b.v) / 2
    const deviation = p.v - expected
    if (Math.abs(deviation) > threshold) out.push({ at: p, expected, deviation, threshold })
  }
  const kept = new Set<number>()
  for (const sp of [...out].sort((x, y) => Math.abs(y.deviation) - Math.abs(x.deviation))) {
    if (!kept.has(sp.at.i - 1) && !kept.has(sp.at.i + 1)) kept.add(sp.at.i)
  }
  return out.filter((sp) => kept.has(sp.at.i))
}

/**
 * Rises and drops: the signal's swings between troughs and peaks, counting a
 * swing only once the signal has reversed by at least R = MOVE_SPAN × span
 * from its last extreme. Small wobbles inside a climb do not split it. A
 * channel whose whole span is no more than two steps of its own resolution
 * (90 → 91 °C on a sensor that reports whole degrees) has no moves: that is
 * the last digit changing, not the signal.
 */
export function movesOf(pts: Point[], span: number): Move[] {
  const R = MOVE_SPAN * span
  if (pts.length < 2 || !(R > 0)) return []
  if (span <= 2 * resolutionOf(pts)) return []
  const pivots: Point[] = []
  let dir = 0
  let lo = pts[0]
  let hi = pts[0]
  let ext = pts[0]
  for (const p of pts.slice(1)) {
    if (dir === 0) {
      if (p.v < lo.v) lo = p
      if (p.v > hi.v) hi = p
      if (p.v - lo.v >= R) {
        pivots.push(lo)
        dir = 1
        ext = p
      } else if (hi.v - p.v >= R) {
        pivots.push(hi)
        dir = -1
        ext = p
      }
    } else if (dir === 1) {
      if (p.v > ext.v) ext = p
      else if (ext.v - p.v >= R) {
        pivots.push(ext)
        dir = -1
        ext = p
      }
    } else {
      if (p.v < ext.v) ext = p
      else if (p.v - ext.v >= R) {
        pivots.push(ext)
        dir = 1
        ext = p
      }
    }
  }
  if (dir !== 0) pivots.push(ext)
  const out: Move[] = []
  for (let k = 1; k < pivots.length; k++) {
    const from = pivots[k - 1]
    const to = pivots[k]
    out.push({ dir: to.v > from.v ? 'rise' : 'drop', from, to, change: to.v - from.v })
  }
  return out
}

export function summarise(rec: Recording, ch: Channel): ChannelSummary {
  const pts = pointsOf(rec, ch)
  const missingLines = ch.values.flatMap((v, i) => (v == null ? [rec.lines[i]] : []))
  const base = {
    id: ch.id,
    name: ch.name,
    unit: ch.unit,
    n: pts.length,
    missing: missingLines.length,
    missingLines,
  }
  if (!pts.length) {
    return { ...base, min: null, max: null, mean: null, first: null, last: null, noise: 0, trend: trendOf([]), spikes: [], moves: [] }
  }
  const min = pts.reduce((a, p) => (p.v < a.v ? p : a))
  const max = pts.reduce((a, p) => (p.v > a.v ? p : a))
  const span = max.v - min.v
  const noise = noiseOf(pts)
  const out: ChannelSummary = {
    ...base,
    min,
    max,
    mean: pts.reduce((a, p) => a + p.v, 0) / pts.length,
    first: pts[0],
    last: pts[pts.length - 1],
    noise,
    trend: trendOf(pts),
    spikes: spikesOf(pts, noise, span),
    moves: movesOf(pts, span),
  }
  if (ch.quantity === 'count') out.increments = pts.filter((p, k) => k > 0 && p.v > pts[k - 1].v)
  return out
}

/** Median step between timestamps, and the steps more than GAP_FACTOR × that. */
export function timing(rec: Recording): { interval: number; gaps: Gap[] } {
  const steps: number[] = []
  for (let i = 1; i < rec.t.length; i++) steps.push(rec.t[i] - rec.t[i - 1])
  const interval = median(steps.filter((s) => s > 0))
  const gaps: Gap[] = []
  if (interval > 0) {
    for (let i = 1; i < rec.t.length; i++) {
      const dt = rec.t[i] - rec.t[i - 1]
      if (dt > GAP_FACTOR * interval) {
        gaps.push({ fromLine: rec.lines[i - 1], toLine: rec.lines[i], from: rec.t[i - 1], to: rec.t[i], dt })
      }
    }
  }
  return { interval, gaps }
}

// ------------------------------------------------------------- comparisons

/** kPa per unit. Physical constants, not vehicle data. */
const TO_KPA: Record<string, number> = { kPa: 1, hPa: 0.1, mbar: 0.1, Pa: 0.001, bar: 100, psi: 6.894757, inHg: 3.386389, mmHg: 0.1333224 }

const REQ = /\b(?:requested|request|req|specified|specification|spec|desired|target|commanded|command|cmd|set ?point|setpoint|nominal)\b/i
const ACT = /\b(?:actual|act|measured|meas|real)\b/i
const baseName = (name: string) =>
  name.toLowerCase().replace(REQ, ' ').replace(ACT, ' ').replace(/\bvalue\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()

/** Requested/specified/commanded channels paired with their actual counterpart, by name. */
export function pairs(rec: Recording): { reference: Channel; measured: Channel }[] {
  const out: { reference: Channel; measured: Channel }[] = []
  for (const r of rec.channels.filter((c) => REQ.test(c.name))) {
    const m = rec.channels.find((c) => c !== r && ACT.test(c.name) && !REQ.test(c.name) && baseName(c.name) === baseName(r.name))
    if (m) out.push({ reference: r, measured: m })
  }
  return out
}

/** Channels named actual (or requested) with no counterpart in the file. */
export function unpaired(rec: Recording): Channel[] {
  const paired = new Set(pairs(rec).flatMap((p) => [p.reference.id, p.measured.id]))
  return rec.channels.filter((c) => (REQ.test(c.name) || ACT.test(c.name)) && !paired.has(c.id))
}

/**
 * The measured channel against the reference: actual − requested at every
 * sample where both have a number, the worst shortfall and excess, and the
 * runs where the difference stayed past the rule for long enough.
 *
 * The rule: |difference| > max(pct% of |requested|, 2% of the larger observed
 * span), for at least minDuration. The floor keeps a requested value near
 * zero from making every flicker a deviation. Both are analysis settings,
 * not specifications.
 */
export function compare(rec: Recording, reference: Channel, measured: Channel, s: Settings = DEFAULT_SETTINGS): Comparison {
  const tu = rec.time.unit === 's' ? 's' : 'time units'
  const rule = `|actual − requested| above ${fmt(s.deviationPct)}% of requested (or 2% of the observed span, whichever is larger) for at least ${fmt(s.minDuration)} ${tu}`
  const empty = (comparable: boolean, reason: string): Comparison => ({
    reference, measured, comparable, reason, unit: reference.unit, conversion: '', n: 0, meanDiff: null, worstBelow: null, worstAbove: null, runs: [], rule,
  })

  let factor = 1
  let conversion = ''
  let reason = ''
  if (reference.unit !== measured.unit) {
    const a = TO_KPA[reference.unit]
    const b = TO_KPA[measured.unit]
    if (a && b) {
      factor = b / a
      conversion = `${measured.name} converted from ${measured.unit} to ${reference.unit} (× ${fmt(factor)})`
    } else if (!reference.unit || !measured.unit) {
      return empty(false, `only one of the two states a unit (${reference.unit || measured.unit}), so they cannot be put on one scale`)
    } else {
      return empty(false, `they are in different units (${reference.unit} and ${measured.unit}) that do not convert`)
    }
  }
  const ra = reference.pressure?.ref
  const ma = measured.pressure?.ref
  if (ra && ma && ra !== 'unstated' && ma !== 'unstated' && ra !== ma) {
    return empty(false, `one is ${ra} and the other ${ma} pressure; comparing them needs barometric pressure, which is not used here`)
  }
  // A reference is only ever what the heading said. When one heading says and
  // the other does not, whether they share it is unknown: not compared.
  if (ra && ma && (ra === 'unstated') !== (ma === 'unstated')) {
    const said = ra !== 'unstated' ? reference : measured
    const not = said === reference ? measured : reference
    return empty(false, `${said.name} is stated as ${said.pressure!.ref} pressure but ${not.name} does not say absolute or gauge, so they may not be on the same reference`)
  }
  if (!reference.unit && !measured.unit) reason = 'neither states a unit; they are compared as printed'

  const pts: { i: number; t: number; line: number; req: number; act: number; diff: number }[] = []
  for (let i = 0; i < rec.t.length; i++) {
    const r = reference.values[i]
    const m = measured.values[i]
    if (r == null || m == null) continue
    const act = m * factor
    pts.push({ i, t: rec.t[i], line: rec.lines[i], req: r, act, diff: act - r })
  }
  if (!pts.length) return { ...empty(false, 'no sample has a number for both'), conversion }

  const spanOf = (xs: number[]) => {
    const e = extent(xs)
    return e.max - e.min
  }
  const floor = 0.02 * Math.max(spanOf(pts.map((p) => p.req)), spanOf(pts.map((p) => p.act)))
  const limit = (req: number) => Math.max((s.deviationPct / 100) * Math.abs(req), floor)
  const worstOf = (p: (typeof pts)[number]) => ({
    at: { i: p.i, t: p.t, v: p.act, line: p.line },
    requested: p.req,
    diff: p.diff,
    pct: p.req !== 0 ? (p.diff / Math.abs(p.req)) * 100 : null,
  })

  const below = pts.reduce((a, p) => (p.diff < a.diff ? p : a))
  const above = pts.reduce((a, p) => (p.diff > a.diff ? p : a))

  const runs: DeviationRun[] = []
  let run: typeof pts = []
  let runDir: 'below' | 'above' | null = null
  const close = () => {
    if (run.length >= 2) {
      const duration = run[run.length - 1].t - run[0].t
      if (duration >= s.minDuration) {
        const w = run.reduce((a, p) => (Math.abs(p.diff) > Math.abs(a.diff) ? p : a))
        runs.push({
          dir: runDir!,
          from: { i: run[0].i, t: run[0].t, v: run[0].act, line: run[0].line },
          to: { i: run[run.length - 1].i, t: run[run.length - 1].t, v: run[run.length - 1].act, line: run[run.length - 1].line },
          duration,
          samples: run.length,
          worst: worstOf(w),
        })
      }
    }
    run = []
    runDir = null
  }
  let prevI = -1
  const { interval } = timing(rec)
  for (const p of pts) {
    const over = Math.abs(p.diff) > limit(p.req)
    const dir = p.diff < 0 ? 'below' : 'above'
    // A missing sample of either channel breaks a run, and so does a timing
    // gap: nothing was recorded there, so it cannot be called sustained across it.
    const gap = prevI >= 0 && interval > 0 && rec.t[p.i] - rec.t[prevI] > GAP_FACTOR * interval
    if (!over || dir !== runDir || p.i !== prevI + 1 || gap) close()
    if (over) {
      run.push(p)
      runDir = dir
    }
    prevI = p.i
  }
  close()

  return {
    reference,
    measured,
    comparable: true,
    reason,
    unit: reference.unit,
    conversion,
    n: pts.length,
    meanDiff: pts.reduce((a, p) => a + p.diff, 0) / pts.length,
    worstBelow: below.diff < 0 ? worstOf(below) : null,
    worstAbove: above.diff > 0 ? worstOf(above) : null,
    runs,
    rule,
  }
}

// ------------------------------------------------------------- the driver

/** Pearson correlation of two channels over samples where both have a number. */
export function correlation(a: Channel, b: Channel): { r: number; n: number } | null {
  const xs: number[] = []
  const ys: number[] = []
  a.values.forEach((v, i) => {
    const w = b.values[i]
    if (v != null && w != null) {
      xs.push(v)
      ys.push(w)
    }
  })
  const n = xs.length
  if (n < 5) return null
  const mx = xs.reduce((s, x) => s + x, 0) / n
  const my = ys.reduce((s, y) => s + y, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let k = 0; k < n; k++) {
    sxy += (xs[k] - mx) * (ys[k] - my)
    sxx += (xs[k] - mx) ** 2
    syy += (ys[k] - my) ** 2
  }
  if (!sxx || !syy) return null
  return { r: sxy / Math.sqrt(sxx * syy), n }
}

/** The engine-speed channel, if the recording has one. */
export function rpmChannel(rec: Recording): Channel | null {
  return rec.channels.find((c) => c.quantity === 'rotation' && /\b(?:engine|rpm)\b/i.test(c.name)) ?? rec.channels.find((c) => c.quantity === 'rotation') ?? null
}

export type Change = { channel: Channel; from: Point; to: Point; change: number }
export type DriverWindow = { move: Move; changes: Change[] }

/**
 * For each rise of the driver channel (RPM by default): how every other
 * channel moved between the rise's first and last sample. The value at each
 * end is the nearest sample with a number inside the window.
 */
export function changesDuring(rec: Recording, driver: Channel, dir: Move['dir'] = 'rise'): DriverWindow[] {
  const s = summarise(rec, driver)
  return s.moves
    .filter((m) => m.dir === dir)
    .map((move) => {
      const changes: Change[] = []
      for (const ch of rec.channels) {
        if (ch === driver) continue
        let a: Point | null = null
        let b: Point | null = null
        for (let i = move.from.i; i <= move.to.i; i++) {
          const v = ch.values[i]
          if (v != null) {
            a = { i, t: rec.t[i], v, line: rec.lines[i] }
            break
          }
        }
        for (let i = move.to.i; i >= move.from.i; i--) {
          const v = ch.values[i]
          if (v != null) {
            b = { i, t: rec.t[i], v, line: rec.lines[i] }
            break
          }
        }
        if (a && b && a.i < b.i) changes.push({ channel: ch, from: a, to: b, change: b.v - a.v })
      }
      return { move, changes }
    })
}

// ---------------------------------------------------------------- overall

export type Analysis = {
  recording: Recording
  interval: number
  gaps: Gap[]
  channels: ChannelSummary[]
  comparisons: Comparison[]
  rpm: Channel | null
  duringRpmRise: DriverWindow[]
  correlations: { channel: Channel; r: number; n: number }[]
  /** Measurements worth recording next, from what this recording lacks. */
  suggestions: string[]
}

export function analyse(rec: Recording, s: Settings = DEFAULT_SETTINGS): Analysis {
  const { interval, gaps } = timing(rec)
  const channels = rec.channels.map((c) => summarise(rec, c))
  const comparisons = pairs(rec).map((p) => compare(rec, p.reference, p.measured, s))
  const rpm = rpmChannel(rec)
  const duringRpmRise = rpm ? changesDuring(rec, rpm, 'rise') : []
  const correlations = rpm
    ? rec.channels
        .filter((c) => c !== rpm)
        .flatMap((c) => {
          const r = correlation(rpm, c)
          return r ? [{ channel: c, ...r }] : []
        })
    : []
  return { recording: rec, interval, gaps, channels, comparisons, rpm, duringRpmRise, correlations, suggestions: suggest(rec, channels, comparisons, rpm) }
}

/**
 * What to record next, from what is missing here. Generic kinds of
 * measurement only — never a value to expect, which would need the
 * manufacturer's data for this vehicle.
 */
function suggest(rec: Recording, sums: ChannelSummary[], comps: Comparison[], rpm: Channel | null): string[] {
  const out: string[] = []
  const unstated = rec.channels.filter((c) => c.pressure?.ref === 'unstated')
  const baro = rec.channels.some((c) => /\b(?:baro(?:metric)?|ambient|atmospheric)\b/i.test(c.name))
  if (unstated.length && !baro) {
    out.push(
      `Barometric (ambient) pressure: the file does not say whether ${unstated.map((c) => c.name).join(', ')} ${unstated.length === 1 ? 'is' : 'are'} absolute or gauge, and barometric pressure is what tells the two apart.`,
    )
  }
  for (const c of unpaired(rec)) {
    out.push(
      REQ.test(c.name)
        ? `The actual value to go with ${c.name}, so what was achieved can be compared with what was asked for.`
        : `The requested (specified) value to go with ${c.name}, so it can be compared with what the ECU asked for.`,
    )
  }
  if (!rpm) out.push('Engine speed (RPM), so the other readings can be related to engine load.')
  for (const c of comps.filter((x) => x.runs.length)) {
    out.push(`A repeat recording under the same conditions, to see whether the ${c.measured.name} deviation from ${c.reference.name} repeats.`)
  }
  const holed = sums.filter((x) => x.missing)
  if (holed.length) {
    out.push(`A re-recording with no dropouts: ${holed.map((x) => `${x.name} is missing ${x.missing} sample${x.missing === 1 ? '' : 's'}`).join('; ')}.`)
  }
  if (rec.time.unit === '') out.push('A re-export with the time column in seconds (or with its unit in the heading).')
  if (rec.t.length < 20) out.push(`A longer recording: this one has ${rec.t.length} samples. Cover idle, steady cruise and a full-load pull, if it is safe to do so.`)
  return out
}
