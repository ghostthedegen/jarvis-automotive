import { momentOf } from './address'

/**
 * Voice 3B's delivery: how fast each piece is said and how long the pause
 * before it is. The same numbers as the approved listening test
 * (voice-lab, phase 2b, style 4), so what was approved is what JARVIS says.
 *
 * The voice engine generates a piece at the pace asked for here, and the
 * speech queue (tts.ts) waits the pause before playing it. Nothing here
 * changes the words.
 */

export type Mode = 'ack' | 'progress' | 'result' | 'key' | 'offer' | 'warning' | 'conversation' | 'explain'

/** Kokoro's speed per mode: quick acknowledgements, steadier results, a warning at an even pace. */
export const SPEED: Record<Mode, number> = {
  ack: 1.16,
  progress: 1.12,
  result: 1.06,
  key: 1.05,
  offer: 1.09,
  warning: 1.0,
  conversation: 1.12,
  explain: 1.1,
}

/** Pauses before a sentence, in milliseconds. */
export const PAUSE = {
  /** After "Checking." and the like. */
  afterAck: 240,
  /** Between two progress lines. */
  progress: 400,
  /** Before the key point or a result line that sums things up. */
  key: 550,
  /** Before a warning, and between its sentences. */
  warning: 450,
  /** Between ordinary sentences. */
  sentence: 360,
  /** Before a new paragraph. */
  section: 450,
  /** Between the pieces of one long sentence, where it was split at a comma or a clause. */
  comma: 200,
} as const

/** Pauses vary a little, as a person's do; never by more than this. */
export const PAUSE_JITTER_MS = 40

const ACK = /^(?:on it|checking|right(?: away)?|one moment|just a moment|give me a (?:moment|second)|working on it|let me (?:check|look|see)|looking(?: now)?|okay|ok|sure|of course|certainly|understood|got it|right then)\b/i
const PROGRESS = /^(?:i['’]m |i am |still |now )?(?:checking|comparing|looking|pulling|reading|searching|scanning|working|going through|running)\b/i
const KEY = /^(?:so,|first,|the (?:main|key|real) (?:issue|thing|problem|point)\b)|\bneeds? (?:your )?attention\b/i
const CAUTION = /^(?:caution\b|be careful\b|mind\b)/i
/** Readings, codes and other results: a number with a unit, or a fault code read out. */
const RESULT = /\b(?:volts?|percent|rpm|psi|bar|kilometres?|miles|millimetres?|degrees|amps?|ohms?|fault code|code [a-z] |registration)\b/i
/** Short instructions that follow a warning keep its pace: "Leave it switched off." */
const FOLLOW_ON = /^(?:then\b|and\b|keep\b|leave\b|let\b|switch\b|turn\b|park\b|call\b|wait\b|get\b)/i

export type Context = {
  /** Spoken ahead of the answer by say(): an acknowledgement. */
  filler?: boolean
  /** This sentence's position in the reply, 0 for the first. */
  index: number
  /** The mode of the sentence before in this reply. */
  previous?: Mode
}

/** What kind of sentence this is, for its pace and the pause before it. */
export function modeOf(sentence: string, ctx: Context): Mode {
  const t = sentence.trim()
  if (ctx.filler) return 'ack'
  if (momentOf(t) === 'warning' || CAUTION.test(t)) return 'warning'
  if (ctx.previous === 'warning' && t.length <= 60 && FOLLOW_ON.test(t)) return 'warning'
  if (/\?\s*["'”’)]?$/.test(t)) return 'offer'
  if (ACK.test(t) && t.length <= 40) return 'ack'
  if (PROGRESS.test(t)) return 'progress'
  if (KEY.test(t)) return 'key'
  if (momentOf(t) === 'completion' || RESULT.test(t)) return 'result'
  if (ctx.index >= 3) return 'explain'
  return 'conversation'
}

/** The pace for the k-th piece a speaker says: alternately a touch quicker and slower, as in the test. */
export function speedFor(mode: Mode, k: number): number {
  const s = SPEED[mode] + (k % 2 ? -0.015 : 0.0075)
  return Math.round(s * 10000) / 10000
}

/** The pause before a sentence, before jitter. */
export function pauseBefore(mode: Mode, ctx: Context & { section?: boolean }): number {
  if (ctx.index === 0 && !ctx.previous) return 0
  if (ctx.previous === 'ack') return mode === 'warning' ? PAUSE.warning : PAUSE.afterAck
  if (mode === 'warning') return PAUSE.warning
  if (mode === 'key') return PAUSE.key
  if (ctx.section) return PAUSE.section
  if (mode === 'progress' && ctx.previous === 'progress') return PAUSE.progress
  return PAUSE.sentence
}

/** The test's jitter, by the pause's position: unchanged, a little longer, a little shorter. */
export function jitter(ms: number, i: number): number {
  if (!ms) return 0
  const j = PAUSE_JITTER_MS
  return Math.max(0, ms + (i % 3 === 1 ? j : i % 3 === 2 ? -j / 2 : 0))
}

/**
 * Words Voice 3B mispronounces as written, respelled for the model only: the
 * screen, the echo check and the Windows voice keep the real spelling.
 * Each was checked with Whisper on the engine's own output.
 */
const RESPELL: Array<[RegExp, string]> = [
  // Kokoro reads "Peugeot" as "Puget"; "Pur-zhoh" came back as Peugeot in every take.
  [/\bPeugeots\b/g, 'Pur-zhohs'],
  [/\bPeugeot\b/gi, 'Pur-zhoh'],
]

export function forVoice(text: string): string {
  return RESPELL.reduce((t, [from, to]) => t.replace(from, to), text)
}
