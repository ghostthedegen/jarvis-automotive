import { test, describe, before, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { ENDPOINT_DEFAULTS, type EndpointSettings } from './turn.ts'

/**
 * The browser engine end to end, against a fake SpeechRecognition that emits
 * results the way Chrome does: the pending result is re-sent in full on every
 * update, and only becomes final at the end of a phrase.
 *
 * The voice loop's real neighbours (the microphone, speech output, the bridge
 * probe) are browser-only, so they are replaced with stubs. Nothing in the
 * logic under test is.
 */

mock.module('./audio.ts', { namedExports: { getMic: async () => ({}), micDevice: () => 'Test Microphone', MicReleasedError: class extends Error {} } })
/** What the fake speakers are saying, for the echo and interrupt checks. */
const tts = { now: '' }
mock.module('./tts.ts', { namedExports: { speakingNow: () => tts.now } })
mock.module('./capabilities.ts', { namedExports: { caps: () => ({ stt: false, tts: false }) } })
mock.module('./vad.ts', { namedExports: { startVad: async () => null } })
mock.module('../config.ts', {
  namedExports: { BRIDGE_HTTP_URL: 'http://localhost:0', WAKE_BARE_NAME: false, STT_ENGINE: 'auto' },
})
mock.module('./localStt.ts', { namedExports: { transcribeLocal: async () => '', transcribePcm: async () => '', transcribePcmDetail: async () => ({ text: '', rawWords: 0, cleanup: 'nothing' }), warmLocalStt: () => {}, sttState: { status: 'ready', progress: 1 } } })

type Result = { transcript: string }[] & { isFinal: boolean }

class FakeRecognition {
  static live: FakeRecognition | null = null
  continuous = false
  interimResults = false
  lang = ''
  onstart: (() => void) | null = null
  onresult: ((e: unknown) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onend: (() => void) | null = null
  results: Result[] = []

  start() {
    FakeRecognition.live = this
    this.onstart?.()
  }
  abort() {
    if (FakeRecognition.live === this) FakeRecognition.live = null
    this.onend?.()
  }
  stop() {
    this.abort()
  }

  /** Update the pending (last) result, or start one. */
  say(text: string, isFinal = false) {
    const last = this.results.at(-1)
    const r = Object.assign([{ transcript: text }], { isFinal }) as Result
    let index: number
    if (last && !last.isFinal) {
      index = this.results.length - 1
      this.results[index] = r
    } else {
      index = this.results.length
      this.results.push(r)
    }
    this.onresult?.({ resultIndex: index, results: this.results })
  }
}

;(globalThis as Record<string, unknown>).window = { webkitSpeechRecognition: FakeRecognition }

let startVoice: typeof import('./voice.ts').startVoice

before(async () => {
  ;({ startVoice } = await import('./voice.ts'))
})

/**
 * A miniature of App's phase machine: enough to drive the voice loop's mode
 * the way the real app does.
 */
async function harness(overrides: Partial<EndpointSettings> = {}) {
  const settings: EndpointSettings = { ...ENDPOINT_DEFAULTS, ...overrides }
  let phase: 'dormant' | 'listening' | 'thinking' | 'speaking' = 'dormant'
  const sent: string[] = []
  const wakes: string[] = []
  const interrupts: string[] = []
  const voice = await startVoice({
    mode: () => (phase === 'dormant' ? 'wake' : phase === 'listening' ? 'command' : 'guard'),
    settings: () => settings,
    onWake: (trailing) => {
      wakes.push(trailing)
      phase = 'listening'
    },
    onInterrupt: (trailing) => {
      interrupts.push(trailing)
      phase = 'listening'
    },
    onHearing: () => {},
    onPartial: () => {},
    onUtterance: (t) => {
      sent.push(t)
      phase = 'thinking'
    },
    onError: (m) => assert.fail(m),
  })
  const rec = () => {
    assert.ok(FakeRecognition.live, 'recogniser not running')
    return FakeRecognition.live
  }
  return {
    voice,
    sent,
    wakes,
    interrupts,
    rec,
    listen: () => (phase = 'listening'),
    /** He starts an answer, saying `text`. */
    speak: (text: string) => {
      phase = 'speaking'
      tts.now = text
    },
    /** He finishes on his own and goes back to listening for a follow-up. */
    finishSpeaking: () => {
      phase = 'listening'
      tts.now = ''
    },
    phase: () => phase,
  }
}

describe('browser engine: premature submission', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 }))
  afterEach(() => mock.timers.reset())

  test('the words after the wake word are not sent from a partial', async () => {
    const h = await harness()
    // Chrome's partials as the sentence is spoken. The old code fired a turn
    // asking "what's" on the very first one of these.
    h.rec().say('Hey Jarvis what')
    h.rec().say("Hey Jarvis what's the")
    assert.deepEqual(h.sent, [])
    assert.equal(h.phase(), 'listening')
    h.rec().say("Hey Jarvis what's the weather in")
    mock.timers.tick(1500) // a thinking pause, mid-sentence
    assert.deepEqual(h.sent, [], 'sent during a pause after "in"')
    h.rec().say("Hey Jarvis what's the weather in London", true)
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.deepEqual(h.sent, ["what's the weather in London"])
    h.voice.stop()
  })

  test('his name on its own does not wake him from standby', async () => {
    const h = await harness()
    h.rec().say('Jarvis what is P0299', true)
    h.rec().say('ask Jarvis about the turbo', true)
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.deepEqual(h.wakes, [])
    assert.deepEqual(h.sent, [])
    assert.equal(h.phase(), 'dormant')
    h.rec().say('Hi Jarvis', true)
    assert.equal(h.wakes.length, 1)
    h.voice.stop()
  })

  test('a pause and a second clause make one turn', async () => {
    const h = await harness()
    h.listen()
    h.rec().say('remind me to call the garage', true)
    mock.timers.tick(700) // segment closes; send scheduled for later
    mock.timers.tick(300)
    h.rec().say('about the') // carries on before it is sent
    mock.timers.tick(400) // the old hold timer fired around here
    assert.deepEqual(h.sent, [])
    h.rec().say('about the brake pads on Thursday', true)
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.deepEqual(h.sent, ['remind me to call the garage about the brake pads on Thursday'])
    h.voice.stop()
  })

  test('a pause longer than the old 1.15s window does not end a finished-looking clause early', async () => {
    const h = await harness({ endSilenceMs: 2500 })
    h.listen()
    h.rec().say('show me the service schedule', true)
    mock.timers.tick(1800)
    assert.deepEqual(h.sent, [])
    h.rec().say('for the Transit', true)
    mock.timers.tick(2500)
    assert.deepEqual(h.sent, ['show me the service schedule for the Transit'])
    h.voice.stop()
  })
})

