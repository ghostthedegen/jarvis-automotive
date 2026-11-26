import { focusHead, frameLevels, speechFocus, splitAtPauses } from './pcm'
import { standbyWake } from './turn'

/**
 * Working on a long recording in pieces: looking for the wake phrase in the
 * pieces that could hold it, and retrying a recording the model returned no
 * words for. Pure: the transcriber is handed in, so nothing here touches a
 * model, a clock or a microphone.
 */

/** What a transcriber returns; voice.ts's own result type is a superset. */
export type PieceResult = { text: string } | { failed: string }
export type PieceTranscriber = (pcm16k: Float32Array) => Promise<PieceResult>

/** Seconds of speech at the start of a recording that are always searched. */
export const WAKE_HEAD_S = 4
/** Longest piece started at a foreground onset, and how many are searched in all. */
const FG_PIECE_S = 5
const MAX_WAKE_PIECES = 5
/** A foreground piece is this much louder (90th percentile) than the recording's median. */
const FG_OVER_MEDIAN = 3
/** Words before the greeting that a foreground piece may carry (the TV's last words). */
const LEAD_WORDS = 6
const SR = 16000

/**
 * The wake phrase in one piece's words. Greeting and name, never the name alone
 * (owner decision: bare "JARVIS" does not wake the window). A piece that begins
 * at a foreground burst may have a few words of lead-in before the greeting.
 */
export function wakeIn(text: string, foreground: boolean): string | null {
  const t = text.trim()
  const direct = standbyWake(t, false)
  if (direct !== null || !foreground) return direct
  const words = t.split(/\s+/)
  for (let k = 1; k <= Math.min(LEAD_WORDS, words.length - 1); k++) {
    const rest = standbyWake(words.slice(k).join(' '), false)
    if (rest !== null) return rest
  }
  return null
}

/** Pieces that start where something loud begins after a quiet stretch (at most `max`, each `maxS` long). */
export function foregroundPieces(pcm16k: Float32Array, max = MAX_WAKE_PIECES, maxS = FG_PIECE_S): [number, number][] {
  const e = frameLevels(pcm16k)
  const sorted = Array.from(e).sort((a, b) => a - b)
  const bar = (sorted[Math.floor(e.length * 0.9)] || 1e-4) * 0.4
  const out: [number, number][] = []
  let below = 15
  for (let f = 0; f < e.length && out.length < max; f++) {
    if (e[f] >= bar) {
      if (below >= 15) {
        const start = Math.max(0, f - 8) * 320
        out.push([start, Math.min(pcm16k.length, start + maxS * SR)])
      }
      below = 0
    } else below++
  }
  return out
}

const percentile = (a: Float32Array, q: number) => Array.from(a).sort((x, y) => x - y)[Math.floor(a.length * q)] ?? 0

/** Does this piece begin at a burst well above the recording's own level? */
function isForeground(whole: Float32Array, piece: Float32Array): boolean {
  return percentile(frameLevels(piece), 0.9) >= FG_OVER_MEDIAN * percentile(frameLevels(whole), 0.5)
}

export type WakeScan = {
  matched: boolean
  /** The words after the phrase (what the transcript says after it); '' for the phrase alone. */
  trailing: string
  /** The text the match was read from, for the rest of the pipeline. */
  text: string
  failed?: string
  /** Pieces transcribed, and pieces there were to transcribe. */
  scanned: number
  pieces: number
  /** Which piece matched (0-based), or -1. */
  at: number
  /** Any piece returned words. */
  anyWords: boolean
  /** Stopped before the last piece because the caller said so. */
  stopped: boolean
}

/**
 * Search a standby recording for "Hey/Hi Jarvis". A recording of four seconds
 * of speech or less is transcribed once, whole. A longer one is searched in its
 * first four seconds and in pieces that start at a foreground onset; the phrase
 * has to open a piece. On a match the recording from that piece's start is
 * transcribed for the words after the phrase. `shouldStop` is asked before each
 * transcription, so a stand-down starts no further work.
 */
export async function scanForWake(pcm16k: Float32Array, transcribe: PieceTranscriber, shouldStop: () => boolean): Promise<WakeScan> {
  const head = focusHead(pcm16k, WAKE_HEAD_S)
  const base: WakeScan = { matched: false, trailing: '', text: '', scanned: 0, pieces: 1, at: -1, anyWords: false, stopped: false }
  if (head.whole) return scanPieces(pcm16k, [[0, pcm16k.length]], [false], transcribe, shouldStop, base, false)
  const focus = speechFocus(pcm16k).pcm
  const fg = foregroundPieces(focus).filter(([s]) => s >= WAKE_HEAD_S * SR)
  const ranges: [number, number][] = [[0, WAKE_HEAD_S * SR], ...fg].slice(0, MAX_WAKE_PIECES) as [number, number][]
  const flags = ranges.map(([s, e], i) => i > 0 && isForeground(focus, focus.subarray(s, e)))
  return scanPieces(focus, ranges, flags, transcribe, shouldStop, { ...base, pieces: ranges.length }, true)
}

