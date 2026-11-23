/**
 * Raw microphone audio, as the voice loop handles it: float samples in memory.
 *
 * Nothing here writes audio anywhere. A segment lives as a Float32Array from
 * the moment the detector closes it until the transcriber and the voice check
 * are done with it, and is then garbage.
 */

/** One captured segment, at the microphone's own sample rate. */
export type Captured = { pcm: Float32Array; rate: number }

/** Several chunks as one array. */
export function concat(chunks: Float32Array[]): Float32Array {
  let n = 0
  for (const c of chunks) n += c.length
  const out = new Float32Array(n)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}

/**
 * The last `n` samples held in `chunks` (oldest first), as one new array.
 * Fewer when fewer are held.
 */
export function lastSamples(chunks: Float32Array[], n: number): Float32Array {
  const out = new Float32Array(Math.max(0, Math.min(n, chunks.reduce((a, c) => a + c.length, 0))))
  let need = out.length
  for (let i = chunks.length - 1; i >= 0 && need > 0; i--) {
    const c = chunks[i]
    const take = Math.min(need, c.length)
    out.set(c.subarray(c.length - take), need - take)
    need -= take
  }
  return out
}

const TARGET_RATE = 16000
/** Kernel half-width, in periods of the lower of the two rates. */
const KERNEL_ZEROS = 32
/** Low-pass corner as a share of the lower Nyquist: flat to about 6.5kHz, gone by 8.3kHz. */
const CUTOFF = 0.925
/** Sub-sample positions kept. Common rates need far fewer; an odd rate is rounded to these. */
const MAX_PHASES = 1024
/** Output samples between yields to the page: a quarter of a second of audio. */
const YIELD_EVERY = 4000

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a
}

/** One filter per sub-sample position, each summing to 1 so levels are kept. */
function kernels(rate: number) {
  const g = gcd(rate, TARGET_RATE)
  const phases = TARGET_RATE / g
  const lower = Math.min(rate, TARGET_RATE)
  const half = Math.ceil((KERNEL_ZEROS * rate) / lower)
  const fc = (CUTOFF * lower) / 2 / rate
  const table = new Map<number, Float64Array>()
  const stored = Math.min(phases, MAX_PHASES)
  const at = (phase: number) => {
    const key = Math.round((phase * stored) / phases)
    let h = table.get(key)
    if (h) return h
    h = new Float64Array(2 * half + 1)
    const frac = key / stored
    let sum = 0
    for (let k = -half; k <= half; k++) {
      const d = k - frac
      if (Math.abs(d) > half) continue
      const sinc = d === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d)
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half)
      h[k + half] = sinc * w
      sum += h[k + half]
    }
    for (let i = 0; i < h.length; i++) h[i] /= sum
    table.set(key, h)
    return h
  }
  return { at, half, step: rate / g, phases }
}

/**
 * To the 16kHz both on-device models expect: a Blackman-windowed sinc low-pass
 * (about -74dB beyond its corner), then sampling at the new rate.
 *
 * This used to be an AudioBufferSourceNode in a 16kHz OfflineAudioContext, on
 * the belief that it was band-limited. It is not: measured in Chromium, a 12kHz
 * tone at 48kHz came out at 4kHz at full strength, because that node only
 * interpolates between samples. Everything above 8kHz folded into the speech
 * band. decodeAudioData does filter properly, but takes an encoded file, and
 * rolls off from about 6kHz (-7.6dB at 7.5kHz); this is flat further up, needs
 * no encoding round trip, and behaves the same on every engine and under test.
 *
 * Linear phase with the delay taken out: nothing moves in time. Yields now and
 * then, so a long segment cannot stall the animation. A no-op at 16kHz.
 */
