import { BRIDGE_HTTP_URL, STT_ENGINE, WAKE_BARE_NAME } from '../config'
import { getMic, micDevice, MicReleasedError } from './audio'
import { speakingNow } from './tts'
import { startVad, type Vad } from './vad'
import { caps } from './capabilities'
import { isDesktop } from './desktop'
import { chooseInputEngine } from './inputEngine'
import { sttState, transcribeLocal, warmLocalStt } from './localStt'
import { noteVoice } from './timing'
import {
  wakePattern,
  OVERRIDE,
  afterWake,
  isInterrupt,
  afterInterrupt,
  makeAssembler,
  standbyWake,
  type EndpointSettings,
} from './turn'

/** "Hey/Hi Jarvis" only, unless the bare name has been switched on. */
const WAKE = wakePattern(WAKE_BARE_NAME === true)

/**
 * The voice loop.
 *
 * One recogniser, running for the life of the page. It is never torn down for
 * a turn, and that single fact is most of what separates this from a kiosk:
 * the microphone is still open while JARVIS is talking, so "Hi Jarvis" can cut
 * him off mid-sentence.
 *
 * The obvious design — one recogniser hunting for the wake word, a second one
 * capturing the command, stopping the first to start the second because the
 * browser only hands out one at a time — is what this replaces. It works, but
 * nothing is listening during an answer, so barge-in is impossible, and every
 * restart leaves a quarter-second of deafness that eats whole wake words.
 *
 * Keeping the mic open costs one thing: JARVIS hears himself through the
 * speakers. So while he is speaking ('guard') nothing heard is a turn, a
 * caption, or a barge-in — the only thing listened for is the phrase "Hi
 * Jarvis" (see INTERRUPT in turn.ts). Loudness is not evidence, because his own
 * playback is loud; and neither is a transcript, because it is mostly him.
 * Audio captured while he spoke stays marked as such however late its words
 * come back, so a slow transcript cannot land in the next turn as a question.
 * `isEcho` remains for the echo tail that reaches the mic after he stops.
 */

export type VoiceMode =
  /** Powered down. Only his name matters. */
  | 'wake'
  /** He is expecting you to speak. Everything is a command. */
  | 'command'
  /** He is thinking or talking. Only "Hi Jarvis" is heard. */
  | 'guard'
  /** Something is playing that must not be transcribed at all. */
  | 'deaf'

/**
 * What the microphone is doing, for the Voice Input indicator. Separate from
 * the phase: "listening" says he is waiting for you, this says whether he can
 * actually hear you — and when he cannot, why.
 */
export type MicStatus = {
  state: 'starting' | 'loading' | 'ready' | 'hearing' | 'transcribing' | 'error'
  /** Shown beside the state: the model's download progress, or what failed. */
  detail: string
  /** The microphone in use, by its Windows name; '' when none could be opened. */
  device?: string
}

export type VoiceHandlers = {
  /** Read fresh on every result, so the app never has to re-subscribe. */
  mode: () => VoiceMode
  /** Read fresh on every decision, so a settings change applies mid-sentence. */
  settings: () => EndpointSettings
  /** Fired on his name. `trailing` is whatever followed it so far. It is NOT
   *  the command: "Jarvis, what's the weather in —" is still being spoken, so
   *  the voice loop keeps assembling it and delivers the whole thing through
   *  onUtterance. The app should only start listening, without a greeting. */
  onWake: (trailing: string) => void
  /** "Hi Jarvis" was said over him: stop talking and listen. `trailing` is
   *  whatever followed it so far, already carried into the next turn — the
   *  app only has to stop him and start listening. */
  onInterrupt: (trailing: string) => void
  /** The user is audibly speaking in command mode. Fired often; it only means
   *  "do not give up on them yet". */
  onHearing: () => void
  /** Live transcript, for the caption under the reactor. */
  onPartial: (text: string) => void
  /** A complete, endpointed utterance. */
  onUtterance: (text: string) => void
  /** The recogniser is unusable. Distinct from the user saying nothing.
   *  '' when a problem it reported has cleared by itself. */
  onError: (message: string) => void
  /** The microphone's state changed (MicStatus). Optional. */
  onStatus?: (status: MicStatus) => void
}

export type Voice = {
  stop: () => void
  /** True while a recogniser is actually running. */
  live: () => boolean
  /** Send what has been said so far, now — the push-to-talk Finish. Waits for
   *  anything still being transcribed, so the last words are not lost. */
  finish: () => void
  /** Throw away anything said but not yet sent. */
  cancel: () => void
  /** Text assembled but not yet sent. */
  held: () => string
  /** Speech being recorded, or recorded and not yet transcribed: words that
   *  are on their way, whatever the indicator is showing (it says "loading"
   *  while the speech model loads, with segments queued behind it). */
  pending: () => boolean
}

const NO_VOICE: Voice = {
  stop: () => {},
  live: () => false,
  finish: () => {},
  cancel: () => {},
  held: () => '',
  pending: () => false,
}

// ---------------------------------------------------------------------------
// Endpointing
// ---------------------------------------------------------------------------

/** One utterance often produces several partials containing his name. */
const WAKE_DEBOUNCE = 1500

