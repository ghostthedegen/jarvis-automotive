/**
 * Who is still speaking, without knowing who anyone is. Voice ID no longer
 * judges a recording, so a turn is timed from the last recording that went
 * into it, and other sound (a television) holds it open only while it is about
 * as loud as that speech was. Numbers only; nothing here sees audio or words.
 */

/** A recording this soon after the turn's speech ended may be the same speaker going on (or the user's own mid-sentence pause, if that is longer). */
export const CONT_GAP_MS = 3500
/** ...if it is at least this fraction of the speech's own level (about 9 dB below it). */
export const CONT_LEVEL = 0.35
/** A segment still open after this long is not taken as the speaker resuming. */
export const CONT_OPEN_MS = 4000
/** Past the gap and this long, nothing holds the turn: it is sent. */
export const TURN_BACKSTOP_MS = 3000
/** Speech quieter than this does not set the reference level. */
const MIN_REF = 0.02

export type WindowKind = 'await' | 'follow-up'

export type TurnClock = {
  /** The speech of a recording that went into the turn ended at `endAt` with 90th-percentile level `p90`. */
  note: (endAt: number, p90: number | undefined, kind?: WindowKind) => void
  /** The turn was delivered or thrown away. The conversation's reference level stays. */
  reset: () => void
  /** The conversation ended (listening stood down, or a new one began). */
  endConversation: () => void
  /** 0 when no turn is being assembled. */
  endAt: () => number
  /** The level a follow-up is compared with (the conversation's first command). */
  conversationRef: () => number
  /** Is the turn timed by its own speech (a reference level is known)? */
  known: () => boolean
  quietMs: (now: number) => number
  /** Could a recording that opened at `openedAt` with this level be the speaker going on? */
  mayContinue: (openedAt: number, p90: number | undefined, gapMs?: number) => boolean
  /** The segment open now (age, peak level) could be the speaker resuming. */
  resuming: (now: number, speakingMs: number, segPeak: number, gapMs?: number) => boolean
}

export function createTurnClock(): TurnClock {
  let endAt = 0
  let ref = 0
  let conv = 0
  const known = () => endAt > 0 && ref > 0
  return {
    note(at, p90, kind) {
      endAt = at
      if (p90 !== undefined && p90 >= MIN_REF) {
        ref = Math.max(ref, p90)
        if (kind !== 'follow-up' || conv === 0) conv = Math.max(conv, p90)
      }
    },
    reset() {
      endAt = 0
      ref = 0
    },
    endConversation() {
      endAt = 0
      ref = 0
      conv = 0
    },
    endAt: () => endAt,
    conversationRef: () => conv,
    known,
    quietMs: (now) => Math.max(0, now - endAt),
    mayContinue(openedAt, p90, gapMs = CONT_GAP_MS) {
      if (!known() || p90 === undefined) return true
      return openedAt - endAt < gapMs && p90 >= CONT_LEVEL * ref
    },
    resuming(now, speakingMs, segPeak, gapMs = CONT_GAP_MS) {
      if (!known()) return true
      return speakingMs < CONT_OPEN_MS && now - endAt < gapMs && segPeak >= CONT_LEVEL * ref
    },
  }
}

/** Is a recording after an answer loud enough to be the user, not the room? */
const FOLLOW_UP_MIN_P90 = 0.04
const FOLLOW_UP_OF_FIRST = 0.5
const FOLLOW_UP_OVER_BED = 3
/** A follow-up is a sentence, not a long run of sound. */
const FOLLOW_UP_MAX_MS = 15000

export type FollowUpCase = {
  p90: number | undefined
  /** The 90th-percentile level of the command that opened this conversation; 0 if unknown. */
  conversationRef: number
  bed: number
  closeReason: string
  captureMs: number
}

/** The follow-up window's level gate, before anything is transcribed. No stats: nothing to judge. */
export function followUpAccepts(c: FollowUpCase): boolean {
  if (c.p90 === undefined) return false
  if (c.closeReason !== 'silence' || c.captureMs > FOLLOW_UP_MAX_MS) return false
  return c.p90 >= Math.max(FOLLOW_UP_MIN_P90, FOLLOW_UP_OF_FIRST * c.conversationRef, FOLLOW_UP_OVER_BED * c.bed)
}

/** Follow-up words: at least two, or it is not a sentence. */
export const FOLLOW_UP_MIN_WORDS = 2

/** One word in a follow-up: louder than a sentence needs to be, short, closed by silence. */
const ONE_WORD_MIN_P90 = 0.08
const ONE_WORD_OF_FIRST = 0.7
const ONE_WORD_OVER_BED = 5
const ONE_WORD_MAX_MS = 4000
const FILLERS = new Set(['um', 'uh', 'umm', 'uhh', 'hmm', 'hm', 'mm', 'mmm', 'er', 'erm', 'ah', 'oh', 'huh', 'jarvis', 'hey', 'hi'])

/** May a single recognised word stand as a follow-up? Never a filler or the bare name, and only on stronger evidence of deliberate speech. */
export function oneWordFollowUpOk(word: string, c: FollowUpCase): boolean {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!w || FILLERS.has(w)) return false
  if (c.p90 === undefined || c.closeReason !== 'silence' || c.captureMs > ONE_WORD_MAX_MS) return false
  return followUpAccepts(c) && c.p90 >= Math.max(ONE_WORD_MIN_P90, ONE_WORD_OF_FIRST * c.conversationRef, ONE_WORD_OVER_BED * c.bed)
}