export async function to16k({ pcm, rate }: Captured): Promise<Float32Array> {
  if (rate === TARGET_RATE) return pcm
  const src = pcm.every(Number.isFinite) ? pcm : pcm.map((v) => (Number.isFinite(v) ? v : 0))
  const out = new Float32Array(Math.max(1, Math.ceil((src.length * TARGET_RATE) / rate)))
  const { at, half, step, phases } = kernels(rate)
  for (let i = 0; i < out.length; i++) {
    const pos = i * step
    const whole = Math.floor(pos / phases)
    const h = at(pos - whole * phases)
    const from = Math.max(0, whole - half)
    const to = Math.min(src.length - 1, whole + half)
    let v = 0
    for (let j = from; j <= to; j++) v += src[j] * h[j - whole + half]
    out[i] = v
    if (i && i % YIELD_EVERY === 0) await new Promise((r) => setTimeout(r, 0))
  }
  return out
}

/** 16-bit PCM WAV, for a transcriber that takes a file (Scribe, via the bridge). */
export function wavBlob(pcm: Float32Array, rate: number): Blob {
  const data = new DataView(new ArrayBuffer(44 + pcm.length * 2))
  const text = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  data.setUint32(4, 36 + pcm.length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, rate, true)
  data.setUint32(28, rate * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  text(36, 'data')
  data.setUint32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]))
    data.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([data.buffer], { type: 'audio/wav' })
}

/**
 * Only the parts of a clip with someone speaking in them, for the voice check.
 *
 * A segment carries a pre-roll and the 650ms of quiet that closed it; left in,
 * that room tone dilutes the voice in the embedding, and more so the shorter
 * the command. 20ms frames, kept when they are within 20dB of the clip's loud
 * frames, with a frame either side so word edges are not clipped.
 */
export function voiced(pcm16k: Float32Array): Float32Array {
  const F = 320
  const n = Math.floor(pcm16k.length / F)
  if (!n) return new Float32Array(0)
  const rms = new Float32Array(n)
  for (let f = 0; f < n; f++) {
    let s = 0
    for (let i = f * F; i < (f + 1) * F; i++) s += pcm16k[i] * pcm16k[i]
    rms[f] = Math.sqrt(s / F)
  }
  const sorted = Array.from(rms).sort((a, b) => a - b)
  const loud = sorted[Math.min(n - 1, Math.floor(n * 0.95))]
  const bar = Math.max(1e-4, loud * 0.1)
  const keep = new Uint8Array(n)
  for (let f = 0; f < n; f++) {
    if (rms[f] >= bar) for (let g = Math.max(0, f - 1); g <= Math.min(n - 1, f + 1); g++) keep[g] = 1
  }
  let count = 0
  for (let f = 0; f < n; f++) count += keep[f]
  const out = new Float32Array(count * F)
  let o = 0
  for (let f = 0; f < n; f++) {
    if (!keep[f]) continue
    out.set(pcm16k.subarray(f * F, (f + 1) * F), o)
    o += F
  }
  return out
}

/** Audio kept before the first speech and after the last, seconds. Measured below. */
export const STT_LEAD_S = 0.35
export const STT_TAIL_S = 0.65
/** The longest stretch of non-speech kept inside a recording, seconds. */
export const STT_GAP_S = 0.5
/** Up to these a recording is already fine as it is: measured good, and left alone. */
const STT_LEAD_MAX_S = 0.5
const STT_TAIL_MAX_S = 1

/** What was sent to the transcriber, for the log: durations and counts only. */
export type SpeechFocus = {
  /** A new array, the transcriber's to keep. */
  pcm: Float32Array
  totalS: number
  /** Time above the speech bar; 0 when nothing in the recording stood out. */
  speechS: number
  /** Runs of speech separated by more than STT_GAP_S. */
  regions: number
  sentS: number
  leadS: number
  tailS: number
}

