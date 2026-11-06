import { test, before, mock } from 'node:test'
import assert from 'node:assert/strict'

/**
 * The detector's recording, on a fake audio graph: the real vad.ts deciding
 * when a segment opens and closes, fed samples whose values say where they
 * came from — so a segment can be checked for exactly which audio is in it.
 */

mock.module('./audio.ts', {
  namedExports: {
    getMic: async () => ({ getAudioTracks: () => [{ readyState: 'live' }] }),
    MicReleasedError: class extends Error {},
  },
})

/** What the microphone is "hearing" now: its level, and the value of every sample. */
let level = 0.001
let tapPort: { onmessage: ((e: { data: Float32Array }) => void) | null } | null = null

class FakeNode {
  connect() {}
  disconnect() {}
}
class FakeWorkletNode extends FakeNode {
  port = { onmessage: null as ((e: { data: Float32Array }) => void) | null }
  constructor() {
    super()
    tapPort = this.port
  }
}
class FakeContext {
  sampleRate = 16000
  state = 'running'
  destination = new FakeNode()
  audioWorklet = {
    addModule: async (url: string) => {
      modules.push(url)
    },
  }
  resume() {
    return Promise.resolve()
  }
  close() {
    return Promise.resolve()
  }
  createMediaStreamSource() {
    return new FakeNode()
  }
  createGain() {
    return Object.assign(new FakeNode(), { gain: { value: 1 } })
  }
  createAnalyser() {
    return Object.assign(new FakeNode(), {
      fftSize: 1024,
      smoothingTimeConstant: 0,
      getFloatTimeDomainData: (b: Float32Array) => b.fill(level),
    })
  }
}
/** Worklet modules loaded: the tap must come from our own origin, as a file. */
const modules: string[] = []
const g = globalThis as Record<string, unknown>
g.location = { href: 'http://127.0.0.1:5173/' }
g.AudioContext = FakeContext
g.AudioWorkletNode = FakeWorkletNode

let startVad: typeof import('./vad.ts').startVad
before(async () => {
  ;({ startVad } = await import('./vad.ts'))
})

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The microphone delivering 20ms of samples every 20ms, each set to `level`. */
function feed() {
  const t = setInterval(() => tapPort?.onmessage?.({ data: new Float32Array(320).fill(level) }), 20)
  return () => clearInterval(t)
}

const has = (pcm: Float32Array, v: number) => pcm.some((x) => x === Math.fround(v))

test('a segment opens with the audio from just before the onset: a soft first sound is kept', async () => {
  const got: { pcm: Float32Array; tag?: string }[] = []
  const vad = await startVad({ onStart: () => {}, onEnd: (a, _ms, tag) => got.push({ pcm: a.pcm, tag }), onLevel: () => {}, onError: () => {} })
  const stop = feed()
  try {
    level = 0.001
    await tick(400)
    // The "B" of "Beijing": a soft sound, under the trigger.
    level = 0.004
    await tick(120)
    level = 0.2
    await tick(500)
    level = 0.001
    await tick(900)
  } finally {
    stop()
    vad.stop()
  }
  assert.equal(modules.at(-1), 'http://127.0.0.1:5173/worklets/pcm-tap.js', 'a same-origin file, not an inlined data: URL')
  assert.equal(got.length, 1)
  assert.ok(has(got[0].pcm, 0.004), 'the soft onset is in the segment')
  assert.ok(has(got[0].pcm, 0.2))
  // Pre-roll is bounded: not the whole of the quiet before.
  assert.ok(got[0].pcm.length < 16000 * 2.2, `${got[0].pcm.length} samples`)
})

test('a cut segment and the one after it never share audio, and the tag stays with its own segment', async () => {
  const got: { pcm: Float32Array; tag?: string }[] = []
  const vad = await startVad({ onStart: () => {}, onEnd: (a, _ms, tag) => got.push({ pcm: a.pcm, tag }), onLevel: () => {}, onError: () => {} })
  const stop = feed()
  try {
    level = 0.001
    await tick(400)
    // His voice...
    level = 0.2
    await tick(500)
    // ...cut as he stops, while the user is already talking.
    assert.equal(vad.cut('guard-end'), true)
    level = 0.3
    await tick(600)
    level = 0.001
    await tick(900)
  } finally {
    stop()
    vad.stop()
  }
  assert.equal(got.length, 2)
  const [his, user] = got
  assert.equal(his.tag, 'guard-end')
  assert.equal(user.tag, undefined)
  assert.ok(has(his.pcm, 0.2) && !has(his.pcm, 0.3), 'his segment holds only his audio')
  assert.ok(has(user.pcm, 0.3) && !has(user.pcm, 0.2), "the user's segment has none of his, pre-roll included")
})
