import { test, before, mock } from 'node:test'
import assert from 'node:assert/strict'
import { ENDPOINT_DEFAULTS } from './turn.ts'
import type { MicStatus, VoiceMode } from './voice.ts'

/**
 * The segment engine — voice-activity detection plus on-device speech
 * recognition — which is the one the desktop app runs. Its microphone and its
 * transcriber are fakes here; the voice loop deciding what to do with them is
 * not.
 */

type SegStats = { median: number; p90: number; peak: number; closeReason: string; preRollMs: number }
type VadHandlers = {
  onStart: () => void
  onEnd: (audio: { pcm: Float32Array; rate: number }, ms: number, tag?: string, stats?: SegStats) => void
  onLevel: (v: number) => void
  onError: (message: string) => void
  onLost?: () => void
}

/** Every detector started, newest last, with the handlers it was given. */
const vads: {
  h: VadHandlers
  live: boolean
  speaking: boolean
  cuts: number
  tags: (string | undefined)[]
  /** What the detector reports as quiet time and open-segment age. */
  quietMs: number
  speakingMs: number
  segPeak: number
  bed: number
  /** Levels the voice loop taught it as background. */
  noted: number[]
}[] = []
mock.module('./vad.ts', {
  namedExports: {
    startVad: async (h: VadHandlers) => {
      const v = { h, live: true, speaking: false, cuts: 0, tags: [] as (string | undefined)[], quietMs: 5000, speakingMs: 0, segPeak: 0, bed: 0, noted: [] as number[] }
      vads.push(v)
      return {
        stop: () => (v.live = false),
        setGuard: () => {},
        live: () => v.live,
        cut: (tag?: string) => {
          v.cuts++
          v.tags.push(tag)
          return v.speaking
        },
        noteBackground: (level: number) => void v.noted.push(level),
        meter: () => ({ energy: 0, floor: 0, threshold: 0, speaking: v.speaking, quietMs: v.quietMs, bed: v.bed, speakingMs: v.speakingMs, segPeak: v.segPeak }),
      }
    },
  },
})
/** Voice ID is off by policy; the tests of its kept code switch it on with `enrolled`. */
let gateOn = false
mock.module('./voiceIdPolicy.ts', { namedExports: { voiceIdGate: () => gateOn } })
mock.module('./audio.ts', { namedExports: { getMic: async () => ({}), micDevice: () => 'Test Microphone', MicReleasedError: class extends Error {} } })
mock.module('./tts.ts', { namedExports: { speakingNow: () => '' } })
mock.module('./capabilities.ts', { namedExports: { caps: () => ({ stt: false, tts: false }) } })
mock.module('./desktop.ts', { namedExports: { isDesktop: () => true } })
mock.module('../config.ts', {
  namedExports: { BRIDGE_HTTP_URL: 'http://localhost:0', WAKE_BARE_NAME: false, STT_ENGINE: 'auto' },
})
/** What the fake on-device model does with the next segment. */
const stt = { next: async (): Promise<string> => '' }
/** The samples the model was handed, in order. */
const sent: Float32Array[] = []
/** The next results' outcome, when a test wants to say what cleanup did. */
let rawWords: number | undefined
let cleanup: 'nothing' | 'removed' | 'kept' | undefined
const sttState = { status: 'ready', progress: 1, model: 'onnx-community/moonshine-base-ONNX' }
mock.module('./localStt.ts', {
  namedExports: {
    transcribePcmDetail: async (audio: Float32Array) => {
      // As the real worker does: the array is gone from this side afterwards.
      const owned = structuredClone(audio, { transfer: [audio.buffer] })
      sent.push(owned)
      const text = await stt.next()
      return { text, rawWords: rawWords ?? (text.trim() ? text.trim().split(/\s+/).length : 0), cleanup: cleanup ?? (text ? 'kept' : 'nothing') }
    },
    warmLocalStt: () => {},
    sttState,
  },
})
/**
 * Voice ID, faked: `enrolled` says whether a profile exists, and `next` says
 * whose voice the next checked segment is. `checked` counts the checks.
 */
type FakeVerdict = { verdict: 'match' | 'mismatch' | 'too-short' | 'unavailable'; score: number | null; voicedS: number }
const voiceId = {
  enrolled: false,
  next: (): FakeVerdict => ({ verdict: 'match', score: 0.7, voicedS: 1.5 }),
  checked: 0,
  /** Times the profile was asked for / refreshed. */
  required: 0,
  refreshed: 0,
  /** The samples each check was handed. */
  heard: [] as Float32Array[],
  /** How long a check takes, to catch what happens meanwhile. */
  delay: 0,
}
const speakerState = { capturing: false, captureGen: 0 }
mock.module('./speaker.ts', {
  namedExports: {
    refreshVoiceProfile: async () => {
      voiceId.refreshed++
    },
    speakerState,
    voiceIdRequired: async () => {
      voiceId.required++
      return voiceId.enrolled
    },
    verifySpeaker: async (pcm: Float32Array) => {
      voiceId.checked++
      voiceId.heard.push(pcm)
      if (voiceId.delay) await new Promise((r) => setTimeout(r, voiceId.delay))
      return voiceId.next()
    },
  },
})
/** A captured segment: the fake transcriber does not look at the samples. */
const clip = () => ({ pcm: new Float32Array(1600), rate: 16000 })

;(globalThis as Record<string, unknown>).window = {}

let startVoice: typeof import('./voice.ts').startVoice
let tooFewWords: typeof import('./voice.ts').tooFewWords
before(async () => {
  ;({ startVoice, tooFewWords } = await import('./voice.ts'))
})

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

async function harness(mode: VoiceMode = 'command') {
  const errors: string[] = []
  const statuses: MicStatus[] = []
  const said: string[] = []
  const wakes: string[] = []
  const v = await startVoice({
    mode: () => mode,
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
    onWake: (trailing) => wakes.push(trailing),
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (t) => said.push(t),
    onError: (m) => errors.push(m),
    onStatus: (s) => statuses.push(s),
  })
  const vad = () => vads.at(-1)!
  /** One spoken segment, through the detector, to the transcriber. */
  const speak = async (text: string | Error) => {
    stt.next = async () => {
      if (text instanceof Error) throw text
      return text
    }
    vad().h.onStart()
    vad().h.onEnd(clip(), 500)
    await tick(10)
  }
  return { v, errors, statuses, said, wakes, vad, speak }
}

test('a transcriber that fails is said on screen once, and cleared when it works again', async () => {
  const t = await harness()
  await t.speak(new Error('model not loaded'))
  await t.speak(new Error('model not loaded'))
  assert.equal(t.errors.length, 1, 'once per run of failures, not once per segment')
  assert.match(t.errors[0], /Speech recognition failed .*not being understood/)
  await t.speak('add number plate GK53 UJL')
  assert.equal(t.errors.at(-1), '', 'the all-clear')
  t.v.stop()
})

test('a microphone that goes away is reopened, and the error cleared', async () => {
  const t = await harness()
  const first = t.vad()
  first.live = false
  first.h.onLost?.()
  assert.match(t.errors.at(-1)!, /microphone stopped — reconnecting/i)
  await tick(1100)
  assert.notEqual(t.vad(), first, 'a new detector was started')
  assert.equal(t.vad().live, true)
  assert.equal(t.errors.at(-1), '')
  // And it hears again.
  await t.speak('his number plate is GK53 UJL')
  await tick(600)
  assert.deepEqual(t.said, ['his number plate is GK53 UJL'])
  t.v.stop()
})

