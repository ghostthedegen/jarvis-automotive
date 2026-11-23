import { test } from 'node:test'
import assert from 'node:assert/strict'
import { retryInPieces, scanForWake, wakeIn, type PieceTranscriber } from './voicePieces.ts'

/** Speech-like bursts separated by pauses: `bursts` of 2 s with 0.6 s of quiet between. */
function talk(bursts: number, level = 0.1): Float32Array {
  const parts: Float32Array[] = []
  for (let b = 0; b < bursts; b++) {
    parts.push(Float32Array.from({ length: 32000 }, (_, i) => level * (i % 2 ? 1 : -1)))
    parts.push(new Float32Array(9600).fill(0.0002))
  }
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const never = () => false

test('wakeIn: greeting and name only; never the bare name', () => {
  assert.equal(wakeIn('Hey Jarvis what time is it', false), 'what time is it')
  assert.equal(wakeIn('Hi Jarvis', false), '')
  assert.equal(wakeIn('Jarvis turn on the lights', false), null)
  assert.equal(wakeIn('Jarvis', true), null)
  assert.equal(wakeIn('and then he said hey jarvis stop', true), 'stop')
  assert.equal(wakeIn('and then he said hey jarvis stop', false), null, 'no lead words outside a foreground piece')
})

test('scanForWake: a short recording is transcribed once, whole', async () => {
  const sent: number[] = []
  const tr: PieceTranscriber = async (p) => (sent.push(p.length), { text: 'Hey Jarvis add a plate' })
  const r = await scanForWake(talk(1), tr, never)
  assert.equal(r.matched, true)
  assert.equal(r.trailing, 'add a plate')
  assert.equal(sent.length, 1)
})

test('scanForWake: television words with no phrase in any piece never match', async () => {
  const tr: PieceTranscriber = async () => ({ text: 'and tonight the detective returns to the village' })
  const r = await scanForWake(talk(8), tr, never)
  assert.equal(r.matched, false)
  assert.equal(r.anyWords, true)
})

test('scanForWake: stopping starts no further transcription', async () => {
  let calls = 0
  const tr: PieceTranscriber = async () => (calls++, { text: 'nothing' })
  const r = await scanForWake(talk(8), tr, () => calls >= 1)
  assert.equal(r.stopped, true)
  assert.equal(calls, 1)
})

test('retryInPieces: a long recording is cut at pauses and the pieces joined', async () => {
  const lens: number[] = []
  let n = 0
  const tr: PieceTranscriber = async (p) => (lens.push(p.length), { text: `part${++n}` })
  const r = await retryInPieces(talk(10), tr, never)
  assert.ok(r.pieces >= 2 && r.pieces <= 6)
  assert.ok(lens.every((l) => l <= 8.5 * 16000), 'no piece longer than the cap')
  assert.equal(r.words, r.pieces)
  assert.match(r.text, /^part1 part2/)
})

test('retryInPieces: a failure or a stop ends it with what it has', async () => {
  const f = await retryInPieces(talk(10), async () => ({ failed: 'stt down' }), never)
  assert.equal(f.failed, 'stt down')
  const s = await retryInPieces(talk(10), async () => ({ text: 'x' }), () => true)
  assert.equal(s.stopped, true)
  assert.equal(s.words, 0)
})
