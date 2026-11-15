import * as voiceEngine from './voiceEngine'
import { isListMarker, numberWords, speakable, voicePieces } from './speechText'
import { addressOnce, addresses, redactNames, stripAddress } from './address'
import { RECORDED } from './recorded'
import { forVoice, jitter, modeOf, PAUSE, pauseBefore, speedFor, type Mode } from './delivery'

/**
 * Speech output: one voice, everywhere.
 *
 * Every word JARVIS says is generated on this computer by the voice engine
 * (voiceEngine.ts, desktop/lib/voice.cjs), one British male speaker with no
 * settings. There is no cloud path. If the engine fails, the Windows British
 * voice takes over until JARVIS next starts, so screen readers and the
 * workshop are never left in silence; it is not something anyone can choose.
 *
 * Text is cut at sentence boundaries as it streams in and spoken a piece at a
 * time, so JARVIS starts talking while Claude is still writing.
 *
 * The queue is an explicit array with a single pump rather than a promise
 * chain. A chain cannot be cut: cancelling mid-sentence left the chain's tail
 * unresolved forever, which wedged the whole assistant. An array can simply be
 * emptied.
 */

type Speaker = {
  /** Feed streamed text in. Complete sentences are spoken as they appear. */
  push: (delta: string) => void
  /** Speak a phrase ahead of anything still queued. Used for filler like
   *  "Working on it, sir" while a tool runs. */
  say: (text: string) => void
  /** No more text coming — flush the remainder and resolve when audio ends. */
  end: () => Promise<void>
  /** Play a fixed recording in the speech queue, under the same rules as speech. */
  recorded: (url: string, text: string) => void
  /** Cut it off mid-sentence (barge-in). Always settles `end()`. */
  cancel: () => void
  /** 0..1 output loudness for the visualiser. */
  level: () => number
}

// ---------------------------------------------------------------------------
// What he is saying right now
// ---------------------------------------------------------------------------

let speaking = ''
let recent = ''
let recentUntil = 0

/** Recognition lags the speakers by a few hundred milliseconds, so a sentence
 *  keeps arriving at the microphone well after it has finished playing. */
const ECHO_TAIL_MS = 1800

/**
 * Why you cannot hear him.
 *
 * Published on `window.__tts`. Speech has exactly four ways to fail silently —
 * the engine never started, the OS voice errored, every line was cancelled by
 * a barge-in, or nothing was ever queued — and from outside the page they are
 * indistinguishable. This tells them apart at a glance.
 */
export const diag = {
  engine: 'jarvis' as 'jarvis' | 'windows-fallback',
  /** Utterances handed to an engine — the OS voice or an audio element. */
  spoken: 0,
  /** Of those, how many actually began producing sound. */
  started: 0,
  /** Genuine engine failures, excluding deliberate cancels. */
  failures: 0,
  /** Last SpeechSynthesis error code, e.g. 'synthesis-failed'. */
  lastError: '',
  /** Set once the OS voice has proved unusable. */
  nativeBroken: false,
  voice: '',
  lastText: '',
  /** Sentences not spoken because Voice Response is off. Shown, never queued. */
  muted: 0,
  /** Most pieces of speech ever sounding at once. Anything over 1 is a defect. */
  maxPlaying: 0,
  /** The last few pieces played, without their words: engine and timings. */
  played: [] as Array<{ engine: string; chars: number; asked: number; ready: number; pause: number; started: number; ended: number; genMs: number }>,
}

/** How many of those it remembers. */
const PLAYED_KEPT = 40

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__tts = diag
}

/** Speech playing right now, across every speaker. */
let playing = 0

/**
 * Voice Response. When it is off, every speaker drops what it is given before
 * anything is queued or generated — the answer, the fillers, the greeting —
 * so nothing plays. The text is
 * untouched; it was never this module's to keep.
 */
let voiceOutput = true

export function setVoiceOutput(on: boolean): void {
  voiceOutput = on
}

export function voiceOutputOn(): boolean {
  return voiceOutput
}

let speakingAt = 0

/** When the current sentence started, or 0 if nothing is being spoken. The
 *  voice loop uses this to refuse to interrupt him in his own first syllable. */
export function speakingSince(): number {
  return speaking ? speakingAt : 0
}

function setSpeaking(text: string) {
  if (text) {
    speaking = text
    speakingAt = Date.now()
    return
  }
  if (speaking) {
    recent = speaking
    recentUntil = Date.now() + ECHO_TAIL_MS
  }
  speaking = ''
}

/**
 * What the microphone is likely to be hearing from the speakers right now.
 *
 * The voice loop reads this to recognise itself: the mic stays open while he
 * talks, so it hears every word he says and would otherwise treat his own
 * answer as a barge-in. Includes a short tail of the previous sentence,
 * because the gap between two sentences is exactly when the echo of the first
 * one lands. See `isEcho` in voice.ts.
 */
export function speakingNow(): string {
  const tail = Date.now() < recentUntil ? recent : ''
  return `${speaking} ${tail}`.trim()
}