test('the indicator says when he is hearing, and when the speech model failed', async () => {
  const t = await harness()
  await tick(250)
  assert.equal(t.statuses.at(-1)?.state, 'ready')
  t.vad().speaking = true
  await tick(250)
  assert.equal(t.statuses.at(-1)?.state, 'hearing')
  t.vad().speaking = false
  sttState.status = 'failed'
  await tick(250)
  assert.deepEqual(t.statuses.at(-1), { state: 'error', detail: 'speech model failed to load', device: 'Test Microphone' })
  sttState.status = 'ready'
  t.v.stop()
})

test('standing by, only a segment that opens with a clear wake phrase wakes him', async () => {
  const t = await harness('wake')
  for (const heard of [
    'Hey Travis.',
    'Hey Jarv.',
    'Okay Jarvis.',
    'I told the customer you just say hey Jarvis and it listens.',
    'Hi, the job is done.',
    'Hey, hey, baby. Hi, hi, oh tonight.',
  ]) {
    await t.speak(heard)
  }
  assert.deepEqual(t.wakes, [], 'no wake from similar words, partial names or a passing mention')
  await t.speak('Hey Jarvis, add number plate GK53 UJL')
  assert.deepEqual(t.wakes, ['add number plate GK53 UJL'], 'the phrase, with the command after it')
  t.v.stop()
})

test('a long stretch of sound with a word or two in it is background, not a command', async () => {
  // From the app's own log: 6.7s of sound, one word, sent to the model as a turn.
  assert.equal(tooFewWords('Okay.', 6744), true)
  assert.equal(tooFewWords('Confirm.', 4800), true)
  // People: short commands are never judged, and speech is dense.
  assert.equal(tooFewWords('Stop.', 900), false)
  assert.equal(tooFewWords('Confirm.', 2400), false)
  assert.equal(tooFewWords('add James Wilson phone 07700 900123 registration GK53 UJL to the records please', 6800), false)
  assert.equal(tooFewWords('check the boost pressure', 3600), false)

  const t = await harness()
  const partials: string[] = []
  const v = await startVoice({
    mode: () => 'command',
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
    onWake: () => {},
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: (p) => partials.push(p),
    onUtterance: (s) => t.said.push(s),
    onError: () => {},
  })
  const vad = t.vad()
  stt.next = async () => 'Okay.'
  vad.h.onStart()
  vad.h.onEnd(clip(), 6744)
  await tick(700)
  assert.deepEqual(t.said, [], 'not sent')
  assert.equal(partials.at(-1), "Didn't catch that — please say it again.")
  stt.next = async () => 'Stop.'
  vad.h.onStart()
  vad.h.onEnd(clip(), 900)
  await tick(700)
  assert.deepEqual(t.said, ['Stop.'], 'a short command still goes')
  v.stop()
  t.v.stop()
})

test('speech that runs on as he finishes is cut there: his part dropped, the reply heard', async () => {
  let mode: VoiceMode = 'guard'
  const said: string[] = []
  const v = await startVoice({
    mode: () => mode,
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
    onWake: () => {},
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (s) => said.push(s),
    onError: () => {},
  })
  const vad = vads.at(-1)!
  // A segment opens while he is speaking and is still going when he stops.
  vad.h.onStart()
  vad.speaking = true
  await tick(250)
  assert.equal(vad.cuts, 0, 'nothing is cut while he speaks')
  mode = 'command'
  await tick(250)
  assert.equal(vad.cuts, 1, 'cut the moment he stopped')
  // The detector's new segment starts — in command mode — before the closed
  // one's audio has arrived, and an older segment's audio lands first. The
  // closed one must still count as his: the mark travels with its audio.
  vad.h.onStart()
  stt.next = async () => 'and that is the boost pressure, sir. Check the'
  vad.h.onEnd(clip(), 4000, vad.tags[0])
  await tick(20)
  vad.speaking = false
  stt.next = async () => 'check the intercooler hoses next'
  vad.h.onEnd(clip(), 1800)
  await tick(700)
  assert.deepEqual(said, ['check the intercooler hoses next'], 'only what followed him is a command')
  // Back to listening with nothing running over: no cut.
  mode = 'guard'
  await tick(250)
  mode = 'command'
  await tick(250)
  assert.equal(vad.cuts, 1, 'no segment open, nothing to cut')
  v.stop()
})

test('push-to-talk keeps a short command from a noisy stretch: the user presses Finish', async () => {
  const said: string[] = []
  const v = await startVoice({
    mode: () => 'command',
    settings: () => ({ ...ENDPOINT_DEFAULTS, inputMode: 'push' }),
    onWake: () => {},
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (s) => said.push(s),
    onError: () => {},
  })
  const vad = vads.at(-1)!
  stt.next = async () => 'Confirm.'
  vad.h.onStart()
  vad.h.onEnd(clip(), 4800)
  await tick(20)
  assert.equal(v.held(), 'Confirm.', 'held for Finish, not dropped')
  v.finish()
  await tick(20)
  assert.deepEqual(said, ['Confirm.'])
  v.stop()
})

test("a segment cut as he stops keeps its own flags: a later segment's are not taken or cleared", async () => {
  let mode: VoiceMode = 'guard'
  const said: string[] = []
  const v = await startVoice({
    mode: () => mode,
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
    onWake: () => {},
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (s) => said.push(s),
    onError: () => {},
  })
  const vad = vads.at(-1)!
  vad.h.onStart()
  vad.speaking = true
  await tick(250)
  mode = 'command'
  await tick(250)
  assert.equal(vad.cuts, 1)
  // The next segment opens while nothing is to be heard, before the cut one's audio lands.
  mode = 'deaf'
  vad.h.onStart()
  mode = 'command'
  stt.next = async () => 'check the intercooler hoses next'
  vad.h.onEnd(clip(), 4000, vad.tags[0])
  await tick(20)
  // The deaf segment's own audio: still discarded, its flag untouched by the cut one.
  vad.h.onEnd(clip(), 1800)
  await tick(700)
  assert.deepEqual(said, [], 'the cut segment is his; the deaf one is not listened to')
  v.stop()
})

// -- Voice ID: only the enrolled voice becomes a command ----------------------

/** Run `body` with a profile enrolled, and whose voice each segment is. */
async function enrolled(body: () => Promise<void>) {
  voiceId.enrolled = true
  voiceId.checked = 0
  gateOn = true
  try {
    await body()
  } finally {
    gateOn = false
    voiceId.enrolled = false
    voiceId.delay = 0
    voiceId.next = () => ({ verdict: 'match', score: 0.7, voicedS: 1.5 })
  }
}
const tv = (): FakeVerdict => ({ verdict: 'mismatch', score: 0.12, voicedS: 2.4 })
const me = (): FakeVerdict => ({ verdict: 'match', score: 0.63, voicedS: 1.8 })