/**
 * Browser engine only: an interim "Hi Jarvis" must hold this long, across more
 * than one update, before it counts. Chrome's first guess at a phrase is often
 * revised ("hi Jarvis" -> "hey Jarvis"), and while he talks it may not finalise
 * a result for seconds because the microphone never goes quiet.
 */
const INTERRUPT_STABLE_MS = 350

/**
 * Browser engine only: a gap this long in the recogniser's results closes a
 * segment and hands it to the assembler, which then waits out the rest of the
 * configured silence. It used to be the whole decision at a fixed 900ms, so
 * any pause longer than that sent the question.
 */
const SEGMENT_GAP_MS = 700

// ---------------------------------------------------------------------------
// Hearing himself
// ---------------------------------------------------------------------------

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Words too common to be evidence of anything.
 *
 * This set is the difference between a usable filter and an infuriating one.
 * "What about the second one?" is a perfectly ordinary follow-up, and every
 * word in it is likely to appear somewhere in the answer it follows — so a
 * naive bag-of-words match suppresses the user's real question as an echo.
 * Only distinctive words count as proof he is hearing himself.
 */
const STOP = new Set(
  ('a an the and or but so of to in on at by for with from is are was were be ' +
    'it its this that these those i you he she we they me him her them my your ' +
    'our their what which who how why when where do does did can could would ' +
    'should will shall not no yes if then than as about into over under out up ' +
    'down one two three first second third now here there just very really got ' +
    'get have has had say said tell me okay ok well right').split(' '),
)

/**
 * Is this the microphone hearing the speakers?
 *
 * Compared as bags of words rather than by string distance: the recogniser
 * mangles its own playback badly enough that a substring match rarely holds,
 * but the *words* survive.
 */
function isEcho(heard: string, spoken: string): boolean {
  if (!spoken) return false
  if (OVERRIDE.test(heard)) return false

  const all = norm(heard).split(' ').filter(Boolean)
  if (!all.length) return true

  const mine = new Set(norm(spoken).split(' '))
  const content = all.filter((w) => !STOP.has(w))

  // Nothing distinctive was said at all, so there is no strong evidence either
  // way. Demand a total match before discarding it — the cost of dropping a
  // real question is much higher than the cost of one stray echo getting in.
  if (content.length < 2) {
    if (all.length < 2) return false
    return all.every((w) => mine.has(w))
  }

  let hits = 0
  for (const w of content) if (mine.has(w)) hits++
  return hits / content.length >= 0.6
}

/**
 * What a re-sent recogniser result adds beyond the part already handed over:
 * everything after as many words as were sent. Counted rather than matched,
 * because the recogniser re-cases, re-punctuates and sometimes revises the
 * earlier words as it goes — and repeating a revised phrase would be worse
 * than losing a late correction to it.
 */
export function unconsumed(now: string, before: string): string {
  const words = now.trim().split(/\s+/).filter(Boolean)
  const old = norm(before).split(' ').filter(Boolean)
  return words.slice(Math.min(old.length, words.length)).join(' ')
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * Live state of the voice loop, published on `window.__voice`.
 *
 * When someone says the wake word and nothing happens there are only a handful
 * of possible causes — the recogniser never started, it started and died, it is
 * running but hearing silence, or it is hearing you and transcribing the name
 * as something else. From outside the page those are indistinguishable, which
 * makes the failure impossible to report and impossible to fix. This tells them
 * apart in one glance.
 */
export const diag = {
  /** Which input engine is running: 'elevenlabs' (VAD+Scribe), 'local'
   *  (VAD+on-device Whisper) or 'browser'. */
  engine: 'browser',
  /** Whether the microphone pipeline is live. */
  running: false,
  /** Speech segments captured since load. */
  sessions: 0,
  /** The most recent transcript, whatever the mode. */
  heard: '',
  heardAt: 0,
  /** Last failure — a transcription error, or a capture error. */
  lastError: '',
  /** Times the wake word matched. */
  wakes: 0,
  /** Current mode, as the app last reported it. */
  mode: '',
  /** Why the last transcript was ignored — '' when it was accepted. */
  dropped: '',
  /** Transcripts accepted and passed to the app. */
  accepted: 0,
  /** Text assembled but not yet sent, because the thought looks unfinished. */
  holding: '',
  /** How long the assembler decided to wait before sending, in ms. */
  waitedMs: 0,
  /** Things heard while he spoke that were not "Hi Jarvis", and so ignored. */
  ignored: 0,
  /** Times "Hi Jarvis" stopped him. */
  interrupts: 0,
  /** Transcription failures (network, the bridge speech proxy, or the local model). */
  restarts: 0,
  /** Milliseconds the last transcription round-trip took. */
  idleMs: 0,
  /** Times the microphone went away mid-session and was reopened. */
  micLost: 0,
}

/**
 * One line in the app's log per stage a segment passes, so a command that went
 * missing can be followed: captured, transcribed, delivered — or where it
 * stopped. Counts and reasons only: never the words, never the audio.
 */
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)
function vlog(msg: string) {
  console.info(`[jarvis] voice: ${msg}`)
}

/** Record why a transcript went nowhere. Silence always has a reason; this is
 *  the difference between debugging it and speculating about it. */
function drop(why: string) {
  diag.dropped = why
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__voice = diag
}

/**
 * Transcripts become turns here rather than one-per-segment — see turn.ts for
 * why. Both engines build theirs the same way.
 */