/**
 * One recording as the speech model should hear it: its speech, with the quiet
 * before it and any long quiet inside it taken out.
 *
 * Moonshine stops at a stretch of quiet before the speech, and returns nothing.
 * Measured on moonshine-base q8 with 40 synthetic clips: 0 of 40 empty with
 * 0.35s of quiet first, 33 of 40 with 1s, all 40 with 2s or more, and all 40
 * with a click followed by 2s of quiet. Quiet afterwards and pauses between
 * phrases do no such harm. A cough or a passing noise opens the detector, the
 * user then speaks a moment later, and that is the recording it gets.
 *
 * Padding, from the same clips: any lead from 0.1s to 0.5s is as good as any
 * other, and 0.75s starts failing again. 0.35s is what the detector's pre-roll
 * holds, so a soft first sound under the bar stays in. A tail of 0.2-0.35s
 * made it invent words, and 0.65s, what a normal segment ends with, did not.
 * Pauses kept at 0.5s lost nothing against pauses left whole. So a recording
 * already in that shape is sent exactly as it came.
 *
 * Inside the speech only what is near the room's own noise floor counts as a
 * gap, so a quiet word between loud ones is never taken out. Only this one
 * recording's audio is involved: this cannot bring in audio from another. It
 * does not separate voices: a television talking through the recording is
 * speech too, and all of it is sent.
 */
export function speechFocus(pcm16k: Float32Array): SpeechFocus {
  const F = 320
  const perS = 16000 / F
  const n = Math.floor(pcm16k.length / F)
  const totalS = pcm16k.length / 16000
  const whole = (speechS = 0, regions = 0, leadS = 0, tailS = 0): SpeechFocus => ({ pcm: pcm16k.slice(), totalS, speechS, regions, sentS: totalS, leadS, tailS })
  if (!n) return whole()
  const rms = new Float32Array(n)
  for (let f = 0; f < n; f++) {
    let e = 0
    for (let i = f * F; i < (f + 1) * F; i++) e += pcm16k[i] * pcm16k[i]
    rms[f] = Math.sqrt(e / F)
  }
  const sorted = Array.from(rms).sort((a, b) => a - b)
  const loud = sorted[Math.min(n - 1, Math.floor(n * 0.95))]
  const floor = sorted[Math.floor(n * 0.2)]
  // A steady noise, a fan or a hiss, holds still from frame to frame. Someone
  // talking does not, however quietly, so a quiet voice is not taken for one.
  const steady = sorted[Math.floor(n * 0.4)] <= floor * 1.5
  const noise = steady ? Math.min(floor * 2.5, loud * 0.35) : 0
  // Where the speech starts and ends: within 20dB of the loud frames, clear of a steady noise.
  const edgeBar = Math.max(1e-4, loud * 0.1, noise)
  // A gap inside it: back down at the floor.
  const gapBar = Math.max(1e-4, noise, Math.min(floor * 2.5, loud * 0.1))
  let first = -1
  let last = -1
  for (let f = 0; f < n; f++) {
    if (rms[f] < edgeBar) continue
    if (first < 0) first = f
    last = f
  }
  if (first < 0) return whole()
  const maxGap = Math.round(STT_GAP_S * perS)
  /** Frame ranges of speech and of the gaps kept between. */
  const keep: [number, number][] = []
  let regions = 1
  let on = 0
  for (let f = first; f <= last; ) {
    const speech = rms[f] >= gapBar
    let g = f
    while (g <= last && rms[g] >= gapBar === speech) g++
    if (speech) on += g - f
    if (speech || g - f <= maxGap) keep.push([f, g])
    else {
      // Half from each side: the end of one word and the start of the next.
      const h = maxGap >> 1
      keep.push([f, f + h], [g - (maxGap - h), g])
      regions++
    }
    f = g
  }
  const speechS = on / perS
  const before = first
  const after = n - 1 - last
  if (before <= Math.round(STT_LEAD_MAX_S * perS) && after <= Math.round(STT_TAIL_MAX_S * perS) && regions === 1) return whole(speechS, 1, before / perS, after / perS)
  const lead = Math.min(before, Math.round(STT_LEAD_S * perS))
  const tail = Math.min(after, Math.round(STT_TAIL_S * perS))
  keep.unshift([first - lead, first])
  keep.push([last + 1, last + 1 + tail])
  // A last frame cut short by the end of the recording still belongs to the tail.
  const sample = (frame: number) => (frame >= n ? pcm16k.length : frame * F)
  let size = 0
  for (const [a, b] of keep) size += sample(b) - sample(a)
  const out = new Float32Array(size)
  let o = 0
  for (const [a, b] of keep) {
    const part = pcm16k.subarray(sample(a), sample(b))
    out.set(part, o)
    o += part.length
  }
  return { pcm: out, totalS, speechS, regions, sentS: out.length / 16000, leadS: lead / perS, tailS: tail / perS }
}