test('Voice ID: another voice, however clear, is neither transcribed nor sent', async () => {
  await enrolled(async () => {
    const partials: string[] = []
    let transcribed = 0
    const said: string[] = []
    const v = await startVoice({
      mode: () => 'command',
      settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
      onWake: () => {},
      onInterrupt: () => {},
      onHearing: () => {},
      onPartial: (p) => partials.push(p),
      onUtterance: (s) => said.push(s),
      onError: () => {},
    })
    const vad = vads.at(-1)!
    stt.next = async () => {
      transcribed++
      return 'Yes, confirm the booking.'
    }
    voiceId.next = tv
    vad.h.onStart()
    vad.h.onEnd(clip(), 2400)
    await tick(700)
    assert.deepEqual(said, [], 'the television is not a command')
    assert.equal(transcribed, 0, 'and it did not hold up the transcriber either')
    assert.equal(partials.at(-1), 'Ignored a voice that is not yours.')
    voiceId.next = me
    vad.h.onStart()
    vad.h.onEnd(clip(), 1800)
    await tick(700)
    assert.deepEqual(said, ['Yes, confirm the booking.'], 'the enrolled voice is')
    assert.equal(voiceId.checked, 2)
    v.stop()
  })
})

test('Voice ID: the user speaking while the television plays is heard; the television in between is not', async () => {
  await enrolled(async () => {
    const said: string[] = []
    const v = await startVoice({
      mode: () => 'command',
      settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 400, continueSilenceMs: 400 }),
      onWake: () => {},
      onInterrupt: () => {},
      onHearing: () => {},
      onPartial: () => {},
      onUtterance: (s) => said.push(s),
      onError: () => {},
    })
    const vad = vads.at(-1)!
    // Three segments in a row: the user, the television, the user again.
    // Checked, and transcribed, in the order spoken; the television's words
    // are never asked for.
    const voices = [me(), tv(), me()]
    const words = ['what should the boost pressure be', 'at idle']
    voiceId.next = () => voices.shift() ?? tv()
    stt.next = async () => words.shift() ?? 'and now the weather for the weekend'
    for (let i = 0; i < 3; i++) {
      vad.h.onStart()
      vad.h.onEnd(clip(), 1800)
      await tick(60)
    }
    await tick(1200)
    v.stop()
    const all = said.join(' ')
    assert.doesNotMatch(all, /weather/, 'the television is in no command')
    assert.match(all, /boost pressure/)
    assert.match(all, /at idle/, 'and the user after it is still heard')
  })
})

test('Voice ID: too little speech to judge, or a check that cannot run, is not sent — and said once', async () => {
  await enrolled(async () => {
    const t = await harness()
    voiceId.next = () => ({ verdict: 'too-short', score: null, voicedS: 0.2 })
    await t.speak('Yes.')
    await tick(600)
    assert.deepEqual(t.said, [])
    voiceId.next = () => ({ verdict: 'unavailable', score: null, voicedS: 1.4 })
    await t.speak('Save it.')
    await t.speak('Save it.')
    await tick(600)
    assert.deepEqual(t.said, [], 'fails closed: with a profile enrolled, an unchecked voice is not a command')
    assert.equal(t.errors.filter((e) => /Voice ID could not check/.test(e)).length, 1, 'said once')
    voiceId.next = me
    await t.speak('Save it.')
    await tick(600)
    assert.deepEqual(t.said, ['Save it.'])
    assert.equal(t.errors.at(-1), '', 'and cleared once it works')
    t.v.stop()
  })
})

test('Voice ID: with no profile enrolled, nothing is checked and commands go as before', async () => {
  voiceId.checked = 0
  const t = await harness()
  await t.speak('open the garage records')
  await tick(600)
  assert.deepEqual(t.said, ['open the garage records'])
  assert.equal(voiceId.checked, 0)
  t.v.stop()
})

test('Voice ID: the wake phrase still wakes him; words after it from another voice are not a command', async () => {
  await enrolled(async () => {
    const t = await harness('wake')
    voiceId.next = tv
    await t.speak('Hey Jarvis, confirm the booking')
    assert.deepEqual(t.wakes, [''], 'woken, with nothing carried into the command')
    t.v.stop()
  })
  await enrolled(async () => {
    const t = await harness('wake')
    voiceId.next = me
    await t.speak('Hey Jarvis, confirm the booking')
    assert.deepEqual(t.wakes, ['confirm the booking'])
    t.v.stop()
  })
})

test('Voice ID: his answer, recorded while he spoke and finished by now, does not keep the reply waiting', async () => {
  await enrolled(async () => {
    let mode: VoiceMode = 'guard'
    const said: string[] = []
    const heard: string[] = []
    const v = await startVoice({
      mode: () => mode,
      settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 400 }),
      onWake: () => {},
      onInterrupt: () => {},
      onHearing: () => {},
      onPartial: () => {},
      onUtterance: (s) => said.push(s),
      onError: () => {},
    })
    const vad = vads.at(-1)!
    // Twenty seconds of his own answer, closed as he stops...
    vad.h.onStart()
    mode = 'command'
    voiceId.next = tv
    stt.next = async () => {
      heard.push('his answer')
      await tick(3000)
      return 'and that is the boost pressure, sir'
    }
    vad.h.onEnd(clip(), 20000, 'guard-end')
    // ...and the user's reply straight after it.
    await tick(5)
    voiceId.next = me
    stt.next = async () => {
      heard.push('reply')
      return 'thanks, check the intercooler next'
    }
    vad.h.onStart()
    vad.h.onEnd(clip(), 1800)
    await tick(800)
    assert.deepEqual(heard, ['reply'], 'his answer was not sent to the transcriber at all')
    assert.deepEqual(said, ['thanks, check the intercooler next'])
    v.stop()
  })
})

test('Voice ID: typing instead while the voice is being checked throws the words away', async () => {
  await enrolled(async () => {
    voiceId.delay = 200
    voiceId.next = me
    const t = await harness()
    stt.next = async () => 'confirm the booking'
    t.vad().h.onStart()
    t.vad().h.onEnd(clip(), 1500)
    await tick(50)
    t.v.cancel()
    await tick(900)
    assert.deepEqual(t.said, [], 'not revived after the cancel')
    t.v.stop()
  })
  await enrolled(async () => {
    voiceId.delay = 200
    voiceId.next = me
    const t = await harness('wake')
    stt.next = async () => 'Hey Jarvis, confirm the booking'
    t.vad().h.onStart()
    t.vad().h.onEnd(clip(), 1500)
    await tick(80)
    t.v.cancel()
    await tick(400)
    assert.deepEqual(t.wakes, [''], 'the wake stands; the words after it do not')
    t.v.stop()
  })
})

test('Voice ID enrolment starting mid-segment: that segment is set aside, not sent', async () => {
  const t = await harness()
  stt.next = async () => 'Yes, confirm. No, cancel that. Stop.'
  t.vad().h.onStart()
  speakerState.capturing = true
  try {
    t.vad().h.onEnd(clip(), 2500)
    await tick(700)
    assert.deepEqual(t.said, [])
  } finally {
    speakerState.capturing = false
    t.v.stop()
  }
})

test('Voice ID enrolment that starts and ends inside one open segment: still set aside', async () => {
  const t = await harness()
  stt.next = async () => 'Yes, confirm. No, cancel that. Stop.'
  t.vad().h.onStart()
  speakerState.captureGen++ // a capture began...
  t.vad().h.onEnd(clip(), 6000) // ...and had ended by the time this segment closed
  await tick(700)
  assert.deepEqual(t.said, [])
  // The next segment is the user's own again.
  stt.next = async () => 'open the garage records'
  t.vad().h.onStart()
  t.vad().h.onEnd(clip(), 1500)
  await tick(700)
  assert.deepEqual(t.said, ['open the garage records'])
  t.v.stop()
})