describe('browser engine: push-to-talk', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 }))
  afterEach(() => mock.timers.reset())

  test('nothing is sent until Finish, and Finish includes words still pending', async () => {
    const h = await harness({ inputMode: 'push' })
    h.listen()
    h.rec().say('Walk me through replacing', true)
    mock.timers.tick(10_000)
    h.rec().say('the cabin air filter') // not final yet
    mock.timers.tick(10_000)
    assert.deepEqual(h.sent, [])
    h.voice.finish()
    assert.deepEqual(h.sent, ['Walk me through replacing the cabin air filter'])
    h.voice.stop()
  })

  test('words sent by Finish do not reappear in the next turn', async () => {
    const h = await harness({ inputMode: 'push' })
    h.listen()
    h.rec().say('check the coolant level') // pending, never finalised
    h.voice.finish()
    // Finish starts a fresh session, so the old pending result is gone.
    mock.timers.tick(100)
    h.listen()
    h.rec().say('and the oil', true)
    h.voice.finish()
    assert.deepEqual(h.sent, ['check the coolant level', 'and the oil'])
    h.voice.stop()
  })
})

describe('browser engine: only "Hi Jarvis" interrupts him', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 }))
  afterEach(() => {
    mock.timers.reset()
    tts.now = ''
  })

  const ANSWER = 'The tyre pressure on the front axle should be thirty five psi when cold.'

  test('his own voice is not a turn, a caption or an interruption', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    h.rec().say('the tyre pressure on the front axle should be')
    h.rec().say('the tyre pressure on the front axle should be thirty five psi', true)
    mock.timers.tick(5000)
    assert.deepEqual(h.sent, [])
    assert.deepEqual(h.interrupts, [])
    assert.equal(h.phase(), 'speaking')
    h.voice.stop()
  })

  test('nothing but the exact phrase stops him', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    for (const t of ['Hey Jarvis', 'Jarvis', 'stop', 'wait', 'no', 'turn the radio down please', 'hi Travis']) {
      h.rec().say(t, true)
      mock.timers.tick(2000)
    }
    assert.deepEqual(h.interrupts, [])
    assert.deepEqual(h.sent, [])
    assert.equal(h.phase(), 'speaking')
    h.voice.stop()
  })

  test('"Hi Jarvis" stops him and the next question is heard', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    h.rec().say('Hi Jarvis', true)
    assert.deepEqual(h.interrupts, [''])
    assert.equal(h.phase(), 'listening')
    h.rec().say("what's the oil change interval", true)
    mock.timers.tick(5000)
    assert.deepEqual(h.sent, ["what's the oil change interval"])
    h.voice.stop()
  })

  test('words after the phrase start the next question, without the phrase', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    h.rec().say("Hi Jarvis what's the oil change interval", true)
    assert.deepEqual(h.interrupts, ["what's the oil change interval"])
    mock.timers.tick(5000)
    assert.deepEqual(h.sent, ["what's the oil change interval"])
    h.voice.stop()
  })

  test('an interim first guess is not enough; a steady one is', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    h.rec().say('hi Jarvis')
    assert.deepEqual(h.interrupts, [], 'fired on a single interim guess')
    h.rec().say('hey Jarvis') // revised: not the phrase
    mock.timers.tick(500)
    h.rec().say('hey Jarvis')
    assert.deepEqual(h.interrupts, [])
    h.rec().say('hey Jarvis', true)
    h.rec().say('hi Jarvis')
    mock.timers.tick(400)
    h.rec().say('hi Jarvis')
    assert.deepEqual(h.interrupts, [''])
    h.voice.stop()
  })

  test('the phrase in his own answer does not stop him', async () => {
    const h = await harness()
    h.speak('Say "Hi Jarvis" at any time to stop me.')
    mock.timers.tick(150)
    h.rec().say('say hi Jarvis at any time to stop me', true)
    mock.timers.tick(2000)
    assert.deepEqual(h.interrupts, [])
    h.voice.stop()
  })

  test('the end of his answer does not come back as the next question', async () => {
    const h = await harness()
    h.speak(ANSWER)
    mock.timers.tick(150)
    // Chrome holds his last words in a pending result...
    const during = h.rec()
    during.say('should be thirty five psi when')
    h.finishSpeaking()
    // ...and would re-send them once he stops. The session is replaced instead.
    during.say('should be thirty five psi when cold', true)
    mock.timers.tick(100) // the mode watcher notices he has stopped
    mock.timers.tick(100) // and the fresh session comes up
    assert.notEqual(h.rec(), during, 'the recogniser was not restarted after he spoke')
    mock.timers.tick(5000)
    assert.deepEqual(h.sent, [])
    h.rec().say('and the rear', true)
    mock.timers.tick(5000)
    assert.deepEqual(h.sent, ['and the rear'])
    h.voice.stop()
  })
})
