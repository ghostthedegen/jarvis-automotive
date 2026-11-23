import { platePartial } from './garage/plate'

/**
 * Deciding when the user has finished speaking.
 *
 * Pure logic, no microphone and no DOM, so it can be tested on its own: the
 * voice loop in voice.ts hands transcripts in, and this decides when they add
 * up to a whole turn. Both speech engines share it.
 *
 * Why this exists.
 *
 * A speech engine ends a *segment* after a short quiet gap, and that gap is a
 * fact about the room, not about the sentence. "What's the weather in — "
 * *pause* " — London" is two segments, and treating each one as a turn asks
 * the model a truncated question and then a bare noun. People pause to think
 * of a word, mid-list, before the important part. So the segment is not the
 * turn: transcripts accumulate here, and the turn fires only once the room has
 * been quiet for long enough *for what has been said so far* — a short wait
 * after a finished-looking sentence, a longer one after "…and the".
 *
 * The waits are measured in real silence (how long since the user last made a
 * sound), not from when a transcript happened to arrive. Each engine reaches
 * this point at a different lag after the voice stopped, and timing from the
 * transcript would make the same setting mean something different per engine.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type InputMode =
  /** Send automatically once the user has gone quiet. */
  | 'auto'
  /** Push-to-talk: hold everything until the user presses Finish. */
  | 'push'

export type EndpointSettings = {
  inputMode: InputMode
  /** Silence after a finished-looking sentence before it is sent. */
  endSilenceMs: number
  /** Silence after a plainly unfinished one ("…in the") before it is sent anyway. */
  continueSilenceMs: number
}

/**
 * Defaults. The end wait is roughly what the old pipeline produced for an
 * ordinary question (a fixed segment gap plus a short settle), so a normal
 * question is no slower than before; the continue wait is longer than the old
 * one because that is the case where cutting someone off is the failure.
 */
export const ENDPOINT_DEFAULTS: EndpointSettings = {
  inputMode: 'auto',
  endSilenceMs: 1200,
  continueSilenceMs: 3000,
}

export const ENDPOINT_LIMITS = {
  endSilenceMs: { min: 500, max: 4000, step: 100 },
  continueSilenceMs: { min: 1000, max: 8000, step: 250 },
} as const

const clamp = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback

/**
 * Coerce anything — a stale localStorage blob, a half-filled patch — into valid
 * settings. The continue wait is never shorter than the end wait: an
 * unfinished sentence being sent *sooner* than a finished one is never wanted.
 */
export function normaliseSettings(raw: unknown): EndpointSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const L = ENDPOINT_LIMITS
  const D = ENDPOINT_DEFAULTS
  const endSilenceMs = clamp(r.endSilenceMs, L.endSilenceMs.min, L.endSilenceMs.max, D.endSilenceMs)
  const continueSilenceMs = Math.max(
    endSilenceMs,
    clamp(r.continueSilenceMs, L.continueSilenceMs.min, L.continueSilenceMs.max, D.continueSilenceMs),
  )
  return {
    inputMode: r.inputMode === 'push' ? 'push' : 'auto',
    endSilenceMs,
    continueSilenceMs,
  }
}

// ---------------------------------------------------------------------------
// Wake word
// ---------------------------------------------------------------------------

/**
 * The wake phrase: "Hey Jarvis" or "Hi Jarvis".
 *
 * A product rule. A workshop is full of talk, and his name on its own turns up
 * in it — "ask Jarvis", "Jarvis said" — so the bare name wakes him only when
 * that is explicitly switched on (`wakePattern(true)`, VITE_WAKE_BARE_NAME).
 * The greeting is what makes it an address rather than a mention. The negative
 * lookahead keeps possessives ("Jarvis's job", with either apostrophe a
 * recogniser might return) from waking him.
 *
 * The name alternates are not padding. "Jarvis" is not in a general dictation
 * model's high-frequency vocabulary, and Chrome routinely returns Travis,
 * Jervis, Jarvys or Java's for a perfectly clear utterance — every one of which
 * used to be silently discarded, so the wake word "just didn't work" with no
 * indication why. They still need the greeting in front of them.
 */
const NAME = String.raw`(?:jarvis|jarvys|jervis|travis|jarviss|java['’]s|jarv)\b(?!['’]s)`

/**
 * How the on-device recogniser most often writes "Jarvis" after "Hi", measured
 * through the real microphone: "Hi job is". Only ever taken straight after the
 * greeting — "the job is done" must never wake him.
 */
const MISHEARD = String.raw`job[\s-]?is\b`

export function wakePattern(allowBareName: boolean): RegExp {
  return allowBareName
    ? new RegExp(String.raw`\b(?:hey|hi)?[\s,.!-]*${NAME}|\b(?:hey|hi)\b[\s,.!-]*${MISHEARD}`, 'i')
    : new RegExp(String.raw`\b(?:hey|hi)\b[\s,.!-]*(?:${NAME}|${MISHEARD})`, 'i')
}