test('a transcript that comes back after the voice loop was stopped goes nowhere', async () => {
  const t = await harness()
  stt.next = async () => {
    await tick(150)
    return 'confirm the booking'
  }
  t.vad().h.onStart()
  t.vad().h.onEnd(clip(), 1500)
  await tick(40)
  t.v.stop()
  await tick(900)
  assert.deepEqual(t.said, [])
})

/**
 * A recording whose samples say which recording they are: quiet, then a run of
 * "speech" at `level`, then the quiet that closed it.
 */
function recording(level: number, quietFirst = 3, speech = 0.6) {
  const r = 16000
  const pcm = new Float32Array(Math.round(r * (quietFirst + speech + 0.65)))
  const start = Math.round(r * quietFirst)
  for (let i = 0; i < pcm.length; i++) pcm[i] = i >= start && i < start + r * speech ? level * (i % 2 ? 1 : -1) : 0.0002 * (i % 2 ? 1 : -1)
  return { pcm, rate: r }
}
const levels = (x: Float32Array) => new Set(Array.from(x, (v) => Math.round(Math.abs(v) * 1000) / 1000).filter((v) => v > 0.01))

/** The voice lines logged while `body` runs. */
async function logged(body: () => Promise<void>): Promise<string[]> {
  const lines: string[] = []
  const was = console.info
  console.info = (...a: unknown[]) => void lines.push(a.join(' '))
  try {
    await body()
  } finally {
    console.info = was
  }
  return lines
}

test('the model is handed the speech of the recording, not the quiet before it; Voice ID the same recording whole', async () => {
  await enrolled(async () => {
    voiceId.next = me
    voiceId.heard.length = 0
    sent.length = 0
    const t = await harness()
    stt.next = async () => 'Beijing.'
    const rec = recording(0.3)
    t.vad().h.onStart()
    t.vad().h.onEnd(rec, 3700)
    await tick(20)
    assert.equal(sent.length, 1)
    assert.ok(sent[0].length < 16000 * 1.7, `${sent[0].length / 16000}s sent of ${rec.pcm.length / 16000}s`)
    assert.deepEqual([...levels(sent[0])], [0.3], 'all of its speech, and only that')
    assert.equal(sent[0].filter((v) => Math.abs(v) > 0.01).length, 0.6 * 16000)
    assert.equal(voiceId.heard[0].length, rec.pcm.length, 'Voice ID judged the same recording, from its own trim')
    assert.notEqual(sent[0].buffer, voiceId.heard[0].buffer, 'and the worker taking its array leaves the check its samples')
    t.v.stop()
  })
})

test('recordings stay separate: each goes to the model and to Voice ID with its own audio, in order', async () => {
  await enrolled(async () => {
    voiceId.next = me
    voiceId.heard.length = 0
    sent.length = 0
    const t = await harness()
    const answers = ['first part', 'second part']
    stt.next = async () => answers.shift() ?? ''
    for (const level of [0.2, 0.4]) {
      t.vad().h.onStart()
      t.vad().h.onEnd(recording(level), 3700)
    }
    await tick(40)
    assert.deepEqual(sent.map((x) => [...levels(x)]), [[0.2], [0.4]])
    assert.deepEqual(voiceId.heard.map((x) => [...levels(x)]), [[0.2], [0.4]])
    t.v.stop()
  })
})

test('one word out of a long recording that was mostly quiet is a command; out of a long run of sound it is not', async () => {
  const lines = await logged(async () => {
    const t = await harness()
    stt.next = async () => 'Beijing.'
    t.vad().h.onStart()
    // Quiet, and a word: opened by a noise, then spoken into.
    t.vad().h.onEnd(recording(0.3, 6), 6800)
    await tick(900)
    // No voice was checked: nothing says this is the user, so the long
    // recording counts, and a stray "confirm" cannot get through by being trimmed.
    assert.deepEqual(t.said, [])
    t.v.stop()
  })
  assert.ok(lines.some((l) => /1 words from 6800ms of sound, dropped as background/.test(l)))
  await enrolled(async () => {
    voiceId.next = me
    const t = await harness()
    stt.next = async () => 'Beijing.'
    t.vad().h.onStart()
    t.vad().h.onEnd(recording(0.3, 6), 6800)
    await tick(900)
    assert.deepEqual(t.said, ['Beijing.'], 'the enrolled voice, and mostly quiet: a command')
    t.said.length = 0
    // The whole recording sounding, a stray word out of it: still not one.
    t.vad().h.onStart()
    t.vad().h.onEnd(recording(0.3, 0, 6), 6800)
    await tick(900)
    assert.deepEqual(t.said, [])
    t.v.stop()
  })
})

test('a 48kHz recording: same recording through the real resampler to Voice ID and the model, in order', async () => {
  await enrolled(async () => {
    voiceId.next = me
    voiceId.heard.length = 0
    sent.length = 0
    const t = await harness()
    const answers = ['long one', 'short one']
    stt.next = async () => answers.shift() ?? ''
    const at48 = (level: number, quiet: number, speech: number) => {
      const n = 48000
      const pcm = new Float32Array(Math.round(n * (quiet + speech + 0.65)))
      for (let i = Math.round(n * quiet); i < Math.round(n * (quiet + speech)); i++) pcm[i] = level * Math.sin((2 * Math.PI * 300 * i) / n)
      return { pcm, rate: n }
    }
    // The long one yields to the page while resampling, so the short one catches up.
    t.vad().h.onStart()
    t.vad().h.onEnd(at48(0.2, 2, 2), 4000)
    t.vad().h.onStart()
    t.vad().h.onEnd(at48(0.4, 0, 0.5), 500)
    await tick(400)
    const peak = (x: Float32Array) => Math.max(...x.subarray(0, 40000).map(Math.abs))
    assert.equal(sent.length, 2)
    assert.ok(Math.abs(peak(sent[0]) - 0.2) < 0.01 && Math.abs(peak(sent[1]) - 0.4) < 0.01, `${peak(sent[0])}, ${peak(sent[1])}`)
    // Voice checks run side by side, so the short one may finish first. Each still has its own audio.
    const long = voiceId.heard.find((x) => x.length === Math.ceil(16000 * 4.65))!
    const short = voiceId.heard.find((x) => x.length === Math.ceil(16000 * 1.15))!
    assert.ok(Math.abs(peak(long) - 0.2) < 0.01 && Math.abs(peak(short) - 0.4) < 0.01, `${peak(long)}, ${peak(short)}`)
    t.v.stop()
  })
})

test('Whisper has the recording as it came: the trimming was measured on Moonshine only', async () => {
  sttState.model = 'onnx-community/whisper-base.en'
  try {
    sent.length = 0
    const t = await harness()
    stt.next = async () => 'hello there'
    const rec = recording(0.3)
    const length = rec.pcm.length
    t.vad().h.onStart()
    t.vad().h.onEnd(rec, 3700)
    await tick(20)
    assert.equal(sent[0].length, length)
    t.v.stop()
  } finally {
    sttState.model = 'onnx-community/moonshine-base-ONNX'
  }
})

/** A voice loop whose mode the test moves, as the app does. */
async function moving(start: VoiceMode) {
  const state = { mode: start, said: [] as string[], wakes: [] as string[] }
  const v = await startVoice({
    mode: () => state.mode,
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500 }),
    onWake: (x) => state.wakes.push(x),
    onInterrupt: () => {},
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (x) => state.said.push(x),
    onError: () => {},
  })
  return { state, v, vad: vads.at(-1)! }
}

