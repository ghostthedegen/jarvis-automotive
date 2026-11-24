import type { CloseReason } from './vad'

/**
 * Diagnostics and small decisions for the voice loop, kept out of voice.ts.
 * Everything here deals in counts, durations and state words. Never a
 * transcript, a word, audio, or anything that identifies a person or device.
 */

/** What one recording went through, for its single log line. */
export type RecDiag = {
  rec: number
  mode: string
  guarded: boolean
  captureS: number
  preRollMs: number
  closeReason: CloseReason | 'unknown'
  level: { median: number; p90: number; floor: number; bed: number } | null
  /** Milliseconds between the recording closing and its transcription starting. */
  queuedMs: number
  voice: { verdict: string; score: number | null; voicedS: number; ms: number } | null
  focus: { speechS: number; regions: number; sentS: number } | null
  stt: { rawWords: number; cleanup: string; words: number; ms: number } | null
  wakeHeadOnly: boolean
  window: string
  /** Wake search: pieces transcribed / pieces there were, and which matched. */
  wake: { scanned: number; pieces: number; at: number } | null
  retrySplit: { pieces: number; words: number } | null
  learn: string
  /** A short code, never free text. */
  outcome: string
}

export function newRecDiag(rec: number, mode: string, guarded: boolean): RecDiag {
  return { rec, mode, guarded, captureS: 0, preRollMs: 0, closeReason: 'unknown', level: null, queuedMs: 0, voice: null, focus: null, stt: null, wakeHeadOnly: false, window: 'standby', wake: null, retrySplit: null, learn: 'no:na', outcome: 'dropped:other' }
}

const n = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : 'na')

const wakeText = (r: RecDiag) => (r.wake ? (r.wake.at >= 0 ? `matched@piece ${r.wake.at + 1} (scanned ${r.wake.scanned}/${r.wake.pieces})` : `none (scanned ${r.wake.scanned}/${r.wake.pieces})`) : 'na')

/** The one line per recording. Numbers and state words only. */
export function recLine(r: RecDiag): string {
  const lv = r.level ? `level median ${n(r.level.median, 3)} p90 ${n(r.level.p90, 3)} floor ${n(r.level.floor, 4)} bed ${n(r.level.bed, 3)}` : 'level na'
  const speech = r.focus ? `speech ${n(r.focus.speechS, 1)}s in ${r.focus.regions} regions, sent ${n(r.focus.sentS, 1)}s` : 'speech na'
  const vid = r.voice ? `${r.voice.verdict} score ${r.voice.score === null ? 'none' : n(r.voice.score, 2)} on ${n(r.voice.voicedS, 1)}s voiced (${Math.round(r.voice.ms)}ms)` : 'skipped'
  const stt = r.stt ? `${r.stt.words} words (raw ${r.stt.rawWords}, cleanup ${r.stt.cleanup}) (${Math.round(r.stt.ms)}ms)` : 'none'
  return (
    `rec ${r.rec} [${r.mode}${r.guarded ? ', guarded' : ''}]: capture ${n(r.captureS, 1)}s (pre-roll ${n(r.preRollMs / 1000, 2)}s, close=${r.closeReason}), ` +
    `${speech}, ${lv}, queued ${Math.round(r.queuedMs)}ms, voiceId=${vid}, stt=${stt}${r.wakeHeadOnly ? ' (head only)' : ''}, window=${r.window}, wake=${wakeText(r)}, retrySplit=${r.retrySplit ? `${r.retrySplit.pieces}/${r.retrySplit.words}` : 'no'}, learn=${r.learn}, outcome=${r.outcome}`
  )
}

/** A recording this long, or one cut at a cap, is sustained sound rather than a word. */
const LONG_CAPTURE_MS = 6000
/** A level this loud at the 90th percentile is foreground speech, never background. */
/**
 * Real-microphone numbers (round-2 build): television-held recordings closed at a
 * cap with p90 0.017-0.052, steady (p90 about 1.3-2x the median). The owner's own
 * speech ran p90 0.076-0.258, and a silence-closed 9 s try at waking read median
 * 0.097 p90 0.138. So: ceiling 0.08 (the detector's own bed cap), steadiness
 * p90 <= 2.5x median, and only a recording sustained sound held open to a cap.
 */
const NEVER_BACKGROUND_P90 = 0.08
const STEADY_P90_OVER_MEDIAN = 2.5
/** After a wake, Space or the microphone button, nothing is learned for this long. */
export const DELIBERATE_QUIET_MS = 20000

export type LearnCase = {
  /** The mode the recording was captured and judged in. */
  mode: string
  guarded: boolean
  pushToTalk: boolean
  /** In command mode: the window it fell in, and whether the follow-up gate turned it away. */
  window?: 'await' | 'follow-up'
  rejectedByGate: boolean
  captureMs: number
  closeReason: CloseReason | 'unknown'
  p90?: number
  median?: number
  /** A wake phrase was found in it, or it may hold one that was not searched. */
  wakeSeen: boolean
  /** Milliseconds since the mode was last 'command' (a wake, Space or the microphone). */
  sinceDeliberateMs: number
}

/**
 * May this recording teach the detector that its sound is background?
 * Only sustained sound (6 s or more, or cut at a cap) that nobody addressed
 * JARVIS with: standby with no wake phrase in it, or a follow-up the level gate
 * turned away. Never the window a Space, microphone or wake just opened, never
 * the 20 s after one, never short sound, never a recording with the phrase.
 */
export function mayLearnBackground(c: LearnCase): { learn: boolean; why: string } {
  const no = (why: string) => ({ learn: false, why })
  if (c.guarded) return no('guarded')
  if (c.pushToTalk) return no('push-to-talk')
  if (c.captureMs < LONG_CAPTURE_MS && c.closeReason !== 'soft-cap' && c.closeReason !== 'hard-cap') return no('short')
  if (c.wakeSeen) return no('wake-seen')
  if (c.sinceDeliberateMs < DELIBERATE_QUIET_MS) return no('deliberate')
  if (c.closeReason !== 'soft-cap' && c.closeReason !== 'hard-cap') return no('not-held')
  if (c.p90 === undefined || c.median === undefined) return no('no-stats')
  if (c.p90 >= NEVER_BACKGROUND_P90) return no('level')
  if (c.p90 > STEADY_P90_OVER_MEDIAN * c.median) return no('bursty')
  if (c.mode === 'command' && !(c.window === 'follow-up' && c.rejectedByGate)) return no('deliberate')
  return { learn: true, why: 'yes' }
}