/**
 * Sentences being spoken across every speaker. Waiting for the model does not count.
 *
 * The phase is not enough to know he is audible: the greeting, the voice
 * audition and the audio test all speak while the phase says listening or
 * standby, and the microphone transcribed every one of them as the user.
 */
let inFlight = 0
let quietSince = 0
/**
 * Pauses being held between two pieces whose audio is ready. Voice 3B's
 * pauses run to 550 ms, longer than AUDIBLE_TAIL_MS, and he is mid-reply in
 * them: the listening loop must treat them exactly as it treated the shorter
 * gaps before, as him still talking ("Hey JARVIS" still interrupts).
 */
let holding = 0

/** Room reverb and output latency keep his last syllable at the mic briefly. */
const AUDIBLE_TAIL_MS = 400

/** Is any speech audible right now, or only just finished? */
export function audible(): boolean {
  return inFlight > 0 || holding > 0 || Date.now() - quietSince < AUDIBLE_TAIL_MS
}

// ---------------------------------------------------------------------------
// How the person is addressed
// ---------------------------------------------------------------------------

/**
 * The owner's chosen address ("Alex", or "sir" if they asked for formal) and
 * every other word that would address them. Each speaker says the chosen one
 * at most once and none of the others ever: "sir" and "boss" are taken out
 * of everything he says unless "sir" is what was chosen.
 */
let addressing = { who: '', names: [] as string[] }

export function setAddressing(who: string, names: string[]): void {
  addressing = { who, names: names.filter(Boolean) }
}

// ---------------------------------------------------------------------------
// Rhythm
// ---------------------------------------------------------------------------

/**
 * Pauses between pieces come from Voice 3B's delivery (delivery.ts): the
 * voice trims its own silence, so these are the whole pause. While one is
 * held the listening loop counts him as talking (see `holding`).
 */
/** Voice 3B pieces: the size the approved test was generated at. */
const VOICE_PIECE_CHARS = 80

/** A list item as written: "- Check the plug", "2. Check the coil". */
const LIST_ITEM = /^\s*(?:[-•*]|\d{1,2}[.)])\s+\S/
/** Items of a list read out before the rest are left on screen. */
export const LIST_SPOKEN = 3

// ---------------------------------------------------------------------------
// Sentence boundaries
// ---------------------------------------------------------------------------

/** Sentence end, allowing a closing quote or bracket — curly ones included,
 *  since models emit typographic punctuation far more often than ASCII. */
const SENTENCE_END = /([.!?]["'')\]”’]?\s)|(\n)/

/** Full stops that are not sentence ends. Cutting on these puts an audible
 *  gap inside "Mr. Stark" and reads as a stutter. */
const ABBREVIATION =
  /(?:^|\s)(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|approx|inc|ltd|co|no|vol|fig|dept|est|min|max|hr|hrs|a\.m|p\.m|u\.s|u\.k|no)\.$/i

/**
 * Nobody punctuates forever, but a model occasionally writes a long clause
 * with no terminator at all — and while it does, nothing is spoken. Past this
 * many characters, cut at the last word boundary and start talking.
 */
const MAX_UNSPOKEN = 220

// ---------------------------------------------------------------------------
// Voice selection
// ---------------------------------------------------------------------------

/**
 * The Windows voice used only when the engine has failed: the British male
 * voice, or failing that the nearest thing this PC has on board.
 */
function score(v: SpeechSynthesisVoice): number {
  const n = v.name.toLowerCase()
  let s = /en[-_]gb/i.test(v.lang) ? 25 : 5
  if (/\bgeorge\b/.test(n)) s += 80
  if (/\b(susan|hazel|zira)\b/.test(n)) s -= 60
  return s
}

/** Only this PC's own voices: an online voice would send the words elsewhere. */
const offline = (v: SpeechSynthesisVoice) => v.localService !== false

let cachedVoice: SpeechSynthesisVoice | null | undefined

function pickVoice(): SpeechSynthesisVoice | null {
  if (cachedVoice !== undefined) return cachedVoice
  const all = speechSynthesis.getVoices()
  if (!all.length) return null // not loaded yet — try again next utterance
  // With no offline voice, nothing is spoken: an utterance with no voice set
  // lets the browser pick, and it may pick an online one.
  const english = all.filter((v) => /^en/i.test(v.lang) && offline(v)).sort((a, b) => score(b) - score(a))
  cachedVoice = english[0] ?? all.find(offline) ?? null
  return cachedVoice
}

/** Voices arrive shortly after the page loads; a sentence that early waits for them. */
function voicesLoaded(): Promise<void> {
  if (speechSynthesis.getVoices().length) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(limit)
      speechSynthesis.removeEventListener('voiceschanged', done)
      resolve()
    }
    const limit = setTimeout(done, 1500)
    speechSynthesis.addEventListener('voiceschanged', done)
  })
}

/** There is one voice, and this is what it is called. */
export function currentVoiceName(): string {
  return 'JARVIS Voice'
}

/** True when the engine has failed and the Windows voice is standing in. */
export function usingFallbackVoice(): boolean {
  return !voiceEngine.isAvailable()
}