test('standing down: neither the command at the model nor the one queued behind it opens the next conversation', async () => {
  const { state, v, vad } = await moving('command')
  const releases: ((s: string) => void)[] = []
  stt.next = () => new Promise((r) => releases.push(r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  await tick(20)
  assert.equal(releases.length, 1, 'one at the model, one queued')
  state.mode = 'wake'
  await tick(300)
  state.mode = 'command'
  await tick(300)
  releases[0]('the end of the last conversation')
  await tick(50)
  releases[1]?.('save the old record')
  await tick(900)
  assert.deepEqual(state.said, [])
  assert.equal(v.pending(), false, 'and the queue is not left stuck')
  // The new conversation itself is heard.
  stt.next = async () => 'what time is it'
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  await tick(900)
  assert.deepEqual(state.said, ['what time is it'])
  v.stop()
})

test('standing down, before the poll has seen it: a command at the model still goes nowhere', async () => {
  const { state, v, vad } = await moving('command')
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  await tick(20)
  state.mode = 'wake'
  release('the end of the last conversation')
  await tick(900)
  assert.deepEqual(state.said, [])
  v.stop()
})

test('standing down: "Hi Jarvis" just after it, before the poll has seen it, still wakes him', async () => {
  const { state, v, vad } = await moving('command')
  await tick(250)
  state.mode = 'wake'
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 900)
  await tick(300)
  release('Hi Jarvis')
  await tick(50)
  assert.equal(state.wakes.length, 1)
  v.stop()
})

test('a stand-down and a quick return between polls is seen: the old command goes nowhere', async () => {
  const { state, v, vad } = await moving('command')
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  await tick(20)
  state.mode = 'wake'
  vad.h.onLevel(0)
  state.mode = 'command'
  vad.h.onLevel(0)
  release('save the old record')
  await tick(900)
  assert.deepEqual(state.said, [])
  v.stop()
})

test('the words after a wake phrase from an ended conversation start nothing; the wake itself still counts', async () => {
  const { state, v, vad } = await moving('wake')
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 2000)
  await tick(20)
  // Listening opened, and stood down again, while that was at the model.
  state.mode = 'command'
  vad.h.onLevel(0)
  state.mode = 'wake'
  vad.h.onLevel(0)
  release('Hi Jarvis save the old record')
  await tick(900)
  assert.deepEqual(state.wakes, [''])
  assert.deepEqual(state.said, [])
  v.stop()
})

test('the words after "Hi Jarvis" heard over him, from an ended conversation, start nothing', async () => {
  const { state, v, vad } = await moving('guard')
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 2000)
  await tick(20)
  state.mode = 'command'
  vad.h.onLevel(0)
  state.mode = 'wake'
  vad.h.onLevel(0)
  state.mode = 'command'
  vad.h.onLevel(0)
  release('Hi Jarvis save the old record')
  await tick(900)
  assert.deepEqual(state.said, [])
  v.stop()
})

test('the words after a wake phrase: a conversation ending while the voice is checked counts too', async () => {
  await enrolled(async () => {
    voiceId.next = me
    voiceId.delay = 150
    const { state, v, vad } = await moving('wake')
    stt.next = async () => 'Hi Jarvis save the old record'
    vad.h.onStart()
    vad.h.onEnd(recording(0.3), 2000)
    await tick(50)
    state.mode = 'command'
    vad.h.onLevel(0)
    state.mode = 'wake'
    vad.h.onLevel(0)
    await tick(900)
    assert.deepEqual(state.wakes, [''])
    assert.deepEqual(state.said, [])
    v.stop()
  })
})

test('a command with nothing changing around it is delivered, whenever the model gets to it', async () => {
  const { state, v, vad } = await moving('command')
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(recording(0.3), 3700)
  await tick(20)
  await tick(250)
  release('what time is it')
  await tick(900)
  assert.deepEqual(state.said, ['what time is it'])
  v.stop()
})


test('the log follows a recording to delivery: durations and counts, and none of the words', async () => {
  const lines = await logged(async () => {
    const t = await harness()
    stt.next = async () => 'Beijing secretword.'
    t.vad().h.onStart()
    t.vad().h.onEnd(recording(0.3), 3700)
    await tick(900)
    assert.equal(t.said.length, 1)
    t.v.stop()
  })
  const text = lines.join('\n')
  const rec = /segment captured \(command, 3700ms, rec (\d+)\)/.exec(text)?.[1]
  assert.ok(rec, text)
  assert.match(text, new RegExp(`rec ${rec} \\(command\\): 4\\.3s recorded, 0\\.[56]s speech in 1 regions, 1\\.[56]s sent \\(lead 0\\.3[0-9]s, tail 0\\.6[0-9]s\\); model wrote 2 words, cleanup kept, 2 words final`))
  assert.match(text, new RegExp(`command delivered \\(2 words, rec ${rec}(, held \\d+ms after speech end)?\\)`))
  assert.doesNotMatch(text, /Beijing|secretword/i)
})

test('the log says whether the model wrote nothing or cleanup removed it', async () => {
  for (const [c, raw, why] of [['nothing', 0, 'the model wrote nothing'], ['removed', 2, 'cleanup removed what the model wrote']] as const) {
    cleanup = c
    rawWords = raw
    const lines = await logged(async () => {
      const t = await harness()
      stt.next = async () => ''
      t.vad().h.onStart()
      t.vad().h.onEnd(recording(0.3), 3700)
      await tick(20)
      t.v.stop()
    })
    cleanup = undefined
    rawWords = undefined
    const text = lines.join('\n')
    assert.match(text, new RegExp(`no words recognised: ${why}, rec \\d+`), text)
    assert.match(text, new RegExp(`model wrote ${raw} words, cleanup ${c}, 0 words final`))
  }
})

test('cancelled while the model works: the words go nowhere, and the log says why', async () => {
  const lines = await logged(async () => {
    const t = await harness()
    let release = (_: string) => {}
    stt.next = () => new Promise((r) => (release = r))
    t.vad().h.onStart()
    t.vad().h.onEnd(recording(0.3), 3700)
    await tick(10)
    t.v.cancel()
    release('confirm the booking')
    await tick(900)
    assert.deepEqual(t.said, [])
    t.v.stop()
  })
  assert.match(lines.join('\n'), /rec \d+: discarded \(cancelled\)/)
  assert.doesNotMatch(lines.join('\n'), /booking/)
})

test('words waiting to be sent when the turn is cancelled: the log says those recordings never went', async () => {
  const lines = await logged(async () => {
    const t = await harness()
    stt.next = async () => 'and then the'
    t.vad().h.onStart()
    // Still talking: the assembler holds the words rather than sending them.
    t.vad().speaking = true
    t.vad().h.onEnd(recording(0.3), 3700)
    await tick(30)
    assert.deepEqual(t.said, [])
    t.v.cancel()
    await tick(900)
    assert.deepEqual(t.said, [])
    t.v.stop()
  })
  assert.match(lines.join('\n'), /rec \d+: discarded before delivery/)
})

// -- Voice ID is off: wake phrase, Space and the microphone decide -------------------------------