export const WAKE = wakePattern(false)

/**
 * The wake phrase as standby accepts it from a transcribed segment (the
 * desktop app's on-device recogniser, or Scribe).
 *
 * Standing by, every sound the detector lets through is transcribed — talk
 * across the workshop, the radio, a compressor — and the recogniser always
 * writes *something*. Matching the phrase anywhere in that, with every
 * spelling the browser engine needs, woke him for "...tell Travis..." and
 * for a sentence that merely mentioned the phrase. So here, unlike WAKE:
 *   - the phrase must open what was heard: someone calling him starts with
 *     it (one lead-in word — "um", "oh", "so", "okay", "well" — is allowed);
 *   - his name must be a clear "Jarvis". Not "Travis" or "Harvey", which are
 *     people in a workshop, not a half-heard "Jarv", and not "Java's". The
 *     one mishearing kept is "Hi job is", measured as how the on-device
 *     recogniser writes a clearly spoken "Hi Jarvis" (see MISHEARD).
 * Returns what followed the phrase ('' for the phrase alone), or null.
 */
// The name ends the word: not "Jarvis's", "Jarvis' car" (any apostrophe), "Jarvisson" or "Jarvis-sounding".
const STANDBY_NAME = String.raw`(?:jarvis|jarvys|jervis|jarviss)(?![\p{L}\p{N}_'’ʼ-])`
const STANDBY_LEAD = String.raw`^[\s"“”'‘’«(\[,.!?…—–-]*(?:(?:um+|uh+|erm?|ah+|oh|so|well|okay|ok|right)[\s,.!?…—–-]+)?`
const GREETING = String.raw`(?:hey|hi)\b[\s,.!…—–-]*`
const STANDBY_WAKE = new RegExp(String.raw`${STANDBY_LEAD}${GREETING}(?:${STANDBY_NAME}|${MISHEARD})`, 'iu')
const STANDBY_WAKE_BARE = new RegExp(String.raw`${STANDBY_LEAD}(?:${GREETING}(?:${STANDBY_NAME}|${MISHEARD})|${STANDBY_NAME})`, 'iu')