// Voices load asynchronously in Chrome; the first call usually returns nothing.
if (typeof speechSynthesis !== 'undefined') {
  speechSynthesis.addEventListener('voiceschanged', () => {
    cachedVoice = undefined
    pickVoice()
  })
  pickVoice()
}

// ---------------------------------------------------------------------------
// Shared output analyser
// ---------------------------------------------------------------------------

/**
 * One AudioContext for every sentence ever spoken.
 *
 * Blink caps a document at roughly six concurrent hardware contexts. Building
 * one per sentence and never closing it meant the visualiser died partway
 * through the first long answer, silently, because the constructor throw was
 * caught and ignored.
 */
let outCtx: AudioContext | null = null

function outputContext(): AudioContext | null {
  try {
    if (!outCtx) outCtx = new AudioContext()
    if (outCtx.state === 'suspended') void outCtx.resume()
    return outCtx
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------

/**
 * Nudge the delivery toward JARVIS's cadence.
 *
 * speechSynthesis ignores SSML, so punctuation is the only prosody control
 * available — the engine pauses on commas and full stops. Making sure the
 * vocative "sir" is always set off by a comma buys the small beat before it
 * that does most of the characterisation.
 */
function shape(text: string): string {
  return (
    text
      // Models leak markdown even when told not to, and a synthesiser will
      // happily read "https colon slash slash" out loud. Strip the syntax and
      // keep the words.
      .replace(/^\s*Sources?:.*$/gim, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [label](url) -> label
      // Stop before trailing punctuation, so "See https://x.com." keeps the
      // full stop that ends the sentence rather than having it eaten.
      .replace(/https?:\/\/[^\s]*[^\s.,;:!?)\]]/g, '')
      .replace(/[*_`#>]+/g, '')
      .replace(/^\s*[-•]\s+/gm, '')
      // A line that ends without punctuation — a list item, a heading — is
      // still the end of a thought. Collapsing the newline to a space ran it
      // straight into the next line as one long monotone clause; a full stop
      // gives it the falling pitch and the pause a reader would give it.
      .replace(/(\S)(?<![.,;:!?]["'”’)\]]*)[ \t]*\r?\n\s*/g, '$1. ')
      // Dashes are how models mark an aside, but the OS voices read straight
      // through them with no break. A comma gets the pause. A numeric range
      // ("10–15 psi") is read as one ("ten to fifteen") rather than paused.
      .replace(/(\d)\s*–\s*(?=\d)/g, '$1 to ')
      .replace(/\s*[—–]\s*/g, ', ')
      .replace(/^[\s,]+/, '')
      .replace(/,\s*([.,!?;:])/g, '$1')
      .replace(/([.!?;:])\s*,/g, '$1')
      // The vocative wants its comma — that small beat before "sir" does most
      // of the characterisation. Anchored to a following pause or end of line
      // so the honorific is left alone: "Sir Isaac Newton" is not a vocative.
      .replace(/([^,\s])\s+(sir)(\s*[.,!?;:]|\s*$)/gi, '$1, $2$3')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/** Stripped of markdown and put into words a voice can say: the spoken copy. */
const forSpeech = (text: string) => speakable(shape(text))

/** The same, as the pieces the voice model is handed: whole clauses, never half a registration. */
const piecesForVoice = (text: string) => voicePieces(shape(text), VOICE_PIECE_CHARS)

type Item = {
  text: string
  /** Spoken ahead of the queue by say() — a filler, not the answer. */
  filler?: boolean
  /** Generation starts a little ahead, not all at once. */
  audio?: Promise<string | null> | null
  job?: voiceEngine.VoiceJob
  /** When it was asked for, for the timing record. */
  asked?: number
  /** Silence wanted before it, counted from the end of the piece before. */
  gap?: number
  /** The pace the voice is asked to say it at (Voice 3B's delivery). */
  speed?: number
}

/** Told when sound actually begins, so the timing trace records what was
 *  heard rather than what was handed to an engine. */
export type SpeakerHooks = {
  onSound?: (kind: 'filler' | 'answer') => void
  /**
   * The first sentence of the answer, before it is spoken: where the owner's
   * name goes, if this reply should have it. Not called once the name has
   * been said by this speaker (an acknowledgement may already have used it).
   */
  opening?: (sentence: string) => string
  /** Read every item of a list; otherwise the first few, then "and N more on screen". */
  fullLists?: boolean
}


/**
 * Short lines generated once, when the voice is idle, and kept: the replies
 * to his name that carry the owner's name, which cannot be recorded in
 * advance and must start as fast as a recording. Only these fixed lines.
 */
const phraseCache = new Map<string, Blob>()

/** Resolves once no speaker has anything out or queued. */
async function quiet(): Promise<void> {
  while (liveSpeakers.size || inFlight) await new Promise((r) => setTimeout(r, 250))
}

/**
 * Generate and keep these lines' audio. Safe to call again; does nothing
 * without the engine. Each line waits until nothing else is speaking, so the
 * greeting and any answer always go to the voice model first.
 */
export async function primePhrases(lines: string[]): Promise<void> {
  for (const line of lines) {
    await quiet()
    if (!voiceEngine.isAvailable()) return
    const key = forSpeech(line)
    if (!key || RECORDED.has(key) || phraseCache.has(key)) continue
    // Not kept on a failure: it is generated when it is needed instead.
    const audio = await voiceEngine.render(forVoice(key), speedFor(modeOf(key, { index: 0 }), 0))
    if (audio) phraseCache.set(key, audio)
  }
}

/** Can this line start at once: recorded, or generated and kept? */
export function phraseReady(line: string): boolean {
  const key = forSpeech(line)
  return RECORDED.has(key) || phraseCache.has(key)
}

/** Every speaker with anything out or queued, so one action can quieten them all. */
const liveSpeakers = new Set<Speaker>()

/**
 * Whose turn it is to make sound. Only one piece of speech plays at a time
 * across every speaker: the greeting, an answer and a late follow-up each wait
 * for the one before. An array for the same reason as the queue: a speaker
 * that is cancelled leaves it at once.
 */
let occupied = false
const waiting: Array<() => void> = []

function enterLine() {
  let holding = false
  let left = false
  let onTurn!: () => void
  const ready = new Promise<void>((r) => (onTurn = r))
  const go = () => {
    holding = true
    onTurn()
  }
  if (occupied) waiting.push(go)
  else {
    occupied = true
    go()
  }
  return {
    ready,
    leave() {
      if (left) return
      left = true
      if (holding) {
        const next = waiting.shift()
        if (next) next()
        else occupied = false
      } else {
        const i = waiting.indexOf(go)
        if (i >= 0) waiting.splice(i, 1)
        onTurn()
      }
    },
  }
}

/** Stop all speech at once: the window going to the tray, or a preview taking over. */
export function cancelAllSpeech(): void {
  for (const s of [...liveSpeakers]) s.cancel()
}

/**
 * Native utterances that have started and not ended. speechSynthesis is one
 * queue for the page, so another speaker's sentence can sit behind this one
 * without being wedged; the watchdog must not cancel what is being spoken.
 */
let nativeTalking = 0

/** How many times the watchdog will wait for a sentence that is being spoken. */
const WATCHDOG_BUSY_LIMIT = 20

/**
 * How long a sentence may take to begin before the engine counts as stuck.
 * Windows loads the voice on first use: measured at 711 ms here, which used to
 * trip a 700 ms limit and cancel the first sentence of a session.
 */
const COLD_START_MS = 2500

export function createSpeaker(hooks: SpeakerHooks = {}): Speaker {
  const queue: Item[] = []
  let buffer = ''
  let cancelled = false
  /** This speaker has said the owner's chosen address once already. */
  let named = false
  /** The opening hook has had its turn. */
  let opened = false
  /** Voice 3B's delivery so far in this reply: sentences, the last one's mode, pieces and pauses. */
  let sentences = 0
  let previousMode: Mode | undefined
  let piecesSaid = 0
  let pauses = 0
  /** A blank line came before this sentence: a new section. */
  let newSection = false
  /** List items so far in the current run, and how many were left on screen. */
  let listRun = 0
  let listDropped = 0
  /** When the last piece stopped sounding, for measuring a pause. */
  let lastEnded = 0
  let outLevel = 0
  let pumping = false
  let ticket: ReturnType<typeof enterLine> | null = null
  /** The piece waiting for its turn, generating or playing. */
  let active: Item | null = null
  /** Settles on cancel, so nothing waits for a generation nobody wants. */
  let onCancel!: () => void
  const whenCancelled = new Promise<null>((resolve) => {
    onCancel = () => resolve(null)
  })
  /** Pieces the engine has been asked for and not yet delivered. */
  const generating = new Set<Item>()

  let currentAudio: HTMLAudioElement | null = null
  let nativeInFlight = false
  /** Settles the sentence in flight: cancel() must not depend on the engine saying so. */
  let finishNative: (() => void) | null = null
  let drained: Array<() => void> = []

  const settleDrained = () => {
    const waiting = drained
    drained = []
    for (const r of waiting) r()
  }

  const enqueue = (sentence: string, priority = false) => {
    if (cancelled) return
    if (!voiceOutput) {
      diag.muted++
      return
    }
    if (!sentence.trim()) {
      // A blank line between paragraphs: the next sentence starts a section.
      if (/\n/.test(sentence)) newSection = true
      return
    }
    // The person is addressed once at most, and only as they asked to be.
    let line = sentence
    const { who, names } = addressing
    if (!priority && !opened) {
      opened = true
      // A line already worked out with the name in it (a local reply) is left as it is.
      if (!named && hooks.opening && !(who && addresses(line, who))) line = hooks.opening(line)
    }
    const keep = !!who && !named && addresses(line, who)
    // Trailing line breaks are kept: they are what ends an unpunctuated list item.
    line = (keep ? addressOnce(line, who, names) : stripAddress(line, names)) + (/\s*$/.exec(line)?.[0] ?? '')
    if (keep && addresses(line, who)) named = true
    // Shape once here so both engines get the same text — stripped markdown,
    // and every code, registration and measurement in words.
    const plain = shape(line)
    if (!plain) return

    // Voice 3B's delivery: the pace for this kind of sentence, and the pause
    // before it — a beat after an acknowledgement, more before the key point
    // or a warning, less between the pieces of one sentence.
    const ctx = { filler: priority, index: priority ? 0 : sentences, previous: previousMode }
    const mode = modeOf(plain, ctx)
    const pause = priority ? 0 : pauseBefore(mode, { ...ctx, section: newSection })
    newSection = false
    if (!priority) sentences++
    previousMode = mode

    // The engine takes clauses; the Windows voice has no such limit.
    const pieces = (voiceEngine.isAvailable() ? piecesForVoice(line) : [forSpeech(line)]).filter(Boolean)
    const items = pieces.map((t, i): Item => {
      const gap = i ? PAUSE.comma : pause
      return { text: t, filler: priority, asked: Date.now(), gap: gap ? jitter(gap, pauses++) : 0, speed: speedFor(mode, piecesSaid++) }
    })
    if (!items.length) return
    if (priority) {
      // Genuinely ahead of the queue this time. The old `say()` appended to the
      // same chain and only appeared to preempt because it was called when the
      // queue happened to be empty.
      queue.unshift(...items)
    } else {
      queue.push(...items)
    }
    // A sentence arriving while another plays starts generating now, so the
    // next one is ready when this one ends.
    if (pumping) {
      prime(queue[0])
      prime(queue[1])
    }
    void pump()
  }

  /** null means "no generated audio: use the Windows voice". */
  function synthesise(item: Item): Promise<string | null> | null {
    if (!voiceEngine.isAvailable()) {
      diag.engine = 'windows-fallback'
      return null
    }
    diag.engine = 'jarvis'
    const recorded = RECORDED.get(item.text)
    if (recorded) return Promise.resolve(recorded)
    const kept = phraseCache.get(item.text)
    if (kept) return Promise.resolve(URL.createObjectURL(kept))
    const job = voiceEngine.speak(forVoice(item.text), item.speed)
    item.job = job
    generating.add(item)
    return job.audio.finally(() => generating.delete(item))
  }

  /** Start generating an item's audio if it hasn't begun. */
  const prime = (item: Item | undefined) => {
    if (item && item.audio === undefined) item.audio = synthesise(item)
  }

  async function pump(): Promise<void> {
    if (pumping) return
    pumping = true
    try {
      for (;;) {
        if (cancelled) break
        const item = queue.shift()
        if (!item) break

        prime(item)
        // Two pieces ahead: the engine works in order, and a short sentence
        // before a long one would otherwise leave the long one starting late.
        prime(queue[0])
        prime(queue[1])

        await speakOne(item)
      }
    } finally {
      pumping = false
      if (cancelled || !queue.length) settleDrained()
    }
  }

  /** A generated piece nobody will now play. */
  const discard = (item: Item) => {
    item.job?.cancel()
    void item.audio?.then((url) => {
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
    })
  }

  async function speakOne(item: Item): Promise<void> {
    if (cancelled) return
    // Counted from the moment sound is due, not while the model works: the
    // listening loop hears only "Hi Jarvis" while he is audible, and a silent
    // wait for generation must not cost the person what they say in it.
    let sounding = false
    const turn = enterLine()
    ticket = turn
    active = item
    try {
      await turn.ready
      if (cancelled) {
        discard(item)
        return
      }
      let url = item.audio ? await Promise.race([item.audio, whenCancelled]) : null
      const readyAt = Date.now()
      if (cancelled) {
        discard(item)
        return
      }
      // Generated before the engine failed, but the fallback has begun: from
      // that moment everything is the Windows voice, so the two never alternate.
      // Recordings too: they are Voice 3B, so after a failure the Windows voice
      // says those lines as well.
      if (url && ((url.startsWith('blob:') && !voiceEngine.isAvailable()) || voiceEngine.hasFailed())) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
        url = null
      }
      // The pause it asked for, less the silence generating it already took.
      // A monotonic clock: the wall clock can step backwards when Windows corrects it.
      const wait = item.gap ? item.gap - (performance.now() - lastEnded) : 0
      if (wait > 0 && lastEnded) {
        holding++
        try {
          await Promise.race([new Promise((r) => setTimeout(r, wait)), whenCancelled])
        } finally {
          holding--
          // The pause ends him being "audible" exactly as the end of a sentence does.
          if (!holding && !inFlight) quietSince = Date.now()
        }
        if (cancelled) {
          discard(item)
          if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
          return
        }
      }
      inFlight++
      sounding = true
      setSpeaking(item.text)
      const sounded = () => hooks.onSound?.(item.filler ? 'filler' : 'answer')
      const entry = {
        engine: url ? 'jarvis' : 'windows-fallback',
        chars: item.text.length,
        asked: item.asked ?? Date.now(),
        // When its audio was in hand, and the pause it asked for: a gap is
        // whichever is later, the audio or the pause.
        ready: readyAt,
        pause: item.gap ?? 0,
        started: 0,
        ended: 0,
        genMs: item.job?.ms() ?? 0,
      }
      if (url) {
        await playUrl(url, item.text, () => {
          entry.started = Date.now()
          sounded()
        })
      } else {
        // The engine has failed, or was never there: the Windows voice says it.
        diag.engine = 'windows-fallback'
        const spoke = await speakNative(item.text, () => {
          entry.started = Date.now()
          sounded()
        })
        if (!spoke && !cancelled) {
          diag.nativeBroken = true
          console.warn('[jarvis] the Windows voice is not producing sound')
        }
      }
      entry.ended = Date.now()
      lastEnded = performance.now()
      diag.played.push(entry)
      if (diag.played.length > PLAYED_KEPT) diag.played.shift()
    } finally {
      turn.leave()
      if (ticket === turn) ticket = null
      if (active === item) active = null
      if (sounding) {
        inFlight--
        if (!inFlight) quietSince = Date.now()
      }
      if (speaking === item.text) setSpeaking('')
    }
  }

  const speakNative = async (text: string, onSound?: () => void): Promise<boolean> => {
    await voicesLoaded()
    if (cancelled) return false
    const voice = pickVoice()
    if (!voice) {
      diag.lastError = 'no-offline-voice'
      diag.failures++
      console.error('[jarvis] no offline voice on this PC; not speaking')
      return false
    }
    return new Promise<boolean>((resolve) => {
      // Chrome's speechSynthesis wedges after cancel().
      //
      // This is the single most likely reason a whole session goes silent. The
      // engine is a global singleton, `cancel()` can leave its queue in a state
      // where every subsequent speak() is accepted and then never spoken — no
      // error, no events, just silence for the rest of the page's life. Barge-in
      // calls cancel() constantly now that the microphone stays open, so what
      // used to be a rare quirk became the common case.
      //
      // resume() is the documented un-wedge. It is a no-op when nothing is
      // paused, so it is safe to fire before every utterance.
      speechSynthesis.resume()

      const u = new SpeechSynthesisUtterance(text)
      u.voice = voice
      u.lang = voice.lang
      // speechSynthesis exposes no amplitude, so drive the reactor from a
      // synthetic envelope. It only has to look like speech, not match it.
      let raf = 0
      let t = 0
      const tick = () => {
        t += 0.08
        outLevel =
          0.35 +
          Math.abs(Math.sin(t * 2.1)) * 0.3 +
          Math.abs(Math.sin(t * 5.7)) * 0.2
        raf = requestAnimationFrame(tick)
      }
      tick()

      let done = false
      let started = false
      let watchdog: ReturnType<typeof setTimeout> | null = null
      let keepalive: ReturnType<typeof setInterval> | null = null

      const finish = () => {
        if (done) return
        done = true
        nativeInFlight = false
        if (finishNative === finish) finishNative = null
        if (started) nativeTalking--
        if (watchdog) clearTimeout(watchdog)
        if (keepalive) clearInterval(keepalive)
        cancelAnimationFrame(raf)
        // Held rather than zeroed, so the orb doesn't collapse in the gap
        // between two sentences of the same answer.
        outLevel = 0.12
        // The whole point of the boolean: `true` only if sound actually began.
        resolve(started)
      }

      u.onstart = () => {
        started = true
        nativeTalking++
        onSound?.()
        diag.started++
        diag.lastError = ''
        if (watchdog) clearTimeout(watchdog)
        // Chrome stops an *online* voice after roughly fifteen seconds unless
        // it is nudged. A voice on this PC has no such limit, and pausing one
        // mid-word is audible as a click and a stumble every five seconds.
        if (voice.localService === false) {
          keepalive = setInterval(() => {
            if (done) return
            speechSynthesis.pause()
            speechSynthesis.resume()
          }, 5000)
        }
      }
      u.onend = finish
      // Swallowing this was a mistake. When the OS voice fails there is no
      // other signal at all — no exception, no silence you can detect from
      // code — so an unlogged onerror turns a broken voice into an unexplained
      // quiet app, which is exactly the bug that took three attempts to find.
      u.onerror = (e) => {
        const code = String((e as SpeechSynthesisErrorEvent).error ?? 'unknown')
        diag.lastError = code
        // 'interrupted' and 'canceled' are us, cancelling deliberately on a
        // barge-in. Everything else means the engine could not speak.
        if (code !== 'interrupted' && code !== 'canceled') {
          diag.failures++
          console.error(`[jarvis] speech failed (${code}) on voice "${u.voice?.name ?? 'default'}"`)
        }
        finish()
      }

      // If `start` never arrives the engine has swallowed the utterance, and
      // nothing else will ever tell us — no error fires. Un-wedge and try once
      // more; if that also goes nowhere, resolve rather than hang, because a
      // silent sentence is recoverable and a stuck queue is not.
      let busyChecks = 0
      const unwedge = () => {
        if (done || started) return
        // Queued behind a sentence that is genuinely being spoken: not wedged.
        // Cancelling here cut that sentence off.
        if (nativeTalking > 0 && busyChecks++ < WATCHDOG_BUSY_LIMIT) {
          watchdog = setTimeout(unwedge, COLD_START_MS)
          return
        }
        console.warn('[jarvis] speech did not start — un-wedging the engine')
        speechSynthesis.cancel()
        speechSynthesis.resume()
        try {
          speechSynthesis.speak(u)
        } catch {
          finish()
          return
        }
        watchdog = setTimeout(() => {
          if (done || started) return
          console.error('[jarvis] speech engine is not responding')
          diag.failures++
          diag.lastError = diag.lastError || 'no-start'
          finish()
        }, 1500)
      }
      watchdog = setTimeout(unwedge, COLD_START_MS)
      diag.spoken++
      diag.lastText = redactNames(text, addressing.names).slice(0, 60)
      diag.voice = u.voice?.name ?? 'default'
      nativeInFlight = true
      finishNative = finish
      speechSynthesis.speak(u)
    })
  }

  const playUrl = (url: string, text: string, onSound?: () => void) =>
    new Promise<void>((resolve) => {
      const audio = new Audio(url)
      currentAudio = audio
      // The generated path is an engine speaking just as much as the OS voice
      // is, so it keeps the same books. `spoken` counts the hand-off, `started`
      // is only incremented once the element reports it is actually playing —
      // see the onplaying handler below.
      diag.spoken++
      diag.lastText = redactNames(text, addressing.names).slice(0, 60)
      diag.voice = 'JARVIS Voice'

      let read: (() => number) | null = null
      const ctx = outputContext()
      if (ctx) {
        try {
          const analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          ctx.createMediaElementSource(audio).connect(analyser)
          analyser.connect(ctx.destination)
          const bins = new Uint8Array(analyser.frequencyBinCount)
          read = () => {
            analyser.getByteFrequencyData(bins as Uint8Array<ArrayBuffer>)
            let sum = 0
            for (let i = 2; i < bins.length; i++) sum += bins[i]
            return Math.min(1, (sum / (bins.length - 2) / 255) * 3.5)
          }
        } catch {
          /* the analyser is a nice-to-have */
        }
      }

      let raf = 0
      const tick = () => {
        outLevel = read ? read() : 0.4
        raf = requestAnimationFrame(tick)
      }
      tick()

      let done = false
      let sounding = false
      const finish = () => {
        if (done) return
        done = true
        cancelAnimationFrame(raf)
        outLevel = 0.12
        if (sounding) playing--
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
        if (currentAudio === audio) currentAudio = null
        resolve()
      }
      // Sound is genuinely coming out. This is the cloud/neural counterpart of
      // SpeechSynthesisUtterance.onstart, and it is what makes the diagnostics
      // verdict — and the T self-test — tell the truth on the premium path.
      audio.onplaying = () => {
        if (!sounding) {
          sounding = true
          playing++
          diag.maxPlaying = Math.max(diag.maxPlaying, playing)
        }
        onSound?.()
        diag.started++
        diag.lastError = ''
      }
      audio.onended = finish
      audio.onerror = () => {
        // A decode or network failure on a blob we already hold is rare, but
        // silent when it happens: the sentence simply never plays and the queue
        // moves on. Count it rather than letting it look like nothing was said.
        diag.failures++
        diag.lastError = 'audio-element'
        finish()
      }
      // The one that matters for barge-in: cancel() pauses the element, and a
      // paused element never fires `ended`. Without this the promise never
      // settles and every await behind it hangs for the life of the page.
      audio.onpause = finish
      void audio.play().catch((err) => {
        diag.failures++
        diag.lastError = String((err as Error)?.name ?? 'play-rejected')
        finish()
      })
    })

  /**
   * One sentence of the answer as it streams in. A long list is read to its
   * third item and the rest left on screen, said in so many words, so the
   * spoken answer never claims to be the whole of it.
   */
  const take = (sentence: string) => {
    if (!hooks.fullLists && LIST_ITEM.test(sentence)) {
      listRun++
      if (listRun > LIST_SPOKEN) {
        listDropped++
        return
      }
    } else if (sentence.trim()) {
      flushList()
      listRun = 0
    }
    enqueue(sentence)
  }
  const flushList = () => {
    if (!listDropped) return
    const n = listDropped
    listDropped = 0
    enqueue(`And ${numberWords(String(n))} more on screen.`)
  }

  const self: Speaker = {
    say(text) {
      liveSpeakers.add(self)
      enqueue(text, true)
    },
    recorded(url, text) {
      if (cancelled) return
      if (!voiceOutput) {
        diag.muted++
        return
      }
      liveSpeakers.add(self)
      queue.push({ text, audio: Promise.resolve(url), asked: Date.now() })
      void pump()
    },
    push(delta) {
      if (cancelled) return
      liveSpeakers.add(self)
      buffer += delta

      // Drain every complete sentence sitting in the buffer.
      for (;;) {
        const m = SENTENCE_END.exec(buffer)
        if (!m) break
        const cut = m.index + m[0].length
        const candidate = buffer.slice(0, cut)
        // "Mr. Stark" is not two sentences. Leave the text in the buffer and
        // wait for a boundary that actually ends something.
        // Nor is the "1." that starts a list item: left to split there, the
        // number was spoken alone and the next one ran on the end of the item.
        if (ABBREVIATION.test(candidate.trimEnd()) || isListMarker(candidate)) {
          const rest = buffer.slice(cut)
          if (!SENTENCE_END.test(rest)) break
          // Re-scan from after this false boundary by folding it forward.
          const next = SENTENCE_END.exec(rest)!
          const wider = cut + next.index + next[0].length
          take(buffer.slice(0, wider))
          buffer = buffer.slice(wider)
          continue
        }
        take(candidate)
        buffer = buffer.slice(cut)
      }

      // Unpunctuated prose would otherwise sit here silently until the answer
      // ended, defeating the whole point of streaming.
      if (buffer.length > MAX_UNSPOKEN) {
        const cut = buffer.lastIndexOf(' ', MAX_UNSPOKEN)
        if (cut > 40) {
          take(buffer.slice(0, cut))
          buffer = buffer.slice(cut)
        }
      }
    },
    async end() {
      if (buffer.trim()) take(buffer)
      buffer = ''
      flushList()
      if (cancelled) return
      if (pumping || queue.length) await new Promise<void>((resolve) => drained.push(resolve))
      liveSpeakers.delete(self)
    },
    cancel() {
      if (cancelled) return
      cancelled = true
      onCancel()
      liveSpeakers.delete(self)
      buffer = ''
      // Nothing generated from here on is ever played, and the engine drops
      // what it has not started.
      for (const item of queue) discard(item)
      for (const item of generating) discard(item)
      generating.clear()
      if (active) discard(active)
      queue.length = 0
      ticket?.leave()
      // Keep the echo tail: the words already in the air still have to be
      // recognised and discarded, even though he has stopped adding to them.
      setSpeaking('')

      // Only reach for the global cancel if this speaker actually has a native
      // utterance out — speechSynthesis.cancel() is document-wide and would
      // otherwise silence an unrelated speaker mid-word.
      if (nativeInFlight) {
        nativeInFlight = false
        speechSynthesis.cancel()
        // Always pair the cancel with a resume — see the note in speakNative.
        // Leaving the engine cancelled is what silences every later sentence.
        speechSynthesis.resume()
      }
      // Its watchdog would otherwise put a cancelled sentence back on the air.
      finishNative?.()
      if (currentAudio) {
        currentAudio.pause()
        currentAudio = null
      }
      outLevel = 0
      settleDrained()
    },
    level: () => outLevel,
  }
  return self
}

let preview: Speaker | null = null

/** The fixed lines Settings plays. They name nobody, so previewing is private. */
export const PREVIEW_LINES = [
  'Good evening. JARVIS is ready.',
  'P0301 is a misfire on cylinder one.',
  'I have the registration as GK53 UJL.',
  'The battery voltage is 12.6 V.',
  'I’ve prepared the customer and vehicle record. It needs your confirmation.',
]

/**
 * Plays fixed lines, taking over from anything being said. Resolves when
 * finished or stopped. Each line is its own reply, as it would be in use.
 */
export async function previewVoice(lines: string[] = PREVIEW_LINES): Promise<void> {
  cancelAllSpeech()
  for (const line of lines) {
    const speaker = createSpeaker()
    preview = speaker
    speaker.push(`${line} `)
    await speaker.end()
    if (preview !== speaker) return
  }
  preview = null
}

export function stopPreview(): void {
  preview?.cancel()
  preview = null
}

/** The line for the time of day, in the same voice, ready recorded so the loading screen never waits. */
export function introLine(hour = new Date().getHours()): { url: string; text: string } {
  const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'
  return { url: `/audio/intro-${part}.wav`, text: `Good ${part}, sir. JARVIS systems are online.` }
}

/**
 * Speaks the intro, once, without holding up anything else. A greeting with
 * the owner's name in it cannot be recorded in advance, so it is generated;
 * the recording is used when the line is exactly the recorded one.
 */
export function playIntro(greeting?: string): void {
  const { url, text } = introLine()
  const s = createSpeaker()
  if (!greeting || greeting === text) s.recorded(url, text)
  else s.push(greeting)
  void s.end()
}

// For the live checks: speak through the real pipeline, from several speakers at once.
if (typeof window !== 'undefined') {
  Object.assign(diag, {
    say: (lines: string[], speakers: number) =>
      Promise.all(
        Array.from({ length: Math.max(1, speakers) }, () => {
          const s = createSpeaker()
          for (const line of lines) s.push(`${line} `)
          return s.end().then(() => true)
        }),
      ),
    stop: () => cancelAllSpeech(),
  })
}

/** For tests: the spoken form of a text, and a forgotten Windows voice. */
export const speakableForTest = (text: string) => forSpeech(text)
export function resetVoiceForTest(): void {
  cachedVoice = undefined
}