const statsOf = (closeReason: string, median = 0.031, p90 = 0.05): SegStats => ({ median, p90, peak: 0.06, closeReason, preRollMs: 350 })

/** A voice loop with a command window the test controls, and what it delivered. */
async function rig(opts: { mode?: VoiceMode; window?: { kind: 'await' | 'follow-up'; id: number }; settings?: Record<string, unknown> } = {}) {
  const state = { mode: opts.mode ?? 'command', window: opts.window, said: [] as string[], at: [] as number[], wakes: [] as string[], hearing: 0 }
  const v = await startVoice({
    mode: () => state.mode,
    settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 400, continueSilenceMs: 400, ...opts.settings }) as never,
    onWake: (x) => state.wakes.push(x),
    onInterrupt: () => {},
    onHearing: () => void state.hearing++,
    onPartial: () => {},
    onUtterance: (x) => {
      state.said.push(x)
      state.at.push(Date.now())
    },
    onError: () => {},
    window: () => state.window!,
  })
  return { state, v, vad: vads.at(-1)! }
}
/** Close one recording after opening it (the window is read when it opens). */
async function say(t: Awaited<ReturnType<typeof rig>>, text: string, ms = 2000, stats?: SegStats, wait = 700) {
  stt.next = async () => text
  t.vad.h.onStart()
  t.vad.h.onEnd(clip(), ms, undefined, stats)
  await tick(wait)
}

test('no Voice ID: a command is delivered with no check, no profile read and no model load', async () => {
  voiceId.checked = 0
  voiceId.required = 0
  voiceId.refreshed = 0
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'what is the boost pressure on a golf')
  assert.deepEqual(t.state.said, ['what is the boost pressure on a golf'])
  assert.deepEqual([voiceId.checked, voiceId.required, voiceId.refreshed], [0, 0, 0])
  t.v.stop()
})

test('a stale stored profile is never consulted: nothing is checked, set aside, captioned or blocked', async () => {
  voiceId.enrolled = true
  voiceId.checked = 0
  voiceId.required = 0
  voiceId.refreshed = 0
  voiceId.next = tv
  try {
    const t = await rig({ window: { kind: 'await', id: 1 } })
    await say(t, 'confirm the booking for tomorrow morning')
    assert.deepEqual(t.state.said, ['confirm the booking for tomorrow morning'], 'whoever spoke, a window the user opened takes it')
    assert.deepEqual([voiceId.checked, voiceId.required, voiceId.refreshed], [0, 0, 0])
    t.v.stop()
  } finally {
    voiceId.enrolled = false
    voiceId.next = () => ({ verdict: 'match', score: 0.7, voicedS: 1.5 })
  }
})

test('Space or the microphone: two different speakers each have the next utterance, once per window', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'check the intercooler hoses next')
  assert.deepEqual(t.state.said, ['check the intercooler hoses next'])
  // The same window again, a second voice: the window had its one utterance.
  await say(t, 'and the exhaust gasket please')
  assert.deepEqual(t.state.said, ['check the intercooler hoses next'], 'one utterance per window')
  // A new press opens a new window, and someone else speaks.
  t.state.window = { kind: 'await', id: 2 }
  await say(t, 'order a new air filter')
  assert.deepEqual(t.state.said, ['check the intercooler hoses next', 'order a new air filter'])
  t.v.stop()
})

test('a long utterance in pieces is still one await-window utterance: later pieces join it before delivery', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 }, settings: { endSilenceMs: 500, continueSilenceMs: 1500 } })
  t.vad.quietMs = 100
  await say(t, 'what is the boost pressure on the golf and', 1800, undefined, 50)
  await say(t, 'what about the idle pressure', 1800, undefined, 2500)
  assert.equal(t.state.said.length, 1)
  assert.match(t.state.said[0], /boost pressure.*idle pressure/)
  t.v.stop()
})

const followUp = { kind: 'follow-up' as const, id: 7 }

test('follow-up window: a recording as loud as the conversation, closed by silence, is accepted; others are dropped', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'what is the boost pressure on the golf', 2500, statsOf('silence', 0.05, 0.1))
  assert.equal(t.state.said.length, 1)
  t.state.window = followUp
  // A television: 0.12x the level.
  await say(t, 'and tonight the detective returns to the village', 4000, statsOf('silence', 0.006, 0.012))
  // Quiet by half or more.
  await say(t, 'now what about the idle pressure', 3000, statsOf('silence', 0.02, 0.04))
  // Capped: sustained sound, not a sentence.
  await say(t, 'what about the idle pressure please do', 20000, statsOf('hard-cap', 0.05, 0.1))
  assert.equal(t.state.said.length, 1, 'none of those is a command')
  // The user, at their own level.
  await say(t, 'and what about the idle pressure', 3000, statsOf('silence', 0.05, 0.09))
  assert.equal(t.state.said.length, 2)
  // One quiet word is not a sentence.
  await say(t, 'confirm', 1500, statsOf('silence', 0.03, 0.06))
  assert.equal(t.state.said.length, 2)
  t.v.stop()
})

test('follow-up window: sound as loud as the conversation but longer than a sentence-recording is not heard', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'what is the boost pressure on the golf', 2500, statsOf('silence', 0.05, 0.1))
  t.state.window = followUp
  await say(t, 'this goes on and on and on', 16000, statsOf('silence', 0.05, 0.1))
  assert.equal(t.state.said.length, 1)
  t.v.stop()
})

test('follow-up window: the room does not keep the window open (no onHearing from a quiet recording)', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'what is the boost pressure on the golf', 2500, statsOf('silence', 0.05, 0.1))
  t.state.window = followUp
  t.vad.speaking = true
  t.vad.segPeak = 0.01
  const before = t.state.hearing
  t.vad.h.onStart()
  assert.equal(t.state.hearing, before, 'a quiet start does not re-arm the idle timer')
  t.vad.segPeak = 0.09
  t.vad.h.onStart()
  assert.equal(t.state.hearing, before + 1)
  t.v.stop()
})

test('a short command that came back empty (rec 41 numbers) is retried once, levelled and padded, and delivered', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  sent.length = 0
  let calls = 0
  stt.next = async () => (++calls === 1 ? '' : 'turn the lights off')
  t.vad.h.onStart()
  t.vad.h.onEnd(recording(0.3), 4717, undefined, statsOf('silence', 0.036, 0.258))
  await tick(900)
  assert.equal(calls, 2, 'one retry, no more')
  assert.deepEqual(t.state.said, ['turn the lights off'])
  assert.equal(sent[1].length, recording(0.3).pcm.length + 16000, 'the whole recording and both pads reach the model')
  t.v.stop()
})

test('a prepared retry in flight is discarded on cancellation or stand-down', async () => {
  for (const action of ['cancel', 'stand-down'] as const) {
    const t = await rig({ window: { kind: 'await', id: 1 } })
    let calls = 0
    let release = (_: string) => {}
    stt.next = () => ++calls === 1 ? Promise.resolve('') : new Promise((resolve) => { release = resolve })
    t.vad.h.onStart()
    t.vad.h.onEnd(recording(0.3), 4717, undefined, statsOf('silence', 0.036, 0.258))
    await tick(100)
    assert.equal(calls, 2)
    if (action === 'cancel') t.v.cancel()
    else t.state.mode = 'deaf'
    release('turn the lights off')
    await tick(700)
    assert.equal(calls, 2)
    assert.deepEqual(t.state.said, [])
    t.v.stop()
  }
})

