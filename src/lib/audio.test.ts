import { test } from 'node:test'
import assert from 'node:assert/strict'

type Track = { stopped: boolean; stop(): void }
const makeStream = () => {
  const tracks: Track[] = [{ stopped: false, stop() { this.stopped = true } }]
  return { getTracks: () => tracks, tracks }
}

let resolveNext: ((s: unknown) => void) | null = null
let requests = 0
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: () => {
        requests++
        return new Promise((r) => (resolveNext = r))
      },
    },
  },
})
let contexts = 0
;(globalThis as Record<string, unknown>).AudioContext = class {
  constructor() { contexts++ }
  createMediaStreamSource() { return { connect() {} } }
  createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 8 } }
  close() { return Promise.resolve() }
}

const { getMic, startAnalyser, releaseMic, MicReleasedError } = await import('./audio.ts')

test('a permission granted after Voice Mode went off leaves no live microphone', async () => {
  const mic = getMic()
  const analyser = startAnalyser()
  assert.equal(requests, 1, 'both callers share one request')
  releaseMic()
  const late = makeStream()
  resolveNext!(late)
  await assert.rejects(mic, MicReleasedError)
  await assert.rejects(analyser, MicReleasedError)
  assert.equal(late.tracks[0].stopped, true, 'the late stream is stopped on arrival')
  assert.equal(contexts, 0, 'no analyser is built on it')
})

test('after a release the next request opens a fresh stream and keeps it', async () => {
  const mic = getMic()
  const fresh = makeStream()
  resolveNext!(fresh)
  assert.equal(await mic, fresh)
  assert.equal(await getMic(), fresh, 'reused, not re-requested')
  assert.equal(fresh.tracks[0].stopped, false)
  releaseMic()
  assert.equal(fresh.tracks[0].stopped, true)
})