export function standbyWake(text: string, allowBareName = false): string | null {
  const m = (allowBareName ? STANDBY_WAKE_BARE : STANDBY_WAKE).exec(text)
  if (!m) return null
  return text
    .slice(m[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim()
}

/** Everything after the wake phrase, which is usually the actual command. */
export function afterWake(text: string, pattern: RegExp = WAKE): string {
  const m = pattern.exec(text)
  if (!m) return ''
  return text
    .slice(m.index + m[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim()
}

/**
 * The one phrase that may cut him off while he is speaking.
 *
 * A product rule, not a heuristic: "Hi Jarvis" exactly. Not "Hey Jarvis", not
 * his name alone, not any of WAKE's mishearings, not "stop" — while he talks,
 * the microphone is mostly hearing *him*, and every looser rule was a way for
 * his own playback, or a stray word in the room, to end the answer. The
 * possessive lookahead matches WAKE's.
 */
export const INTERRUPT = /\bhi\b[\s,.!-]*\bjarvis\b(?!['’]s)/i

const squash = (s: string) =>
  s.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Is `heard` the user saying the interrupt phrase over him?
 *
 * Refused when what he is saying contains the phrase himself — then the match
 * is just as likely to be the microphone hearing the speakers.
 */
export function isInterrupt(heard: string, spoken = ''): boolean {
  if (!INTERRUPT.test(heard)) return false
  return !INTERRUPT.test(squash(spoken))
}

/** Everything after the interrupt phrase — the start of the next question. */
export function afterInterrupt(text: string): string {
  const m = INTERRUPT.exec(text)
  if (!m) return ''
  return text
    .slice(m.index + m[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim()
}

/**
 * Short commands that count as complete on their own (see looksUnfinished),
 * and that the echo filter never discards in command mode.
 *
 * They no longer interrupt him: only INTERRUPT does that.
 */
export const OVERRIDE =
  /\b(stop|wait|jarvis|cancel|enough|quiet|hold on|shut up|never ?mind|forget it|no)\b/i

// ---------------------------------------------------------------------------
// Does it look finished?
// ---------------------------------------------------------------------------

/**
 * Ending on one of these means the sentence is not over, whatever the silence
 * says. Function words only: they are closed-class, so the list is complete in
 * a way a content-word list could never be, and none of them is a plausible
 * last word of a real request.
 */
const CONTINUES =
  /^(and|or|but|so|because|since|if|when|while|that|which|who|whose|to|of|in|on|at|by|for|with|from|about|into|onto|over|under|between|through|the|a|an|my|your|his|her|its|our|their|is|are|was|were|be|been|do|does|did|have|has|had|can|could|would|should|will|shall|might|must|like|than|then|as|very|really|just|some|any|all|both|either|neither|um|uh|er|erm)$/i

/** Trailing punctuation a transcriber emits mid-thought, ellipses included. */
const TRAILS = /(?:[,;:–—-]|\.\.\.|…)$/

/**
 * "…number plate", "…registration is G K five three": a plate still being
 * read out. People read plates slowly, a group or a letter at a time, and a
 * pause between "GK53" and "UJL" used to send half a registration.
 */
const PLATE_TAIL = /\b(?:(?:number|licen[cs]e)\s+plate|numberplate|plate|registration(?:\s+number)?|reg(?:\s+number)?)(?:\s+(?:is|of))?\s*([^.?!]*)\.?$/i

/**
 * Does this read as a complete request?
 *
 * Note what is *not* here any more: a trailing full stop or question mark used
 * to mean "send now, no wait at all". ElevenLabs Scribe punctuates every
 * segment it is given as though it were a whole sentence, so "What's the
 * weather in London." arrived with a full stop while the speaker was drawing
 * breath for "and Paris", and was sent on the spot. Punctuation from a
 * transcriber is a guess about the audio it saw, not the speaker saying they
 * are done.
 */
export function looksUnfinished(text: string): boolean {
  const t = text.trim()
  if (!t) return true
  if (TRAILS.test(t)) return true
  const plate = PLATE_TAIL.exec(t)
  if (plate && platePartial(plate[1])) return true
  const words = t.split(/\s+/).filter(Boolean)
  const last = words[words.length - 1].replace(/[.!?,;:"'”’)]+$/, '')
  if (CONTINUES.test(last)) return true
  // One or two words is usually the start of something, not the whole of it —
  // except for the short commands that genuinely are complete.
  if (words.length <= 2 && !OVERRIDE.test(t)) return true
  return false
}

/** How much silence this text needs before it is sent. */
export function silenceNeeded(text: string, s: EndpointSettings): number {
  return looksUnfinished(text) ? s.continueSilenceMs : s.endSilenceMs
}

// ---------------------------------------------------------------------------
// The assembler
// ---------------------------------------------------------------------------

/**
 * While the user is audibly talking, nothing is decided — but a detector that
 * reported speech and then never reported the end of it must not hold a turn
 * for ever. Longer than the longest segment either engine produces.
 */
const ACTIVE_CEILING_MS = 30000

export type Assembler = {
  /**
   * Add a transcript. `active` is true if the user is audibly still going;
   * `quietForMs` is how long they have been silent if not.
   */
  feed: (text: string, at: { active: boolean; quietForMs: number }) => void
  /** The user has started making sound again: hold whatever is pending, for at most `maxMs` (default: ACTIVE_CEILING_MS). */
  activity: (maxMs?: number) => void
  /** The user stopped and nothing new was transcribed (a cough, an echo). */
  settle: (quietForMs: number) => void
  /** Send whatever is held right now, if anything. */
  flush: () => void
  /** Throw away whatever is held — used when he stands down. */
  cancel: () => void
  held: () => string
}

export function makeAssembler(h: {
  emit: (text: string) => void
  partial: (text: string) => void
  settings: () => EndpointSettings
  /** Diagnostics: what is held, and how long the last decision chose to wait. */
  note?: (held: string, waitMs: number) => void
}): Assembler {
  let held = ''
  let timer: ReturnType<typeof setTimeout> | null = null

  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const fire = () => {
    clear()
    const text = held.trim()
    held = ''
    h.note?.('', 0)
    if (text) h.emit(text)
  }

  const decide = (quietForMs: number) => {
    clear()
    if (!held) return
    const s = h.settings()
    // Push-to-talk: the user says when they are done, nothing else does.
    if (s.inputMode === 'push') {
      h.note?.(held, -1)
      return
    }
    const wait = Math.max(0, silenceNeeded(held, s) - Math.max(0, quietForMs))
    h.note?.(held, wait)
    if (wait === 0) fire()
    else timer = setTimeout(fire, wait)
  }

  const hold = (maxMs = ACTIVE_CEILING_MS) => {
    clear()
    if (!held || h.settings().inputMode === 'push') return
    timer = setTimeout(fire, Math.min(maxMs, ACTIVE_CEILING_MS))
  }

  return {
    feed(text, at) {
      if (!text.trim()) {
        if (!at.active) decide(at.quietForMs)
        return
      }
      held = `${held} ${text}`.replace(/\s+/g, ' ').trim()
      // The caption shows the whole thought as it assembles, not just the
      // fragment that happened to arrive last.
      h.partial(held)
      // Already talking again. Decide nothing now — the next transcript is
      // part of this same sentence and will bring more of it.
      if (at.active) hold()
      else decide(at.quietForMs)
    },
    activity: hold,
    settle: decide,
    flush: fire,
    cancel() {
      clear()
      held = ''
      h.note?.('', 0)
    },
    held: () => held,
  }
}