test('an empty command that stays empty is retried once and then dropped', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  let calls = 0
  stt.next = async () => (calls++, '')
  t.vad.h.onStart()
  t.vad.h.onEnd(recording(0.3), 4717, undefined, statsOf('silence', 0.036, 0.258))
  await tick(900)
  assert.equal(calls, 2)
  assert.deepEqual(t.state.said, [])
  t.v.stop()
})

test('an empty long command gets split retries and at most one prepared retry', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  let calls = 0
  stt.next = async () => (calls++, '')
  t.vad.h.onStart()
  t.vad.h.onEnd(loud(10), 10000, undefined, statsOf('silence', 0.05, 0.1))
  await tick(500)
  assert.ok(calls > 2 && calls <= 8, `initial + up to six pieces + one prepared: ${calls}`)
  assert.equal(sent.at(-1)?.length, 11 * 16000)
  assert.deepEqual(t.state.said, [])
  t.v.stop()
})

test('standby never retries an empty recording', async () => {
  const t = await rig({ mode: 'wake' })
  let calls = 0
  stt.next = async () => (calls++, '')
  t.vad.h.onStart()
  t.vad.h.onEnd(recording(0.3), 4717, undefined, statsOf('silence', 0.036, 0.258))
  await tick(300)
  assert.equal(calls, 1)
  t.v.stop()
})

test('follow-up: the owner’s one word is accepted; a television single word at bed level and a lone filler are not; Space/mic accepts one word too', async () => {
  const t = await rig({ window: { kind: 'await', id: 1 } })
  await say(t, 'is the boost sensor the cause of the fault', 3000, statsOf('silence', 0.1, 0.2))
  t.state.window = followUp
  await say(t, 'um', 1500, statsOf('silence', 0.07, 0.154))
  await say(t, 'yes', 1500, statsOf('silence', 0.004, 0.012))
  assert.equal(t.state.said.length, 1)
  await say(t, 'Beijing', 1500, statsOf('silence', 0.066, 0.154))
  assert.deepEqual(t.state.said.at(-1), 'Beijing')
  t.state.window = { kind: 'await', id: 9 }
  await say(t, 'yes', 1200, statsOf('silence', 0.05, 0.1))
  assert.deepEqual(t.state.said.at(-1), 'yes')
  t.v.stop()
})

test('TV only: with no wake phrase and no window, nothing becomes a command and every recording is dropped', async () => {
  const t = await rig({ mode: 'wake' })
  for (const text of ['and tonight the detective returns', 'hello hi there Jarvis was here', 'the Travis report says confirm the booking']) {
    await say(t, text, 3000, statsOf('silence'), 40)
  }
  assert.deepEqual(t.state.said, [])
  assert.deepEqual(t.state.wakes, [])
  t.v.stop()
})

test('TV only: a bare name never wakes him, with or without a greeting before other words', async () => {
  const t = await rig({ mode: 'wake' })
  await say(t, 'Jarvis turn on the lights', 3000, undefined, 40)
  await say(t, 'Jarvis, what time is it', 3000, undefined, 40)
  assert.deepEqual(t.state.wakes, [])
  await say(t, 'Hey Jarvis, what time is it', 3000, undefined, 40)
  assert.deepEqual(t.state.wakes, ['what time is it'])
  t.v.stop()
})

test('owner over TV: a command in an await window is delivered at once; the TV recording after it is not a continuation', async () => {
  await virtualClock(async (advance) => {
    const t = await rig({ window: { kind: 'await', id: 1 }, settings: { endSilenceMs: 1200, continueSilenceMs: 3000 } })
    const t0 = Date.now()
    t.vad.quietMs = 650
    stt.next = async () => 'what should the boost pressure be on the golf'
    t.vad.h.onStart()
    t.vad.h.onEnd(clip(), 4000, undefined, statsOf('silence', 0.09, 0.15))
    await advance(100)
    // The television opens a quieter recording 0.8 s after the owner stopped, and stays open.
    t.vad.speaking = true
    t.vad.speakingMs = 100
    t.vad.segPeak = 0.012
    t.vad.h.onStart()
    await advance(3000)
    assert.equal(t.state.said.length, 1, 'delivered although the television is still going')
    assert.ok(t.state.at[0] - t0 <= 2000, `delivered ${t.state.at[0] - t0}ms after the owner stopped`)
    t.v.stop()
  })
})

test('delivery: a finished command goes about 1.2 s after the speaker stops while the television immediately starts and keeps starting recordings', async () => {
  await virtualClock(async (advance) => {
    const t = await rig({ window: { kind: 'await', id: 1 }, settings: { endSilenceMs: 1200, continueSilenceMs: 3000 } })
    const t0 = Date.now()
    t.vad.quietMs = 650
    stt.next = async () => 'what should the boost pressure be on the golf'
    t.vad.h.onStart()
    t.vad.h.onEnd(clip(), 4000, undefined, statsOf('silence', 0.09, 0.15))
    await advance(100)
    stt.next = async () => 'and in tonight’s episode the detective returns'
    t.vad.speaking = true
    t.vad.speakingMs = 100
    t.vad.segPeak = 0.012
    for (let i = 0; i < 5; i++) {
      t.vad.h.onStart()
      await advance(i ? 4000 : 700)
      t.vad.h.onEnd(clip(), 4000, undefined, statsOf('silence', 0.006, 0.012))
      t.vad.speakingMs = 100
    }
    await advance(2000)
    assert.equal(t.state.said.length, 1, JSON.stringify(t.state.said))
    assert.ok(t.state.at[0] - t0 <= 2000, `delivered ${t.state.at[0] - t0}ms after the speaker stopped`)
    assert.doesNotMatch(t.state.said[0], /detective/)
    t.v.stop()
  })
})

test('delivery: a television as loud as the speaker holds the turn only until the backstop, then it goes', async () => {
  await virtualClock(async (advance) => {
    const t = await rig({ window: { kind: 'await', id: 1 }, settings: { endSilenceMs: 1200, continueSilenceMs: 3000 } })
    const t0 = Date.now()
    t.vad.quietMs = 650
    stt.next = async () => 'what should the boost pressure be on the golf and'
    t.vad.h.onStart()
    t.vad.h.onEnd(clip(), 4000, undefined, statsOf('silence', 0.09, 0.15))
    // Loud enough to pass for the speaker going on, opening every second.
    t.vad.speaking = true
    t.vad.segPeak = 0.14
    for (let i = 0; i < 30 && !t.state.said.length; i++) {
      t.vad.speakingMs = 100
      t.vad.h.onStart()
      await advance(1000)
    }
    assert.equal(t.state.said.length, 1)
    assert.ok(t.state.at[0] - t0 <= 8000, `held ${t.state.at[0] - t0}ms`)
    t.v.stop()
  })
})

/** Samples that sound like a long recording to the real resampler and speech focus. */
const loud = (s: number) => ({ pcm: Float32Array.from({ length: Math.round(16000 * s) }, (_, i) => 0.1 * (i % 2 ? 1 : -1)), rate: 16000 })

test('empty long command retries in pieces and discards them when listening stands down', async () => {
  const { state, v, vad } = await moving('command')
  let calls = 0
  let release = (_: string) => {}
  stt.next = () => ++calls === 1 ? Promise.resolve('') : new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(loud(18), 18000)
  await tick(100)
  assert.equal(calls, 2, 'the empty long recording started a split retry')
  state.mode = 'deaf'
  release('a command that must be discarded')
  await tick(100)
  assert.equal(calls, 2, 'stand-down starts no further pieces')
  assert.deepEqual(state.said, [])
  v.stop()
})

