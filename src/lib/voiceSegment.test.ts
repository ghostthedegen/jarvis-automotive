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

type VadHandlers = {
  onStart: () => void
  onEnd: (audio: Blob, ms: number) => void
  onLevel: (v: number) => void
  onError: (message: string) => void
  onLost?: () => void
}

/** Every detector started, newest last, with the handlers it was given. */
const vads: { h: VadHandlers; live: boolean; speaking: boolean }[] = []
mock.module('./vad.ts', {
  namedExports: {
    startVad: async (h: VadHandlers) => {
      const v = { h, live: true, speaking: false }
      vads.push(v)
      return {
        stop: () => (v.live = false),
        setGuard: () => {},
        live: () => v.live,
        cut: () => false,
        meter: () => ({ energy: 0, floor: 0, threshold: 0, speaking: v.speaking, quietMs: 5000 }),
      }
    },
  },
})
mock.module('./audio.ts', { namedExports: { getMic: async () => ({}), micDevice: () => 'Test Microphone', MicReleasedError: class extends Error {} } })
mock.module('./tts.ts', { namedExports: { speakingNow: () => '' } })
mock.module('./capabilities.ts', { namedExports: { caps: () => ({ stt: false, tts: false }) } })
mock.module('./desktop.ts', { namedExports: { isDesktop: () => true } })
mock.module('../config.ts', {
  namedExports: { BRIDGE_HTTP_URL: 'http://localhost:0', WAKE_BARE_NAME: false, STT_ENGINE: 'auto' },
})
/** What the fake on-device model does with the next segment. */
const stt = { next: async (): Promise<string> => '' }
const sttState = { status: 'ready', progress: 1 }
mock.module('./localStt.ts', {
  namedExports: { transcribeLocal: () => stt.next(), warmLocalStt: () => {}, sttState },
})

;(globalThis as Record<string, unknown>).window = {}

let startVoice: typeof import('./voice.ts').startVoice
before(async () => {
  ;({ startVoice } = await import('./voice.ts'))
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
    vad().h.onEnd(new Blob(['x']), 500)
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
