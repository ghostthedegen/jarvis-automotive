import { getMic, MicReleasedError } from './audio'
import { concat, lastSamples, type Captured } from './pcm'

/**
 * Voice-activity detection and segment capture.
 *
 * This is the piece that makes the assistant reliable, and it exists because
 * the browser's SpeechRecognition does not. That API dies silently under
 * always-on use — Chrome throttles it, it stops firing events, and nothing you
 * can catch tells you it has gone deaf. Detecting that a human is speaking is
 * not a language problem, though; it is an energy problem, and energy on the
 * microphone signal is something we can measure ourselves, every frame, with no
 * black box that can quietly stop answering.
 *
 * So: a running-mean noise floor, a threshold above it, and a hysteresis gate.
 * When the signal crosses the threshold a segment opens; when it falls quiet
 * for long enough it closes and hands back the samples, in memory, for the
 * transcriber. The detection is instant and local
 * — that is what makes barge-in feel natural — and the words come back a moment
 * later from a real transcriber that cannot silently fail the way the browser
 * one did.
 *
 * Hearing himself is the one hard part. The microphone picks up JARVIS's own
 * voice through the speakers, and raw energy cannot tell that from the user.
 * Two things handle it: getUserMedia is asked for echo cancellation, which
 * removes most of the playback, and while he is speaking the trigger threshold
 * is raised so the residue that leaks through does not cross it. A text check
 * after transcription is the final backstop, in voice.ts.
 */

export type VadHandlers = {
  /** The signal crossed into speech. Instant; this is the barge-in trigger. */
  onStart: () => void
  /** Speech ended. The segment's samples, in memory, with a short pre-roll
   *  from before the onset so the first consonant is in it. */
  onEnd: (audio: Captured, ms: number, tag?: string) => void
  /** 0..1 smoothed input level, for the caption/orb while capturing. */
  onLevel: (v: number) => void
  /** Capture is impossible — no microphone. */
  onError: (message: string) => void
  /** The microphone went away mid-session (unplugged, driver reset). The
   *  detector has stopped itself; a new one may be started. */
  onLost?: () => void
}

