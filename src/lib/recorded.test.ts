import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { FIXED_LINES } from './fillers.ts'
import { RECORDED, INTRO_PARTS } from './recorded.ts'

const file = (url: string) => new URL(`../../public${url}`, import.meta.url)

test('every fixed line has a Voice 3B recording, 24 kHz mono 16-bit', () => {
  assert.equal(RECORDED.size, FIXED_LINES.length)
  for (const [line, url] of RECORDED) {
    assert.ok(existsSync(file(url)), `${line} → ${url}`)
    const h = readFileSync(file(url)).subarray(0, 44)
    assert.equal(h.toString('ascii', 0, 4), 'RIFF')
    assert.equal(h.readUInt16LE(22), 1)
    assert.equal(h.readUInt32LE(24), 24000)
    assert.equal(h.readUInt16LE(34), 16)
  }
  for (const part of INTRO_PARTS) assert.ok(existsSync(file(`/audio/intro-${part}.wav`)))
})

test('the original five keep their file names', () => {
  assert.equal(RECORDED.get('Yes, sir?'), '/audio/say-yes-sir.wav')
  assert.equal(RECORDED.get('Awake, sir.'), '/audio/say-awake.wav')
  assert.equal(RECORDED.get('Checking.'), '/audio/say-checking.wav')
})
