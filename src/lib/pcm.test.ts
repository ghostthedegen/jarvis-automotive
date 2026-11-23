import { test } from 'node:test'
import assert from 'node:assert/strict'
import { focusHead } from './pcm.ts'

/** `s` seconds of sound at 16 kHz, with the quiet `quietFirst` seconds before it. */
const rec = (s: number, quietFirst = 0) => {
  const pcm = new Float32Array(Math.round(16000 * (s + quietFirst))).fill(0.0002)
  for (let i = Math.round(16000 * quietFirst); i < pcm.length; i++) pcm[i] = 0.1 * (i % 2 ? 1 : -1)
  return pcm
}

test('focusHead: a recording of the length asked for or less is handed back as it is', () => {
  const pcm = rec(3)
  const h = focusHead(pcm, 4)
  assert.equal(h.whole, true)
  assert.equal(h.pcm, pcm)
  assert.equal(focusHead(rec(4), 4).whole, true)
})

test('focusHead: a long recording is cut to the length asked for, never longer, never invented', () => {
  const pcm = rec(20)
  const h = focusHead(pcm, 4)
  assert.equal(h.whole, false)
  assert.equal(h.pcm.length, 4 * 16000)
  assert.ok(h.pcm.every((v) => Math.abs(v) === Math.fround(0.1)), 'only samples that were in the recording')
})

test('focusHead: quiet before the speech is not part of the head', () => {
  const h = focusHead(rec(20, 3), 4)
  assert.equal(h.pcm.length, 4 * 16000)
  const loudShare = h.pcm.filter((v) => Math.abs(v) > 0.05).length / h.pcm.length
  assert.ok(loudShare > 0.85, `${loudShare} of the head is speech`)
})

test('focusHead: empty, and nothing-to-ask-for, are empty and whole', () => {
  assert.equal(focusHead(new Float32Array(0), 4).pcm.length, 0)
  assert.equal(focusHead(new Float32Array(0), 4).whole, true)
  assert.equal(focusHead(rec(2), 0).pcm.length, 0)
})

test('splitAtPauses: a long recording is cut in a pause, in order, losing and inventing nothing', async () => {
  const { splitAtPauses } = await import('./pcm.ts')
  const parts: Float32Array[] = []
  for (let b = 0; b < 10; b++) {
    parts.push(Float32Array.from({ length: 32000 }, (_, i) => 0.1 * (i % 2 ? 1 : -1)))
    parts.push(new Float32Array(9600).fill(0.0002))
  }
  const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    pcm.set(p, at)
    at += p.length
  }
  const cuts = splitAtPauses(pcm, 8, 3)
  assert.ok(cuts.length >= 3)
  assert.equal(cuts[0][0], 0)
  assert.equal(cuts.at(-1)![1], pcm.length)
  cuts.forEach(([s, e], i) => {
    assert.ok(e > s && (e - s) / 16000 <= 8.5)
    if (i) assert.equal(s, cuts[i - 1][1])
    if (i) assert.ok(pcm[s] === Math.fround(0.0002) || Math.abs(pcm[s]) < 0.01, 'cut inside a pause')
  })
  assert.deepEqual(splitAtPauses(pcm.subarray(0, 5 * 16000), 8, 3).length, 1)
})