function assemblerFor(h: VoiceHandlers) {
  return makeAssembler({
    emit: (text) => {
      vlog(`command delivered (${words(text)} words)`)
      diag.dropped = ''
      diag.accepted++
      noteVoice('endpoint')
      h.onUtterance(text)
    },
    partial: (text) => h.onPartial(text),
    settings: h.settings,
    note: (held, waitMs) => {
      diag.holding = held
      if (held) diag.waitedMs = waitMs
    },
  })
}

/**
 * Pick the voice engine and start it.
 *
 * Three engines, chosen by what the bridge reported at boot (see
 * capabilities.ts), where the page is running, and VITE_STT_ENGINE (see
 * inputEngine.ts for the rule):
 *   - ElevenLabs available -> local voice-activity detection for instant
 *     barge-in, and ElevenLabs Scribe for the words. The reliable path.
 *   - nothing configured, in Chrome -> the browser's own SpeechRecognition, so
 *     a student with no keys still has a working assistant. Less robust, but
 *     free and zero-setup, and guarded by a heartbeat so its silent death is
 *     recovered.
 *   - nothing configured, in the desktop app -> the same voice-activity
 *     detection as ElevenLabs, with Whisper on this machine for the words.
 *     Electron has no Google speech service, so the browser engine would fail
 *     on every session there.
 *
 * The microphone is opened once here so a denied permission is reported loudly
 * rather than surfacing later as an unexplained deafness, whichever engine runs.
 */