async function scanPieces(
  pcm: Float32Array,
  ranges: [number, number][],
  fg: boolean[],
  transcribe: PieceTranscriber,
  shouldStop: () => boolean,
  scan: WakeScan,
  mayExtend: boolean,
): Promise<WakeScan> {
  for (let i = 0; i < ranges.length; i++) {
    if (shouldStop()) return { ...scan, stopped: true }
    const [s, e] = ranges[i]
    const r = await transcribe(pcm.subarray(s, e))
    if ('failed' in r) return { ...scan, failed: r.failed }
    scan = { ...scan, scanned: scan.scanned + 1, anyWords: scan.anyWords || r.text.trim() !== '' }
    const hit = wakeIn(r.text, fg[i])
    if (hit === null) continue
    if (!mayExtend || e >= pcm.length) return { ...scan, matched: true, trailing: hit, text: r.text.trim(), at: i }
    if (shouldStop()) return { ...scan, stopped: true }
    const full = await transcribe(pcm.subarray(s))
    if ('failed' in full) return { ...scan, matched: true, trailing: hit, text: r.text.trim(), at: i }
    return { ...scan, matched: true, trailing: wakeIn(full.text, fg[i]) ?? hit, text: full.text.trim(), at: i }
  }
  return scan
}

export type SplitRetry = { text: string; pieces: number; words: number; failed?: string; stopped: boolean }

/** At most this many pieces are retried: a 20 s recording in pieces of 8 s is three. */
const MAX_RETRY_PIECES = 6

/** The words of a recording transcribed piece by piece, cut at its pauses. */
export async function retryInPieces(pcm16k: Float32Array, transcribe: PieceTranscriber, shouldStop: () => boolean): Promise<SplitRetry> {
  const ranges = splitAtPauses(pcm16k, 8, 3).slice(0, MAX_RETRY_PIECES)
  const texts: string[] = []
  for (const [s, e] of ranges) {
    if (shouldStop()) return { text: texts.join(' '), pieces: ranges.length, words: countWords(texts.join(' ')), stopped: true }
    const r = await transcribe(pcm16k.subarray(s, e))
    if ('failed' in r) return { text: texts.join(' '), pieces: ranges.length, words: countWords(texts.join(' ')), failed: r.failed, stopped: false }
    if (r.text.trim()) texts.push(r.text.trim())
  }
  const text = texts.join(' ')
  return { text, pieces: ranges.length, words: countWords(text), stopped: false }
}

const countWords = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

/** A recording that came back empty is prepared again: levelled to this peak (a very hot or faint capture), and padded with this much quiet either side. */
export const RETRY_PEAK = 0.5
export const RETRY_PAD_S = 0.5
const RETRY_MAX_GAIN = 8
const RETRY_MIN_GAIN = 0.25

/** The whole recording, untrimmed, levelled and padded: a different preparation from the first try. */
export function prepareForRetry(pcm16k: Float32Array): Float32Array {
  let peak = 0
  for (let i = 0; i < pcm16k.length; i++) if (Number.isFinite(pcm16k[i])) peak = Math.max(peak, Math.abs(pcm16k[i]))
  const gain = peak > 1e-4 ? Math.min(RETRY_MAX_GAIN, Math.max(RETRY_MIN_GAIN, RETRY_PEAK / peak)) : 1
  const pad = Math.round(RETRY_PAD_S * SR)
  const out = new Float32Array(pcm16k.length + 2 * pad)
  for (let i = 0; i < pcm16k.length; i++) {
    const sample = pcm16k[i]
    out[pad + i] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample * gain)) : 0
  }
  return out
}

/** One more try at a short empty command recording, in the prepared form. At most one transcription. */
export async function retryPrepared(pcm16k: Float32Array, transcribe: PieceTranscriber, shouldStop: () => boolean): Promise<{ text: string; words: number; stopped: boolean }> {
  if (shouldStop()) return { text: '', words: 0, stopped: true }
  const r = await transcribe(prepareForRetry(pcm16k))
  const text = 'text' in r ? r.text.trim() : ''
  return { text, words: countWords(text), stopped: false }
}
