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

// -- sustained sound that is not the owner: the bed, the soft cap, the stats ------------------

/**
 * A virtual clock for the tests below: setInterval, setTimeout and Date are
 * the fake ones, performance.now follows Date, and `run` advances 20ms at a
 * time (the microphone's own cadence) so a minute of "audio" takes no time.
 */
async function virtual<T>(body: (run: (ms: number, lvl?: number) => Promise<void>) => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1000 })
  Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true })
  const stop = feed()
  const run = async (ms: number, lvl?: number) => {
    if (lvl !== undefined) level = lvl
    for (let t = 0; t < ms; t += 20) {
      mock.timers.tick(20)
      if (t % 200 === 0) await new Promise((r) => setImmediate(r))
    }
    await new Promise((r) => setImmediate(r))
  }
  try {
    return await body(run)
  } finally {
    stop()
    mock.timers.reset()
    delete (performance as unknown as Record<string, unknown>).now
  }
}

type Got = { pcm: Float32Array; ms: number; stats?: { median: number; p90: number; peak: number; closeReason: string } }
const collect = (extra: Partial<Parameters<typeof startVad>[0]> = {}) => {
  const got: Got[] = []
  const starts = { n: 0 }
  const handlers = {
    onStart: () => void starts.n++,
    onEnd: (a: { pcm: Float32Array }, ms: number, _tag?: string, stats?: Got['stats']) => void got.push({ pcm: a.pcm, ms, stats }),
    onLevel: () => {},
    onError: () => {},
    ...extra,
  }
  return { got, starts, handlers }
}

test('onEnd carries the level stats of the sound and how the segment closed', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad(c.handlers)
    await run(1500, 0.001)
    await run(800, 0.2)
    await run(1200, 0.001)
    vad.stop()
    assert.equal(c.got.length, 1)
    const st = c.got[0].stats!
    assert.equal(st.closeReason, 'silence')
    assert.ok(st.median > 0.15 && st.median <= 0.2001, `median ${st.median}`)
    assert.ok(st.p90 >= st.median && st.peak >= st.p90 && st.peak <= 0.2001)
  })
})

test('sustained non-owner sound: once noted as background it stops reopening 20 s recordings, and the bed is forgotten after it is gone', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad({
      ...c.handlers,
      // Voice ID's part: a capped recording is another voice, so teach the detector.
      onEnd: (a, ms, tag, stats) => {
        c.handlers.onEnd(a, ms, tag, stats)
        if (stats) vad.noteBackground(stats.median)
      },
    })
    await run(1500, 0.001)
    await run(60000, 0.03)
    assert.equal(c.got.length, 1, 'one capped recording, then the detector is no longer fooled')
    assert.equal(c.got[0].stats?.closeReason, 'hard-cap')
    assert.ok(vad.meter().bed > 0.02 && vad.meter().bed <= 0.0301, `bed ${vad.meter().bed}`)
    // The sound goes: after BED_RESET_MS of quiet the bed is gone.
    await run(2000, 0.001)
    assert.ok(vad.meter().bed > 0, 'not yet')
    await run(3000, 0.001)
    assert.equal(vad.meter().bed, 0)
    vad.stop()
  })
})

test('over a learned bed: the owner at twice its level opens a segment and it closes when they stop, not at the cap', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad(c.handlers)
    await run(1500, 0.001)
    vad.noteBackground(0.03)
    await run(5000, 0.03)
    assert.equal(c.starts.n, 0, 'the television alone opens nothing')
    await run(3000, 0.06)
    assert.equal(c.starts.n, 1, 'the owner over it does')
    await run(2000, 0.03)
    assert.equal(c.got.length, 1, 'closed when the owner stopped, with the television still on')
    assert.equal(c.got[0].stats?.closeReason, 'silence')
    assert.ok(c.got[0].ms < 6000, `${c.got[0].ms}ms`)
    vad.stop()
  })
})

test('a bed never exceeds its cap, and a level of nothing teaches nothing', async () => {
  await virtual(async (run) => {
    const vad = await startVad(collect().handlers)
    await run(200, 0.001)
    vad.noteBackground(0)
    vad.noteBackground(NaN)
    assert.equal(vad.meter().bed, 0)
    vad.noteBackground(5)
    assert.ok(vad.meter().bed <= 0.08)
    vad.stop()
    assert.equal(vad.meter().bed, 0, 'stopping forgets it')
  })
})

test('soft cap: continuous sound is cut at a short dip once it is 12 s old; the hard cap is still 20 s', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad(c.handlers)
    await run(1500, 0.001)
    await run(12500, 0.2)
    // A dip shorter than the normal 650ms hangover, longer than the soft 250ms.
    await run(400, 0.001)
    await run(600, 0.2)
    assert.equal(c.got.length, 1)
    assert.equal(c.got[0].stats?.closeReason, 'soft-cap')
    const pcm = c.got[0].pcm
    assert.ok(pcm.length < 16000 * 13.8, `${pcm.length} samples: cut at the dip, not later`)
    assert.equal(pcm.at(-1), Math.fround(0.001), 'the cut sample sits in the quiet')
    assert.equal(pcm.at(-3000), Math.fround(0.001), 'a stretch of quiet, not mid-sound')
    // Without a dip nothing cuts early: the hard cap.
    await run(1000, 0.001)
    c.got.length = 0
    await run(25000, 0.2)
    assert.equal(c.got[0].stats?.closeReason, 'hard-cap')
    assert.ok(c.got[0].ms >= 19900 && c.got[0].ms < 20200, `${c.got[0].ms}ms`)
    vad.stop()
  })
})

test('a young segment still needs the full 650ms of quiet: a short dip does not split a sentence', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad(c.handlers)
    await run(1500, 0.001)
    await run(3000, 0.2)
    await run(400, 0.001)
    await run(2000, 0.2)
    await run(1200, 0.001)
    assert.equal(c.got.length, 1)
    vad.stop()
  })
})

test('meter().segPeak is the loudest the open segment has been, and starts again with the next', async () => {
  await virtual(async (run) => {
    const c = collect()
    const vad = await startVad(c.handlers)
    await run(1500, 0.001)
    assert.equal(vad.meter().segPeak, 0)
    await run(600, 0.2)
    const peak = vad.meter().segPeak
    assert.ok(peak > 0.1 && peak <= 0.2001, `peak ${peak}`)
    await run(1500, 0.001)
    assert.equal(vad.meter().segPeak, 0, 'reset when the segment closed')
    await run(600, 0.03)
    assert.ok(vad.meter().segPeak < peak, 'the next segment is measured on its own')
    vad.stop()
  })
})