test('wake mode: a long recording that does not open with the phrase sends only its first 4 s to the model', async () => {
  const t = await harness('wake')
  sent.length = 0
  stt.next = async () => 'and then the detective said he was not there at all'
  t.vad().h.onStart()
  t.vad().h.onEnd(loud(20), 20000)
  await tick(30)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].length, 4 * 16000, 'the head of a twenty second recording, not all of it')
  assert.deepEqual(t.wakes, [])
  t.v.stop()
})

test('wake mode: a phrase in the head brings the whole recording to the model for the words after it', async () => {
  const t = await harness('wake')
  sent.length = 0
  stt.next = async () => 'Hey Jarvis, add number plate GK53 UJL'
  t.vad().h.onStart()
  t.vad().h.onEnd(loud(20), 20000)
  await tick(30)
  assert.deepEqual(
    sent.map((s) => s.length),
    [4 * 16000, 20 * 16000],
    'the head first, then all of it',
  )
  assert.deepEqual(t.wakes, ['add number plate GK53 UJL'])
  t.v.stop()
})

test('wake mode: a recording of 4 s or less is sent whole, once, as before', async () => {
  const t = await harness('wake')
  sent.length = 0
  stt.next = async () => 'Hey Jarvis, what time is it'
  t.vad().h.onStart()
  t.vad().h.onEnd(loud(3), 3000)
  await tick(30)
  assert.deepEqual(
    sent.map((s) => s.length),
    [3 * 16000],
  )
  assert.deepEqual(t.wakes, ['what time is it'])
  t.v.stop()
})

test('wake mode: stopping during the head never starts the full transcription', async () => {
  const t = await harness('wake')
  sent.length = 0
  let release = (_: string) => {}
  stt.next = () => new Promise((r) => (release = r))
  t.vad().h.onStart()
  t.vad().h.onEnd(loud(20), 20000)
  await tick(30)
  t.v.stop()
  release('Hey Jarvis turn on the lights')
  await tick(30)
  assert.equal(sent.length, 1)
  assert.deepEqual(t.wakes, [])
})

test('wake mode: standing down during the full transcription discards its result', async () => {
  const { state, v, vad } = await moving('wake')
  sent.length = 0
  let release = (_: string) => {}
  let calls = 0
  stt.next = () => ++calls === 1 ? Promise.resolve('Hey Jarvis turn on the lights') : new Promise((r) => (release = r))
  vad.h.onStart()
  vad.h.onEnd(loud(20), 20000)
  await tick(30)
  assert.equal(calls, 2)
  state.mode = 'deaf'
  release('Hey Jarvis turn on the lights')
  await tick(30)
  assert.deepEqual(state.wakes, [])
  assert.deepEqual(state.said, [])
  v.stop()
})

test('diagnostics: the line for each recording has numbers and state words, and none of the words said', async () => {
  const lines = await logged(async () => {
    const t = await rig({ window: { kind: 'await', id: 1 } })
    await say(t, 'zanzibarquartz kumquat marmalade for the garage', 3700, statsOf('silence'), 900)
    t.state.window = { kind: 'follow-up', id: 2 }
    await say(t, 'zanzibarquartz kumquat marmalade for the garage', 3000, statsOf('silence', 0.004, 0.008), 100)
    t.v.stop()
    const w = await rig({ mode: 'wake' })
    await say(w, 'Hey Jarvis zanzibarquartz kumquat', 2000, undefined, 40)
    await say(w, 'zanzibarquartz kumquat marmalade', 2000, undefined, 40)
    w.v.stop()
  })
  const text = lines.join('\n')
  const cmd = lines.find((l) => /rec \d+ \[command\]/.test(l) && /delivered-to-assembler/.test(l))
  assert.ok(cmd, text)
  assert.match(cmd, /capture 3\.7s \(pre-roll 0\.35s, close=silence\)/)
  assert.match(cmd, /level median 0\.031 p90 0\.050 floor 0\.0000 bed 0\.000, queued \d+ms, voiceId=skipped, stt=\d+ words \(raw \d+, cleanup kept\) \(\d+ms\), window=await, wake=na, retrySplit=no, learn=no:na, outcome=delivered-to-assembler/)
  assert.ok(lines.some((l) => /\[command\].*window=follow-up.*outcome=dropped:follow-up-background/.test(l)), text)
  assert.ok(lines.some((l) => /\[wake\].*wake=matched@piece 1 \(scanned 1\/1\).*outcome=wake/.test(l)), text)
  assert.ok(lines.some((l) => /\[wake\].*wake=none \(scanned 1\/1\).*outcome=dropped:not-wake/.test(l)), text)
  assert.doesNotMatch(text, /zanzibar|kumquat|marmalade|garage/i)
})

/**
 * A virtual clock: setTimeout and Date are fake, performance.now follows Date,
 * and the microtask queue is drained between steps.
 */
async function virtualClock<T>(body: (advance: (ms: number) => Promise<void>) => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10_000 })
  Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true })
  const drain = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
  }
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      mock.timers.tick(100)
      await drain()
    }
  }
  try {
    return await body(advance)
  } finally {
    mock.timers.reset()
    delete (performance as unknown as Record<string, unknown>).now
  }
}

test('without a profile an active segment continues to hold the pending turn', async () => {
  await virtualClock(async (advance) => {
    const t = await harness('command')
    stt.next = async () => 'what is the boost pressure and'
    const vad = t.vad()
    vad.quietMs = 0
    vad.h.onStart()
    vad.h.onEnd(clip(), 3000)
    await advance(100)
    vad.speaking = true
    vad.speakingMs = 20_000
    vad.quietMs = 0
    vad.h.onStart()
    await advance(10_000)
    assert.deepEqual(t.said, [])
    vad.speaking = false
    vad.quietMs = 10_000
    vad.h.onEnd(clip(), 3000)
    stt.next = async () => ''
    await advance(3000)
    assert.equal(t.said.length, 1)
    t.v.stop()
  })
})

test('Voice ID enforced: an unjudged recording queued behind the owner’s words still keeps the turn open', async () => {
  await virtualClock(async (advance) => {
    await enrolled(async () => {
      const said: string[] = []
      const v = await startVoice({
        mode: () => 'command',
        settings: () => ({ ...ENDPOINT_DEFAULTS, endSilenceMs: 500, continueSilenceMs: 500 }),
        onWake: () => {},
        onInterrupt: () => {},
        onHearing: () => {},
        onPartial: () => {},
        onUtterance: (t) => said.push(t),
        onError: () => {},
      })
      const vad = vads.at(-1)!
      const words = ['what is the boost pressure on the golf', 'at idle please']
      voiceId.next = me
      stt.next = async () => words.shift() ?? ''
      voiceId.delay = 300
      vad.quietMs = 100
      // The second half is already queued when the first half's words arrive.
      vad.h.onStart()
      vad.h.onEnd(clip(), 3000)
      vad.h.onStart()
      vad.h.onEnd(clip(), 2000)
      await advance(5000)
      v.stop()
      assert.deepEqual(said, ['what is the boost pressure on the golf at idle please'], 'one turn, not two')
    })
  })
})