export async function startVoice(h: VoiceHandlers): Promise<Voice> {
  try {
    await getMic()
  } catch (err) {
    // Voice Mode went off while permission was pending: nothing to report.
    if (err instanceof MicReleasedError) return NO_VOICE
    diag.lastError = 'mic'
    const denied = err instanceof DOMException && err.name === 'NotAllowedError'
    h.onError(denied ? 'Microphone access denied — voice input is unavailable.' : 'No microphone available.')
    // The indicator too: with only the message, Voice Input went on reading
    // "Ready" with no microphone open at all.
    h.onStatus?.({ state: 'error', detail: denied ? 'microphone access denied' : 'no microphone found', device: '' })
    return NO_VOICE
  }
  const engine = chooseInputEngine({
    preference: STT_ENGINE,
    scribe: caps().stt,
    browserRecognition: Boolean(
      (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition,
    ),
    desktop: isDesktop(),
  })
  diag.engine = engine === 'scribe' ? 'elevenlabs' : engine
  if (engine === 'browser') return startBrowserVoice(h)
  if (engine === 'local') {
    // Start the download now, so it overlaps whatever comes before the first
    // segment rather than delaying that segment's words.
    warmLocalStt()
    return startSegmentVoice(h, localTranscriber)
  }
  return startSegmentVoice(h, scribeTranscriber)
}

/** What became of one segment at the transcriber. */
type Transcribed = { text: string } | { failed: string }
type Transcriber = (audio: Blob) => Promise<Transcribed>

/** ElevenLabs Scribe, through the bridge, which holds the key. */
const scribeTranscriber: Transcriber = async (audio) => {
  const res = await fetch(`${BRIDGE_HTTP_URL}/stt`, {
    method: 'POST',
    headers: { 'content-type': audio.type || 'audio/webm' },
    body: audio,
  })
  if (!res.ok) return { failed: `stt ${res.status}` }
  const { text } = (await res.json()) as { text?: string }
  return { text: text ?? '' }
}

/** Whisper on this machine (localStt.ts). A load failure is a failure here. */
const localTranscriber: Transcriber = async (audio) => {
  try {
    return { text: await transcribeLocal(audio) }
  } catch (err) {
    return { failed: `local stt: ${String((err as Error)?.message ?? err)}` }
  }
}

/** VAD + a transcriber: ElevenLabs Scribe, or Whisper on this machine. */
async function startSegmentVoice(h: VoiceHandlers, transcriber: Transcriber): Promise<Voice> {
  let lastWake = 0
  let lastInterrupt = 0
  let vad: Vad | null = null

  /**
   * Segments waiting for the transcriber, oldest first.
   *
   * This was a boolean — `if (transcribing) return` — and that single line was
   * the worst bug in the pause story. Segments arrive faster than Scribe
   * answers whenever someone speaks in bursts, which is exactly what pausing
   * mid-sentence looks like, so the second half of the thought was not merely
   * mis-timed, it was silently discarded. Queue instead: nothing a person says
   * out loud gets thrown away because the network was busy.
   *
   * Order is preserved because the drain is single-flight, which matters —
   * "London" arriving before "what's the weather in" is worse than either.
   *
   * Each segment carries whether he was speaking at any point while it was
   * recorded. Its transcript can come back seconds later, after he has
   * finished and the mode has moved on to listening — and the mode at that
   * moment used to decide what it was, so the last sentence of his own answer
   * arrived as the user's next question.
   */
  const pendingAudio: { audio: Blob; guarded: boolean }[] = []
  let draining = false
  /** The segment being recorded now overlapped his speech. */
  let segGuarded = false
  /** The segment being recorded now began while nothing was to be heard. */
  let segDeaf = false

  const assemble = assemblerFor(h)

  /**
   * Failures in a row, said once. A transcriber that cannot load its model
   * fails every segment, wake words included, and that used to be visible
   * only in window.__voice: he simply never answered. Now the first failure
   * is on screen, and the message goes again when a segment succeeds.
   */
  let failing = ''
  /** A notice in the caption that the level meter must not wipe straight away. */
  let noticeUntil = 0
  const failed = (why: string) => {
    if (failing) return
    failing = why
    h.onError(`Speech recognition failed (${why}) — what you say is not being understood. Type instead, or check Diagnostics.`)
  }
  const recovered = () => {
    if (!failing) return
    failing = ''
    h.onError('')
  }

  /**
   * Is the user still going? Not only "is the detector hearing speech right
   * now": a segment already queued behind the one being transcribed is more of
   * the same thought, and deciding the turn is over while its words are still
   * in the queue is exactly how the first half of a sentence used to be sent
   * on its own.
   */
  const at = () => ({
    active: (vad?.meter().speaking ?? false) || pendingAudio.some((s) => !s.guarded),
    quietForMs: vad?.meter().quietMs ?? Infinity,
  })

  /** A segment produced no words. Whatever is held may now be complete. */
  const nothingNew = () => {
    const now = at()
    if (!now.active) assemble.settle(now.quietForMs)
  }

  /**
   * Finish, push-to-talk style. The last words are usually still on their way
   * — being recorded, or at the transcriber — so this waits for both before
   * sending, rather than sending everything except the end of the question.
   */
  let finishing = false
  let awaitingCut = false
  /** Bumped by cancel(), so a transcript already in flight is discarded. */
  let epoch = 0
  const completeFinish = () => {
    if (!finishing || awaitingCut || draining || pendingAudio.length) return
    finishing = false
    assemble.flush()
  }

  /**
   * Words heard over him. Only "Hi Jarvis" does anything; the rest is either
   * his own voice or the room, and is dropped without a trace in the chat.
   */
  const heardOver = (said: string) => {
    if (!isInterrupt(said, speakingNow())) {
      vlog(`segment heard while he was speaking: ${words(said)} words, not "Hi Jarvis"`)
      diag.ignored++
      drop(`heard "${said.slice(-40)}" while he was speaking — not "Hi Jarvis"`)
      return
    }
    // Several segments queued during one answer can each contain the phrase.
    if (Date.now() - lastInterrupt < WAKE_DEBOUNCE) return
    const now = h.mode()
    // Stood down, or went deaf, while the words were at the transcriber.
    if (now !== 'guard' && now !== 'command') return
    lastInterrupt = Date.now()
    vlog('"Hi Jarvis" heard while he was speaking')
    diag.interrupts++
    diag.dropped = ''
    const rest = afterInterrupt(said)
    // What followed the phrase may be him still talking until he was stopped.
    const trailing = rest && !isEcho(rest, speakingNow()) ? rest : ''
    // He may already have finished on his own; then there is nothing to stop,
    // but the words after the phrase are still the start of a question.
    if (now === 'guard') h.onInterrupt(trailing)
    if (trailing) assemble.feed(trailing, at())
  }

  /**
   * Send one captured segment to the transcriber and act on the words.
   *
   * The mode is re-read here as well as at capture: a segment recorded while
   * he spoke is only ever searched for "Hi Jarvis" (`guarded`), but one
   * recorded while listening still has to respect a stand-down that happened
   * while its transcript was on the way.
   */
  const transcribe = async ({ audio: blob, guarded }: { audio: Blob; guarded: boolean }) => {
    const mode = h.mode()
    if (mode === 'deaf') {
      vlog('segment discarded before transcription: not listening')
      return
    }
    const mine = epoch
    const t0 = performance.now()
    try {
      const result = await transcriber(blob)
      diag.idleMs = Math.round(performance.now() - t0)
      if ('failed' in result) {
        diag.restarts++
        diag.lastError = result.failed
        drop(`transcription failed (${result.failed})`)
        vlog(`segment (${mode}): transcription failed`)
        failed(result.failed)
        if (mode !== 'wake') nothingNew()
        return
      }
      const { text } = result
      recovered()
      // Cancelled while the request was out (the user typed instead).
      if (mine !== epoch) return
      const said = (text ?? '').trim()
      diag.lastError = ''

      if (!said) {
        drop('nothing intelligible in the segment')
        if (mode === 'command') vlog('segment (command): no words recognised')
        // Spoken to and heard as nothing: say so, rather than an empty caption.
        if (mode === 'command' && !assemble.held()) {
          h.onPartial("Didn't catch that — please say it again.")
          noticeUntil = Date.now() + 2500
        }
        if (mode !== 'wake') nothingNew()
        return
      }

      diag.heard = said
      diag.heardAt = Date.now()

      if (guarded || h.mode() === 'guard') {
        heardOver(said)
        return
      }

      // His own voice, come back through the microphone. The raised guard
      // threshold stops most of it at the door; this catches the rest.
      if (isEcho(said, speakingNow())) {
        drop('echo of his own voice')
        vlog(`segment (${mode}): ${words(said)} words dropped as his own voice`)
        if (mode !== 'wake') nothingNew()
        return
      }

      if (mode === 'wake') {
        // Only a segment that opens with the phrase, and a clear "Jarvis" in
        // it (standbyWake): this engine transcribes every sound in the room.
        const trailing = standbyWake(said, WAKE_BARE_NAME === true)
        if (trailing !== null && Date.now() - lastWake > WAKE_DEBOUNCE) {
          lastWake = Date.now()
          diag.wakes++
          diag.dropped = ''
          // The words after his name are the start of the command, not the
          // whole of it. They used to go straight to the model, so "Jarvis,
          // what's the weather in" — pause — "London" asked about the weather
          // in nowhere. Into the assembler with them instead, like any other
          // piece of a turn; the app only has to start listening.
          vlog(`wake phrase heard${trailing ? `, ${words(trailing)} words after it` : ''}`)
          h.onWake(trailing)
          if (trailing) assemble.feed(trailing, at())
        } else {
          drop(`heard "${said.slice(-40)}" — not his name`)
          vlog(`waiting for the wake phrase: ${words(said)} words, not the wake phrase`)
        }
        return
      }

      // Not a turn yet — a piece of one. The assembler decides when the thought
      // is finished, reading the words and how long the room has been quiet.
      noteVoice('transcript')
      vlog(`command: ${words(said)} words heard`)
      assemble.feed(said, at())
    } catch (err) {
      diag.restarts++
      diag.lastError = String(err)
      vlog(`segment (${mode}): the speech service could not be reached`)
      drop('could not reach the speech service')
      failed('the speech service could not be reached')
      if (mode !== 'wake') nothingNew()
    }
  }

  /** One transcription at a time, in the order the segments were spoken. */
  const drain = async () => {
    if (draining) return
    draining = true
    try {
      while (pendingAudio.length) {
        await transcribe(pendingAudio.shift()!)
      }
    } finally {
      draining = false
    }
    completeFinish()
  }

  let stopped = false
  let reopening: ReturnType<typeof setTimeout> | null = null

  /**
   * The microphone went away (unplugged, a driver reset after sleep, Windows
   * moving the default device). The old detector has stopped itself; keep
   * trying for a new one, quietly, until there is a microphone again.
   */
  const reopen = (attempt = 0) => {
    if (stopped) return
    reopening = setTimeout(async () => {
      reopening = null
      if (stopped) return
      const next = await startVad(vadHandlers)
      if (stopped) {
        next.stop()
        return
      }
      vad = next
      diag.running = next.live()
      vlog(next.live() ? 'microphone reopened' : 'microphone still unavailable; retrying')
      if (next.live()) {
        diag.lastError = ''
        h.onError('')
      } else reopen(attempt + 1)
    }, Math.min(1000 * 2 ** attempt, 10000))
  }

  const vadHandlers: Parameters<typeof startVad>[0] = {
    onStart: () => {
      const mode = h.mode()
      diag.mode = mode
      diag.sessions++
      segDeaf = mode === 'deaf'
      segGuarded = mode === 'guard'
      if (mode === 'deaf') return
      // Standing down mid-thought throws the thought away with it. Otherwise
      // held text would surface as the opening of the *next* conversation.
      if (mode === 'wake') assemble.cancel()
      // Talking again after a pause. Whatever is held is the first half of
      // this, so nothing may be sent until this segment's words are in too —
      // without this, a hold timer set during the pause went off in the middle
      // of the second half. And it keeps the app from timing the user out
      // while they are mid-question.
      if (mode === 'command') {
        assemble.activity()
        h.onHearing()
      }
      // Nothing happens on loudness in guard mode. This used to be the
      // barge-in, and it was how his own playback, a cough or a passing lorry
      // stopped him mid-answer: energy cannot say who is talking. The segment
      // is still transcribed, but only to look for "Hi Jarvis".
    },
    onEnd: (blob, ms) => {
      awaitingCut = false
      const guarded = segGuarded || h.mode() === 'guard'
      const deaf = segDeaf
      segGuarded = false
      segDeaf = false
      if (deaf) {
        vlog('speech discarded: not listening (starting up, or media playing)')
        return
      }
      if (h.mode() !== 'wake') vlog(`segment captured (${guarded ? 'while he spoke' : h.mode()}, ${Math.round(ms)}ms)`)
      // The detector closed the segment after a run of silence; the speech
      // itself ended at its last loud frame, which is what the user felt.
      if (!guarded) noteVoice('speechEnd', performance.now() - (vad?.meter().quietMs ?? 0))
      pendingAudio.push({ audio: blob, guarded })
      void drain()
    },
    onLevel: (v) => {
      // Only paint the live level while actually listening for a command, so a
      // dormant reactor stays calm and does not twitch at every room noise.
      const mode = h.mode()
      if (mode !== 'command') return
      // Never over the assembled text. This used to run unconditionally and
      // overwrote a half-built sentence with an ellipsis sixty times a second,
      // so a pause looked like the interface had forgotten what you just said.
      if (assemble.held()) return
      if (v <= 0.04 && Date.now() < noticeUntil) return
      noticeUntil = 0
      h.onPartial(v > 0.04 ? '…' : '')
    },
    onError: (message) => {
      diag.lastError = 'capture'
      diag.running = false
      // While reconnecting, "no microphone" is expected and already on screen.
      if (!reopening) h.onError(message)
    },
    onLost: () => {
      vlog('the microphone stopped; reconnecting')
      diag.micLost++
      diag.lastError = 'microphone lost'
      diag.running = false
      segGuarded = false
      segDeaf = false
      h.onError('The microphone stopped — reconnecting…')
      reopen()
    },
  }
  vad = await startVad(vadHandlers)
  diag.running = vad.live()
  vlog(vad.live() ? `listening on "${micDevice() || 'the default microphone'}" (${diag.engine})` : 'the microphone could not be opened')

  /** Last status reported, so the indicator only re-renders on a change. */
  let shown = ''
  const report = () => {
    if (!h.onStatus) return
    const local = diag.engine === 'local'
    const st: MicStatus =
      !vad?.live()
        ? { state: 'error', detail: reopening ? 'microphone lost — reconnecting' : 'microphone unavailable' }
        : local && sttState.status === 'failed'
          ? { state: 'error', detail: 'speech model failed to load' }
          : failing
            ? { state: 'error', detail: 'speech recognition failing' }
            : local && sttState.status === 'loading'
              ? { state: 'loading', detail: `speech model ${Math.round(sttState.progress * 100)}%` }
              : vad.meter().speaking && h.mode() !== 'guard' && h.mode() !== 'deaf'
                ? { state: 'hearing', detail: '' }
                : draining || pendingAudio.length
                  ? { state: 'transcribing', detail: '' }
                  : { state: 'ready', detail: '' }
    st.device = micDevice()
    const key = `${st.state}|${st.detail}|${st.device}`
    if (key === shown) return
    shown = key
    h.onStatus(st)
  }
  report()

  // Raise the trigger bar exactly while he speaks. The mode is polled rather
  // than pushed because nothing in the app pushes phase changes here, and a
  // 200ms lag on the echo gate is imperceptible.
  const guardPoll = setInterval(() => {
    const mode = h.mode()
    vad?.setGuard(mode === 'guard')
    // He started speaking part-way through a segment: the rest of it is him.
    if (mode === 'guard' && vad?.meter().speaking) segGuarded = true
    // He has stood down — by Escape, by the idle timeout, or by dropping back
    // to the wake word. Anything half-said belonged to a conversation that is
    // over, and letting the hold expire later would open the next one with a
    // fragment of the last.
    if ((mode === 'wake' || mode === 'deaf') && assemble.held()) assemble.cancel()
    report()
  }, 200)

  return {
    stop: () => {
      stopped = true
      if (reopening) clearTimeout(reopening)
      clearInterval(guardPoll)
      assemble.cancel()
      vad?.stop()
      diag.running = false
    },
    live: () => vad?.live() ?? false,
    finish: () => {
      finishing = true
      if (vad?.cut()) awaitingCut = true
      completeFinish()
    },
    cancel: () => {
      finishing = false
      epoch++
      pendingAudio.length = 0
      assemble.cancel()
    },
    held: () => assemble.held(),
    pending: () => Boolean(vad?.meter().speaking) || draining || pendingAudio.length > 0,
  }
}

/* -------------------------------------------------------------------------- */
/* Browser fallback: SpeechRecognition                                        */
/* -------------------------------------------------------------------------- */

/**
 * The keyless path. Uses the browser's own SpeechRecognition for both detection
 * and transcription, so a student who has configured nothing still gets voice.
 *
 * It is the flakier engine — Chrome throttles it and it can go silent with no
 * event to catch — so a heartbeat watches it and forces a fresh session
 * whenever it stops showing signs of life. That single guard is the difference
 * between "the wake word stopped working halfway through the lesson" and an
 * assistant that keeps listening.
 */
function startBrowserVoice(h: VoiceHandlers): Voice {
  const Ctor =
    (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
  if (!Ctor) {
    h.onError('This browser has no speech recognition — use Chrome or Edge, or add an ElevenLabs key.')
    return NO_VOICE
  }

  let stopped = false
  let running = false
  let rec: any = null
  let settled = ''
  let interim = ''
  let lastWake = 0
  let lastInterrupt = 0
  /** An interim "Hi Jarvis" waiting to prove it is not a first guess. */
  let candidate: { index: number; since: number; updates: number } | null = null
  /** Whether the mode watcher last saw him speaking. */
  let wasGuard = false
  let lastAlive = Date.now()
  /** When the recogniser last reported a word. Its silence is our silence:
   *  this engine has no energy gate, so a result arriving is the only
   *  evidence that someone is still speaking. */
  let lastResultAt = 0
  /** The current utterance began with his name, which is still in the
   *  recogniser's text and has to come off the front before it is sent. */
  let fromWake = false
  /**
   * Chrome re-sends a result that is still pending IN FULL on every update,
   * and keeps it pending across a pause more often than not. So when a segment
   * closes and its words go to the assembler, the same words come back at the
   * front of the next update — and the turn used to be sent as "what's the
   * weather in what's the weather in London". These are the raw transcripts
   * of pending results as last seen (by result index), and of those already
   * handed over, so only what is genuinely new is taken from a re-send.
   */
  const pendingRaw = new Map<number, string>()
  let consumed = new Map<number, string>()
  let lastMode: VoiceMode | '' = ''
  let silenceTimer: ReturnType<typeof setTimeout> | null = null

  /** Same assembly rules as the premium path — a pause is not a full stop. */
  const assemble = assemblerFor(h)
  const quietFor = () => (lastResultAt ? Date.now() - lastResultAt : Infinity)

  const touch = () => {
    lastAlive = Date.now()
  }

  const clearSilence = () => {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = null
  }

  const reset = () => {
    clearSilence()
    settled = ''
    interim = ''
    candidate = null
  }

  const emit = () => {
    let text = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    const mode = h.mode()
    if (interim) consumed = new Map(pendingRaw)
    reset()
    if (mode === 'guard') {
      if (text) drop(`heard "${text.slice(-40)}" while he was speaking — not "Hi Jarvis"`)
      return
    }
    if (!text || mode === 'deaf') {
      if (mode !== 'deaf') assemble.settle(quietFor())
      return
    }
    if (isEcho(text, speakingNow())) {
      drop('echo of his own voice')
      assemble.settle(quietFor())
      return
    }
    if (fromWake && mode !== 'wake') {
      fromWake = false
      text = afterWake(text, WAKE) || (WAKE.test(text) ? '' : text)
    }
    diag.heard = text
    diag.heardAt = Date.now()
    if (mode === 'wake') {
      assemble.cancel()
      if (WAKE.test(text) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        diag.dropped = ''
        diag.accepted++
        const trailing = afterWake(text, WAKE)
        h.onWake(trailing)
        if (trailing) assemble.feed(trailing, { active: false, quietForMs: quietFor() })
      } else {
        drop(`heard "${text.slice(-40)}" — not his name`)
      }
      return
    }
    // The recogniser has gone quiet for a segment gap; the assembler decides
    // whether that gap actually ended the thought, using the configured
    // silence. Not active, because emit only runs once results have stopped.
    noteVoice('transcript')
    assemble.feed(text, { active: false, quietForMs: quietFor() })
  }

  const bumpSilence = () => {
    clearSilence()
    // Close the segment on a short quiet gap and let the assembler judge the
    // turn. Never longer than the configured end-of-sentence silence, or that
    // setting could not be turned down below this.
    silenceTimer = setTimeout(emit, Math.min(SEGMENT_GAP_MS, h.settings().endSilenceMs))
  }

  /**
   * Results while he is speaking. They are mostly his own voice, so none of it
   * is kept, shown or sent — the only question asked of them is whether the
   * user said "Hi Jarvis" over him.
   *
   * A final result is trusted at once. An interim one has to survive another
   * update and a short while, because it is a guess Chrome often revises.
   */
  const heardOver = (e: any) => {
    const spoken = speakingNow()
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const raw = e.results[i][0].transcript as string
      const final = Boolean(e.results[i].isFinal)
      diag.heard = raw
      diag.heardAt = Date.now()
      if (!isInterrupt(raw, spoken)) {
        if (candidate?.index === i) candidate = null
        continue
      }
      if (!final) {
        const c = candidate
        if (!c || c.index !== i) {
          candidate = { index: i, since: Date.now(), updates: 1 }
          continue
        }
        c.updates++
        if (c.updates < 2 || Date.now() - c.since < INTERRUPT_STABLE_MS) continue
      }
      if (Date.now() - lastInterrupt < WAKE_DEBOUNCE) return
      takeInterrupt(e, raw)
      return
    }
    diag.ignored++
    drop(`heard "${diag.heard.slice(-40)}" while he was speaking — not "Hi Jarvis"`)
  }

  const takeInterrupt = (e: any, raw: string) => {
    lastInterrupt = Date.now()
    diag.interrupts++
    diag.dropped = ''
    // Everything in this session so far is spent: Chrome will keep re-sending
    // the pending results, which hold his voice and the phrase itself. Only
    // words that arrive after this point belong to the next question. Marked
    // rather than restarting the recogniser, so the user can carry straight on
    // without losing words to the restart.
    consumed = new Map()
    for (let i = 0; i < e.results.length; i++) {
      if (!e.results[i].isFinal) consumed.set(i, e.results[i][0].transcript as string)
    }
    reset()
    fromWake = false
    const rest = afterInterrupt(raw)
    const trailing = rest && !isEcho(rest, speakingNow()) ? rest : ''
    // Out of guard by our own hand; the watcher must not also restart.
    wasGuard = false
    h.onInterrupt(trailing)
    if (trailing) {
      settled = trailing
      lastResultAt = Date.now()
      h.onPartial(trailing)
      bumpSilence()
    }
  }

  const onResult = (e: any) => {
    touch()
    const mode = h.mode()
    diag.mode = mode
    // Back on standby: what was said in the conversation that just ended must
    // not be searched for his name, or the "Jarvis" that opened it wakes him
    // again on the very next sound.
    if (mode !== lastMode) {
      if (mode === 'wake') {
        settled = ''
        fromWake = false
      }
      lastMode = mode
    }
    if (mode === 'deaf') {
      interim = ''
      return
    }
    if (mode === 'guard') {
      heardOver(e)
      return
    }
    let fresh = ''
    interim = ''
    pendingRaw.clear()
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const raw = e.results[i][0].transcript as string
      const before = consumed.get(i)
      const chunk = before === undefined ? raw : unconsumed(raw, before)
      if (e.results[i].isFinal) {
        fresh += ` ${chunk}`
        consumed.delete(i)
      } else {
        interim += ` ${chunk}`
        pendingRaw.set(i, raw)
      }
    }
    const heard = `${settled}${fresh} ${interim}`.replace(/\s+/g, ' ').trim()
    if (!heard) return
    if (isEcho(`${fresh} ${interim}`, speakingNow())) {
      interim = ''
      return
    }

    if (mode === 'wake') {
      settled += fresh
      if (WAKE.test(heard) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        // This fires on a PARTIAL, so whatever follows his name is the first
        // word or two of a sentence still being spoken. It used to be sent to
        // the model on the spot — "Jarvis, what's the weather in London"
        // could arrive as a turn asking "what's" — and the rest of the
        // sentence then barged in on the answer to it. Now the wake only
        // switches him to listening; the same utterance carries on below as a
        // command and is sent when the speaker has actually finished.
        const m = WAKE.exec(settled)
        settled = m ? settled.slice(m.index) : ''
        clearSilence()
        fromWake = true
        const trailing = afterWake(heard, WAKE)
        h.onWake(trailing)
        if (!trailing) return
      } else {
        if (settled.length > 400) settled = ''
        return
      }
    } else {
      settled += fresh
    }

    const full = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    // His name on its own, re-sent as the recogniser refines it. Not the user
    // starting a command, and treating it as one cut the greeting off.
    if (fromWake && !afterWake(full, WAKE) && WAKE.test(full)) return
    lastResultAt = Date.now()
    // The recogniser's last word is the nearest thing this engine has to the
    // end of speech; it trails the voice by a little.
    noteVoice('speechEnd')
    if (h.mode() === 'command') {
      assemble.activity()
      h.onHearing()
    }
    diag.dropped = ''
    // Show the whole thought, not just the fragment being spoken now — there
    // may be an earlier half of it held by the assembler.
    const carried = assemble.held()
    const shown = fromWake ? afterWake(full) || full : full
    h.onPartial(carried ? `${carried} ${shown}` : shown)
    bumpSilence()
  }

  /**
   * Start a fresh recogniser session. Used after text has been taken out of
   * the current one by hand: Chrome re-sends a pending result in full on every
   * update, so without a new session the words just sent would come back as
   * the start of the next turn.
   */
  const restart = () => {
    // Retired before it is aborted: Chrome can still deliver results between
    // abort() and onend, and those belong to the session being thrown away.
    const old = rec
    rec = null
    try {
      old?.abort()
    } catch {
      /* already gone — onend respawns it either way */
    }
  }

  const spin = () => {
    if (stopped || running) return
    const me = new Ctor()
    rec = me
    me.continuous = true
    me.interimResults = true
    me.lang = 'en-GB'
    me.onstart = () => {
      if (rec !== me) return
      // Result indices start again from zero in a new session.
      pendingRaw.clear()
      consumed.clear()
      running = true
      diag.running = true
      diag.sessions++
      touch()
    }
    // Only the current session speaks for the microphone. A retired one — by a
    // restart, or by the heartbeat — can still fire late, and its pending text
    // is exactly the stale transcript that used to resurface as a new turn.
    me.onresult = (e: any) => {
      if (rec === me) onResult(e)
    }
    me.onerror = (ev: any) => {
      diag.lastError = String(ev.error ?? '')
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        stopped = true
        diag.running = false
        h.onError('Microphone access was refused — voice input is unavailable.')
      }
    }
    me.onend = () => {
      // The heartbeat has already replaced it; this is the old one going quiet.
      if (rec && rec !== me) return
      running = false
      diag.running = false
      touch()
      rec = null
      if (!stopped) setTimeout(spin, 80)
    }
    try {
      me.start()
    } catch {
      if (rec === me) rec = null
      running = false
      setTimeout(spin, 250)
    }
  }

  spin()

  /**
   * He has started or stopped being audible.
   *
   * Starting: whatever was mid-segment is dropped, not sent — it would be sent
   * while he talks. Stopping: a fresh session. Chrome holds his last sentence
   * in a pending result and re-sends it with the next update, so without this
   * the end of every answer came back as the opening of the user's next turn.
   */
  const modeWatch = setInterval(() => {
    if (stopped) return
    const guard = h.mode() === 'guard'
    if (guard && !wasGuard) reset()
    if (!guard && wasGuard) {
      reset()
      fromWake = false
      restart()
    }
    wasGuard = guard
  }, 100)

  // The heartbeat. If nothing has been heard from the engine for a while it has
  // gone quiet on us — tear it down and build a fresh one.
  const health = setInterval(() => {
    if (stopped) return
    const idle = Date.now() - lastAlive
    diag.idleMs = idle
    if (idle < 15000) return
    diag.restarts++
    try {
      rec?.abort()
    } catch {
      /* already gone */
    }
    rec = null
    running = false
    diag.running = false
    touch()
    spin()
  }, 5000)

  return {
    stop: () => {
      stopped = true
      clearInterval(health)
      clearInterval(modeWatch)
      clearSilence()
      assemble.cancel()
      diag.running = false
      try {
        rec?.abort()
      } catch {
        /* noop */
      }
    },
    live: () => running,
    finish: () => {
      const pending = Boolean(`${settled}${interim}`.trim())
      if (pending) emit()
      assemble.flush()
      if (pending) restart()
    },
    cancel: () => {
      const pending = Boolean(`${settled}${interim}`.trim())
      reset()
      fromWake = false
      assemble.cancel()
      if (pending) restart()
    },
    held: () => assemble.held(),
    // The browser engine has no queue of its own: words arrive as results.
    pending: () => false,
  }
}