/**
 * The first `seconds` of what the speech model would be sent: the speech
 * focus, cut to that length. `whole` is true when the focus is no longer than
 * that, so there is nothing to cut and the caller sends the recording as it
 * is. Used to look for a phrase that has to open a recording without paying
 * for transcribing all twenty seconds of a room.
 */
export function focusHead(pcm16k: Float32Array, seconds: number): { pcm: Float32Array; whole: boolean } {
  const n = Math.max(0, Math.floor(seconds * 16000))
  if (pcm16k.length <= n) return { pcm: pcm16k, whole: true }
  const focus = speechFocus(pcm16k).pcm
  if (focus.length <= n) return { pcm: focus, whole: true }
  return { pcm: focus.slice(0, n), whole: false }
}

const PIECE_F = 320

/** RMS of every 20 ms frame of 16 kHz audio. */
export function frameLevels(pcm16k: Float32Array): Float32Array {
  const n = Math.floor(pcm16k.length / PIECE_F)
  const out = new Float32Array(n)
  for (let f = 0; f < n; f++) {
    let s = 0
    for (let i = f * PIECE_F; i < (f + 1) * PIECE_F; i++) s += pcm16k[i] * pcm16k[i]
    out[f] = Math.sqrt(s / PIECE_F)
  }
  return out
}

/**
 * Where to cut a long recording into pieces of at most `maxS` seconds, each cut
 * at a pause: the middle of the longest quiet stretch (200 ms or more, under a
 * quarter of the recording's 75th-percentile level) between `minS` and `maxS`
 * seconds into the piece, otherwise the quietest 100 ms there. [start, end)
 * sample ranges that cover the recording once, in order.
 */
export function splitAtPauses(pcm16k: Float32Array, maxS = 8, minS = 3): [number, number][] {
  const e = frameLevels(pcm16k)
  const n = e.length
  const per = 16000 / PIECE_F
  const ref = Array.from(e).sort((a, b) => a - b)[Math.floor(n * 0.75)] || 1e-4
  const quiet = (f: number) => e[f] < ref * 0.25
  const out: [number, number][] = []
  let start = 0
  while ((n - start) / per > maxS) {
    const best = cutPoint(e, start, per, maxS, minS, quiet)
    out.push([start * PIECE_F, best * PIECE_F])
    start = best
  }
  out.push([start * PIECE_F, pcm16k.length])
  return out
}

function cutPoint(e: Float32Array, start: number, per: number, maxS: number, minS: number, quiet: (f: number) => boolean): number {
  const n = e.length
  let best = -1
  let bestLen = 0
  for (let f = start + minS * per; f < start + maxS * per && f < n; f++) {
    let g = f
    while (g < n && quiet(g)) g++
    if (g - f > bestLen) {
      bestLen = g - f
      best = f + ((g - f) >> 1)
    }
    f = Math.max(f, g)
  }
  if (best >= 0 && bestLen >= 10) return best
  let low = Infinity
  for (let f = start + minS * per; f < start + maxS * per && f < n - 5; f++) {
    let sum = 0
    for (let k = 0; k < 5; k++) sum += e[f + k]
    if (sum < low) {
      low = sum
      best = f + 2
    }
  }
  return best
}