export type Vad = {
  stop: () => void
  /** Raise the trigger bar while JARVIS speaks, so his own playback leaking
   *  past echo cancellation does not register as the user talking. */
  setGuard: (on: boolean) => void
  live: () => boolean
  /** End the segment being recorded now, without waiting for silence — the
   *  push-to-talk Finish. True if a segment is on its way to onEnd. `tag`
   *  is handed back with that segment's audio, so the caller can say what it
   *  was even if another segment's audio arrives first. */
  cut: (tag?: string) => boolean
  /** Live internals. `quietMs` is how long since the signal was last above
   *  the release level — real silence, which the turn-taking logic times. */
  meter: () => { energy: number; floor: number; threshold: number; speaking: boolean; quietMs: number }
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/** How far above the noise floor the signal must rise to count as speech.
 *  The floor tracks the room, so this is a ratio, not an absolute level. */
const TRIGGER_OVER_FLOOR = 2.6
/** While he is speaking, demand this much more, so residual echo is ignored. */
const GUARD_BOOST = 2.4
/** Falling back below trigger×this ends the segment. Hysteresis stops a single
 *  dip mid-word from cutting a sentence in half. */
const RELEASE_RATIO = 0.6

/** Sustained energy for this long confirms speech rather than a knock or click. */
const START_MS = 110
/**
 * Quiet for this long ends the SEGMENT — which is no longer the same thing as
 * ending the turn.
 *
 * It used to be both, which is why this number was impossible to set: long
 * enough not to clip someone thinking mid-sentence meant every completed
 * question also sat waiting for nothing. Deciding whether the thought is
 * actually finished now happens a layer up, on the words rather than the
 * energy (see makeAssembler in voice.ts), so this can go back to being what it
 * should always have been — a cheap "have they stopped making noise" — and the
 * shorter window gets the transcript moving sooner.
 */
const SILENCE_MS = 650
/** Nobody speaks one segment for this long; cut it and transcribe what we have. */
const MAX_MS = 20000

/**
 * How often the signal is measured. A timer, not requestAnimationFrame: frames
 * stop when the window is hidden, minimised or covered, and so did hearing —
 * the window "behind another one" the desktop app keeps listening in (its
 * backgroundThrottling is off, so the timer keeps time there). One analyser
 * window (1024 samples) is ~21ms, so nothing is skipped between ticks.
 */
const TICK_MS = 20

/** The floor adapts slowly upward (a fan spinning up) and quickly downward (a
 *  door closing), so it settles to genuine ambient noise without chasing speech. */
const FLOOR_UP = 0.0008
const FLOOR_DOWN = 0.02

/**
 * Audio kept from before the onset. The detector confirms speech on smoothed
 * energy, which a soft first sound — the "B" of "Beijing", an "h", an "f" —
 * does not reach: a segment that began at the onset began after it, and the
 * recogniser was handed "eijing" ("Asian"). A MediaRecorder started at the
 * onset lost more still while it spun up. The tap keeps this much of the
 * recent past, and every segment opens with it.
 */
const PREROLL_MS = 350

/** A detector that cannot open the microphone, or was released while it did. */
const DEAD: Vad = {
  stop: () => {},
  setGuard: () => {},
  live: () => false,
  cut: () => false,
  meter: () => ({ energy: 0, floor: 0, threshold: 0, speaking: false, quietMs: Infinity }),
}

export async function startVad(h: VadHandlers): Promise<Vad> {
  let stream: MediaStream
  try {
    stream = await getMic()
  } catch (err) {
    if (err instanceof MicReleasedError) return DEAD
    h.onError(
      err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Microphone access denied — voice input is unavailable.'
        : 'No microphone available.',
    )
    return DEAD
  }

  const ctx = new AudioContext()
  // Some browsers start an AudioContext suspended even after a gesture; resume
  // is a no-op when it is already running.
  void ctx.resume()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.35
  source.connect(analyser)
  const buf = new Float32Array(analyser.fftSize)
  const rate = ctx.sampleRate
  let stopped = false

  /**
   * The samples themselves, from the audio thread. Kept two ways: the last
   * PREROLL_MS always (`recent`), and everything since a segment opened
   * (`seg`). Each segment owns its own array, closed and handed over in one
   * piece: the recorder-per-segment this replaces delivered its last chunk a
   * moment after it stopped, by when the next segment could have started, and
   * the chunk landed in the wrong one.
   */
  const recent: Float32Array[] = []
  let recentLen = 0
  let seg: Float32Array[] | null = null
  /** Samples received since the start. */
  let received = 0
  /** No pre-roll from before this sample: everything up to it went to the
   *  last segment — his voice, when it was cut as he stopped and the user
   *  began. */
  let cutAt = 0
  const keepRecent = Math.ceil((rate * PREROLL_MS) / 1000)
  const ingest = (chunk: Float32Array) => {
    if (stopped) return
    received += chunk.length
    if (seg) seg.push(chunk)
    recent.push(chunk)
    recentLen += chunk.length
    while (recent.length > 1 && recentLen - recent[0].length >= keepRecent) recentLen -= recent.shift()!.length
  }
  /** Muted sink: an audio node only runs while something downstream pulls it. */
  const sink = ctx.createGain()
  sink.gain.value = 0
  sink.connect(ctx.destination)
  let tap: AudioNode | null = null
  try {
    // Served as its own file from our origin (public/worklets): bundled, it
    // was inlined as a data: URL, which the page's CSP rightly refuses.
    await ctx.audioWorklet.addModule(new URL('/worklets/pcm-tap.js', location.href).href)
    const node = new AudioWorkletNode(ctx, 'jarvis-pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    node.port.onmessage = (e: MessageEvent<Float32Array>) => ingest(e.data)
    tap = node
  } catch {
    // No worklet (an old engine, or the module refused): the deprecated
    // processor does the same job on the main thread.
    const node = ctx.createScriptProcessor(2048, 1, 1)
    node.onaudioprocess = (e) => ingest(e.inputBuffer.getChannelData(0).slice())
    tap = node
  }
  source.connect(tap)
  tap.connect(sink)

  let guard = false
  let floor = 0.01
  let smoothEnergy = 0
  let threshold = 0

  // Segment state.
  let armedAt = 0 // energy first rose; recording may be pre-rolling
  let speaking = false
  let speechStartedAt = 0
  let lastLoud = 0
  let timer: ReturnType<typeof setInterval> | null = null
  const track = stream.getAudioTracks()[0]

  const rms = (): number => {
    analyser.getFloatTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
    return Math.sqrt(sum / buf.length)
  }

  const startRecorder = () => {
    // The pre-roll: what was heard just before the onset, but nothing from
    // before a cut — that belongs to the segment the cut closed.
    const back = Math.min(keepRecent, received - cutAt)
    seg = [lastSamples(recent, back)]
  }

  const discardRecorder = () => {
    seg = null
  }

  const endSegment = (tag?: string) => {
    const chunks = seg
    const startedAt = speechStartedAt
    speaking = false
    speechStartedAt = 0
    seg = null
    if (!chunks) return
    // The next segment's pre-roll stops here: these samples are this one's.
    cutAt = received
    const pcm = concat(chunks)
    const ms = startedAt ? performance.now() - startedAt : 0
    // Handed over on the next turn of the event loop, as the recorder's stop
    // event used to be: a caller of cut() learns it returned true before the
    // segment arrives.
    setTimeout(() => {
      if (!stopped) h.onEnd({ pcm, rate }, ms, tag)
    }, 0)
  }

  const halt = () => {
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
    discardRecorder()
    recent.length = 0
    try {
      if (tap && 'port' in tap) (tap as AudioWorkletNode).port.onmessage = null
      source.disconnect()
      void ctx.close()
    } catch {
      /* noop */
    }
  }

  const tick = () => {
    if (stopped) return
    // The device went away. Nothing more will ever arrive on this stream.
    if (track && track.readyState === 'ended') {
      halt()
      if (h.onLost) h.onLost()
      else h.onError('The microphone was disconnected.')
      return
    }
    // A context created without a click (a window opened by voice) can start
    // suspended, and a suspended one reads as silence.
    if (ctx.state === 'suspended') void ctx.resume()

    const energy = rms()
    smoothEnergy += (energy - smoothEnergy) * 0.5
    h.onLevel(Math.min(1, smoothEnergy * 12))

    // Adapt the floor only when we are confident this is not speech.
    if (!speaking && armedAt === 0) {
      const rate = smoothEnergy > floor ? FLOOR_UP : FLOOR_DOWN
      floor += (smoothEnergy - floor) * rate
      floor = Math.max(floor, 0.0015)
    }

    threshold = floor * TRIGGER_OVER_FLOOR * (guard ? GUARD_BOOST : 1)
    const release = threshold * RELEASE_RATIO
    const now = performance.now()

    if (!speaking) {
      if (smoothEnergy > threshold) {
        if (armedAt === 0) {
          // Onset: start recording immediately so the first phoneme is captured,
          // before we have even confirmed this is speech. If it turns out to be
          // a blip, the recorder is discarded and nothing was lost.
          armedAt = now
          startRecorder()
        } else if (now - armedAt >= START_MS) {
          // Confirmed. This is the moment barge-in fires.
          speaking = true
          speechStartedAt = armedAt
          lastLoud = now
          h.onStart()
        }
      } else if (armedAt !== 0) {
        // Rose and fell without confirming — a knock, a click, a lip smack.
        armedAt = 0
        discardRecorder()
      }
    } else {
      if (smoothEnergy > release) lastLoud = now
      const quietFor = now - lastLoud
      const runFor = now - speechStartedAt
      if (quietFor >= SILENCE_MS || runFor >= MAX_MS) {
        armedAt = 0
        endSegment()
      }
    }
  }

  timer = setInterval(tick, TICK_MS)
  tick()

  return {
    stop: halt,
    setGuard: (on) => {
      guard = on
    },
    live: () => !stopped,
    cut: (tag) => {
      if (speaking) {
        armedAt = 0
        endSegment(tag)
        return true
      }
      if (armedAt !== 0) {
        armedAt = 0
        discardRecorder()
      }
      return false
    },
    meter: () => ({
      energy: smoothEnergy,
      floor,
      threshold,
      speaking,
      quietMs: lastLoud ? performance.now() - lastLoud : Infinity,
    }),
  }
}
