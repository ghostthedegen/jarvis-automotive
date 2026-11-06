import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildProfile,
  clampThreshold,
  cosine,
  decide,
  DEFAULT_THRESHOLD,
  ENROL_MIN_CLIPS,
  MIN_VOICED_S,
  validProfile,
  profileNeedsEnrol,
  PROFILE_AUDIO,
} from './speaker.ts'
import { SPEAKER_MODEL } from './speakerModel.ts'
import { concat, lastSamples, speechFocus, voiced, wavBlob, to16k } from './pcm.ts'

/**
 * Voice ID's decisions, on numbers rather than voices. Whether the model
 * tells real people apart is measured elsewhere (Settings → Voice ID → Check
 * accuracy, through the real microphone); this is what the app does with
 * a score once it has one.
 */

/** A unit vector near `base`, `noise` apart. Deterministic. */
function near(base: number[], noise: number, seed: number): number[] {
  const v = base.map((x, i) => x + noise * Math.sin(seed * 7.13 + i * 1.71))
  const n = Math.hypot(...v)
  return v.map((x) => x / n)
}
const voiceA = Array.from({ length: 256 }, (_, i) => Math.sin(i * 0.37))
const voiceB = Array.from({ length: 256 }, (_, i) => Math.cos(i * 0.91 + 1))

test('a score at or over the threshold is the enrolled voice; under it is not', () => {
  assert.equal(decide(0.41, 1.2, 0.4), 'match')
  assert.equal(decide(0.4, 1.2, 0.4), 'match')
  assert.equal(decide(0.39, 1.2, 0.4), 'mismatch')
  assert.equal(decide(-0.2, 3, 0.4), 'mismatch')
})

test('too little speech is not judged either way, and no score is not a match', () => {
  assert.equal(decide(0.9, MIN_VOICED_S - 0.01, 0.4), 'too-short', 'a high score on a blip is still not trusted')
  assert.equal(decide(null, 2, 0.4), 'unavailable')
  assert.equal(decide(Number.NaN, 2, 0.4), 'unavailable')
})

test('cosine similarity', () => {
  assert.equal(Math.round(cosine(voiceA, voiceA) * 1000), 1000)
  assert.ok(Math.abs(cosine(voiceA, voiceB)) < 0.2)
  assert.equal(cosine([0, 0], [1, 0]), 0, 'a zero vector matches nothing')
})

test('enrolment: phrases that agree make a profile close to the voice', () => {
  const phrases = [1, 2, 3, 4, 5, 6].map((k) => near(voiceA, 0.3, k))
  const p = buildProfile(phrases)
  assert.ok(p.ok)
  if (!p.ok) return
  assert.equal(p.kept.length, 6)
  assert.ok(cosine(p.vector, voiceA) > 0.95)
  assert.ok(Math.abs(Math.hypot(...p.vector) - 1) < 1e-9, 'unit length')
})

test('enrolment: a phrase in another voice is left out, not averaged in', () => {
  const phrases = [1, 2, 3, 4, 5, 6].map((k) => near(voiceA, 0.3, k))
  phrases.splice(2, 0, near(voiceB, 0.1, 9))
  const p = buildProfile(phrases)
  assert.ok(p.ok)
  if (!p.ok) return
  assert.ok(!p.kept.includes(2), 'the odd one out')
  assert.equal(p.kept.length, 6)
})

test('enrolment: too few usable phrases, or too many disagreeing, is refused', () => {
  const few = buildProfile([1, 2, 3].map((k) => near(voiceA, 0.3, k)))
  assert.equal(few.ok, false)
  const mixed = buildProfile([
    ...[1, 2, 3].map((k) => near(voiceA, 0.2, k)),
    ...[4, 5, 6].map((k) => near(voiceB, 0.2, k)),
  ])
  assert.equal(mixed.ok, false, 'two voices are not one profile')
  assert.ok(ENROL_MIN_CLIPS >= 5)
})

test('a stored profile is checked before it is trusted', () => {
  const good = { v: 1, model: SPEAKER_MODEL, vector: voiceA.map((x) => x / 16), clips: 6, threshold: 0.45, enrolledAt: 'x' }
  assert.deepEqual(validProfile(good), good)
  assert.equal(validProfile({ ...good, model: 'another-model' }), null, 'signatures from another model are not comparable')
  assert.equal(validProfile({ ...good, vector: [1, 2] }), null)
  assert.equal(validProfile({ ...good, vector: voiceA.map(() => Number.POSITIVE_INFINITY) }), null)
  assert.equal(validProfile(null), null)
  assert.equal(validProfile({ ...good, threshold: 'high' })?.threshold, DEFAULT_THRESHOLD)
  assert.equal(clampThreshold(0.01), 0.25)
  assert.equal(clampThreshold(0.99), 0.75)
  assert.equal(clampThreshold(0.4321), 0.43)
})

test('pcm: chunks joined, and the last n samples taken across chunk edges', () => {
  const a = Float32Array.from([1, 2, 3])
  const b = Float32Array.from([4, 5])
  assert.deepEqual(Array.from(concat([a, b])), [1, 2, 3, 4, 5])
  assert.deepEqual(Array.from(lastSamples([a, b], 3)), [3, 4, 5])
  assert.deepEqual(Array.from(lastSamples([a, b], 99)), [1, 2, 3, 4, 5], 'no more than is held')
  assert.deepEqual(Array.from(lastSamples([a, b], 0)), [])
  assert.equal(lastSamples([a], 2).buffer === a.buffer, false, 'a copy, not a view')
})

test('pcm: the voice check sees the speech, not the quiet around it', () => {
  const sr = 16000
  const quiet = new Float32Array(sr) // 1s of near-silence
  for (let i = 0; i < quiet.length; i++) quiet[i] = 0.0005 * Math.sin(i)
  const speech = new Float32Array(sr / 2) // 0.5s of "voice"
  for (let i = 0; i < speech.length; i++) speech[i] = 0.3 * Math.sin((i * 2 * Math.PI * 180) / sr)
  const clip = concat([quiet, speech, quiet])
  const v = voiced(clip)
  // Half a second of speech, plus at most a 20ms frame either side.
  assert.ok(v.length >= 0.5 * sr && v.length <= 0.5 * sr + 2 * 320, `${v.length} samples kept`)
  assert.equal(voiced(new Float32Array(100)).length, 0)
})

test('pcm: 16kHz audio is not resampled; a WAV for the bridge is well formed', async () => {
  const pcm = Float32Array.from([0, 0.5, -0.5, 1, -1])
  assert.equal(await to16k({ pcm, rate: 16000 }), pcm)
  const wav = new Uint8Array(await wavBlob(pcm, 16000).arrayBuffer())
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF')
  assert.equal(new TextDecoder().decode(wav.slice(8, 12)), 'WAVE')
  const dv = new DataView(wav.buffer)
  assert.equal(dv.getUint32(24, true), 16000)
  assert.equal(dv.getUint32(40, true), pcm.length * 2)
  assert.equal(dv.getInt16(44 + 3 * 2, true), 0x7fff)
  assert.equal(dv.getInt16(44 + 4 * 2, true), -0x8000)
})

import { ratesAt, suggestThreshold } from './speaker.ts'

test('Check accuracy: rates at a threshold, and a threshold suggested from both', () => {
  const you = [0.62, 0.55, 0.48, 0.71, null]
  const tv = [0.05, 0.12, 0.31, 0.22, 0.18]
  assert.deepEqual(ratesAt(you, tv, 0.4), { missed: 0.2, falseAccept: 0 })
  assert.deepEqual(ratesAt(you, tv, 0.3), { missed: 0.2, falseAccept: 0.2 })
  const t = suggestThreshold(you, tv)!
  // Lets no television through and misses only the unscorable clip: anywhere in 0.32..0.48; the middle.
  assert.equal(t, 0.4)
  assert.equal(suggestThreshold([], tv), null, 'nothing from the user, nothing to suggest')
  assert.equal(suggestThreshold(you, []), null)
})

import { claimCapture, releaseCapture, speakerState } from './speaker.ts'

test('capture ownership: a stale capture stopping late cannot end a newer one', () => {
  const a = claimCapture()
  const b = claimCapture()
  assert.equal(releaseCapture(a), false, 'A was cancelled while starting; its late stop changes nothing')
  assert.equal(speakerState.capturing, true, 'B still suppresses the voice loop')
  assert.equal(releaseCapture(b), true)
  assert.equal(speakerState.capturing, false)
})

/** A tone's strength in a clip, by correlation, away from the edges. */
function toneLevel(x: Float32Array, hz: number, rate: number): number {
  const from = Math.floor(x.length * 0.1)
  const to = Math.floor(x.length * 0.9)
  let re = 0
  let im = 0
  for (let i = from; i < to; i++) {
    re += x[i] * Math.cos((2 * Math.PI * hz * i) / rate)
    im += x[i] * Math.sin((2 * Math.PI * hz * i) / rate)
  }
  return (2 * Math.hypot(re, im)) / (to - from)
}
const tone = (hz: number, rate: number, seconds = 1, level = 0.5) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate))
const dB = (v: number, ref = 0.5) => 20 * Math.log10(Math.max(v, 1e-9) / ref)

test('to16k: sound above 8kHz is removed, not folded into the speech band', async () => {
  for (const rate of [48000, 44100]) {
    for (const hz of [9000, 10000, 12000, 14000, 18000]) {
      const out = await to16k({ pcm: tone(hz, rate), rate })
      const folded = hz % 16000 > 8000 ? 16000 - (hz % 16000) : hz % 16000
      assert.ok(dB(toneLevel(out, folded, 16000)) < -60, `${hz}Hz at ${rate}: ${dB(toneLevel(out, folded, 16000)).toFixed(1)}dB at ${folded}Hz`)
    }
  }
  // The check itself sees the old fault: what the old path did at 48kHz (it was
  // measured in Chromium at 0dB) is every third sample, and that fails here.
  const pcm = tone(12000, 48000)
  const decimated = Float32Array.from({ length: pcm.length / 3 }, (_, i) => pcm[i * 3])
  assert.ok(dB(toneLevel(decimated, 4000, 16000)) > -1)
})

test('to16k: speech frequencies keep their level; length, timing and range are right', async () => {
  for (const rate of [48000, 44100, 96000, 22050, 8000]) {
    const top = Math.min(rate, 16000) / 2
    for (const hz of [300, 1000, 3000].filter((f) => f < top * 0.8)) {
      const out = await to16k({ pcm: tone(hz, rate), rate })
      assert.ok(Math.abs(dB(toneLevel(out, hz, 16000))) < 0.1, `${hz}Hz at ${rate}: ${dB(toneLevel(out, hz, 16000)).toFixed(2)}dB`)
      assert.equal(out.length, Math.ceil((rate * 16000) / rate))
    }
  }
  assert.ok(Math.abs(dB(toneLevel(await to16k({ pcm: tone(6000, 48000), rate: 48000 }), 6000, 16000))) < 0.5)
  // A click stays where it was: the filter's delay is taken out.
  const click = new Float32Array(48000)
  click[24000] = 1
  const out = await to16k({ pcm: click, rate: 48000 })
  let at = 0
  for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[at])) at = i
  assert.equal(at, 8000)
  // Full scale stays in range, near enough; nothing bad comes out of bad input.
  const loud = await to16k({ pcm: tone(1000, 48000, 1, 1), rate: 48000 })
  assert.ok(loud.every((v) => Math.abs(v) <= 1.01))
  const bad = tone(1000, 48000, 0.2)
  bad[100] = NaN
  bad[200] = Infinity
  assert.ok((await to16k({ pcm: bad, rate: 48000 })).every(Number.isFinite))
  assert.equal((await to16k({ pcm: new Float32Array(0), rate: 48000 })).length, 1)
})

const sr = 16000
const silence = (s: number) => new Float32Array(Math.round(sr * s))
const quietNoise = (s: number) => Float32Array.from({ length: Math.round(sr * s) }, (_, i) => 0.0005 * Math.sin(i * 1.7))
const word = (s: number, level = 0.3) => tone(180, sr, s, level)

test('speech focus: quiet before the speech goes, keeping the lead; the short command stays whole', () => {
  const f = speechFocus(concat([quietNoise(3), word(0.5), quietNoise(0.65)]))
  assert.equal(f.regions, 1)
  assert.ok(Math.abs(f.speechS - 0.5) < 0.05, `${f.speechS}s speech`)
  assert.ok(Math.abs(f.leadS - 0.35) < 0.021)
  assert.ok(Math.abs(f.tailS - 0.65) < 0.021)
  assert.ok(Math.abs(f.sentS - 1.5) < 0.05, `${f.sentS}s sent`)
  assert.ok(Math.abs(f.totalS - 4.15) < 0.01)
})

test('speech focus: leading quiet only, and trailing quiet only', () => {
  assert.ok(speechFocus(concat([quietNoise(4), word(1)])).sentS < 1.45)
  const t = speechFocus(concat([word(1), quietNoise(4)]))
  assert.ok(t.sentS < 1.7 && t.sentS > 1.6, `${t.sentS}s sent`)
  assert.equal(t.leadS, 0)
})

test('speech focus: a soft first sound under the bar is kept by the lead', () => {
  // A breathy "H": far under the bar, just before the word.
  const soft = tone(2000, sr, 0.12, 0.01)
  const pcm = concat([quietNoise(2), soft, word(0.5)])
  const f = speechFocus(pcm)
  // The loud word starts a full 0.12s of soft sound into what is sent, at least.
  const wordAt = f.pcm.findIndex((v) => Math.abs(v) > 0.05)
  assert.ok(wordAt >= 0.12 * sr, `the word starts ${wordAt / sr}s in: the soft sound is before it`)
  // And samples are the recording's own, in order, untouched.
  const at = pcm.length - f.pcm.length
  assert.deepEqual(f.pcm, pcm.subarray(at))
})

test('speech focus: a pause inside a sentence stays, a long one shortened, nothing spoken lost', () => {
  const short = speechFocus(concat([word(0.5), quietNoise(0.4), word(0.5)]))
  assert.equal(short.regions, 1, 'a pause within the allowance is the same region')
  assert.ok(Math.abs(short.sentS - 1.4) < 0.05, `${short.sentS}s`)
  const long = speechFocus(concat([word(0.5), quietNoise(2), word(0.6)]))
  assert.equal(long.regions, 2)
  assert.ok(Math.abs(long.speechS - 1.1) < 0.05)
  assert.ok(Math.abs(long.sentS - 1.6) < 0.05, `${long.sentS}s: both words and half a second between`)
})

test('speech focus: a click, then quiet, then the speech: the quiet is what goes', () => {
  const f = speechFocus(concat([word(0.1), quietNoise(2), word(0.8)]))
  assert.equal(f.regions, 2)
  assert.ok(f.sentS < 1.45, `${f.sentS}s`)
})

test('speech focus: steady noise is not taken for speech, and speech with no quiet is left alone', () => {
  const n = 0.03
  const noise = (s: number) => Float32Array.from({ length: Math.round(sr * s) }, (_, i) => n * Math.sin(i * 1.7))
  const f = speechFocus(concat([noise(2), word(0.8, 0.3), noise(0.3)]))
  assert.ok(f.sentS < 1.5, `${f.sentS}s of 3.1s sent`)
  // A television, or anyone, talking throughout: all of it goes. It cannot be separated.
  const talk = Float32Array.from({ length: sr * 4 }, (_, i) => 0.2 * Math.sin(i * 0.2) * (0.6 + 0.4 * Math.sin((i / sr) * 6)))
  assert.ok(speechFocus(talk).sentS > 3.9)
})

test('an older profile is recognised, kept as it is, and only asked to re-enrol', () => {
  const vector = Array.from({ length: 256 }, (_, i) => Math.sin(i) / 12)
  const old = { v: 1 as const, model: SPEAKER_MODEL, vector, clips: 7, threshold: 0.31, enrolledAt: '2026-11-05T15:03:28.000Z' }
  const read = validProfile(old)!
  assert.deepEqual(read, old, 'not migrated: no marker is added, the threshold is untouched')
  assert.equal(profileNeedsEnrol(read), true)
  const fresh = validProfile({ ...old, audio: PROFILE_AUDIO })!
  assert.equal(fresh.audio, PROFILE_AUDIO)
  assert.equal(profileNeedsEnrol(fresh), false)
  assert.equal(profileNeedsEnrol({ audio: PROFILE_AUDIO - 1 }), true)
})

test('speech focus: a recording already in good shape is sent exactly as it came', () => {
  const pcm = concat([quietNoise(0.3), word(0.6), quietNoise(0.65)])
  const f = speechFocus(pcm)
  assert.deepEqual(f.pcm, pcm)
  assert.notEqual(f.pcm.buffer, pcm.buffer)
  assert.equal(f.sentS, f.totalS)
  // The last, short frame is not lost either.
  const odd = concat([quietNoise(0.3), word(0.6), new Float32Array(319).fill(0.2)])
  assert.equal(speechFocus(odd).pcm.length, odd.length)
  const trimmed = speechFocus(concat([quietNoise(2), word(0.6), new Float32Array(319).fill(0.2)]))
  assert.equal((trimmed.pcm.length - 319) % 320 === 0 || trimmed.pcm.at(-1) === Math.fround(0.2), true)
  assert.equal(trimmed.pcm.at(-1), Math.fround(0.2))
})

test('speech focus: a quiet word between loud ones is never taken out', () => {
  const pcm = concat([word(0.5), word(1, 0.012), word(0.5)])
  const sent = speechFocus(concat([quietNoise(0.3), pcm, quietNoise(0.65)])).sentS
  assert.ok(Math.abs(sent - 2.95) < 0.05, `${sent}s of 2.95s sent`)
})

test('speech focus: a quieter voice is not taken for a steady noise', () => {
  // Rising and falling like speech, 12dB under the louder voice after it.
  const quietVoice = Float32Array.from({ length: sr * 6 }, (_, i) => (0.01 + 0.08 * Math.abs(Math.sin((i / sr) * 7))) * Math.sin(i * 0.2))
  assert.ok(speechFocus(concat([quietVoice, word(0.6)])).sentS > 6, 'all of it goes, as it does to Voice ID')
})

test('speech focus: nothing that stands out, or too little to judge, is passed on as it came', () => {
  const zero = speechFocus(silence(1))
  assert.equal(zero.speechS, 0)
  assert.equal(zero.regions, 0)
  assert.equal(zero.pcm.length, sr)
  const tiny = new Float32Array(100)
  const f = speechFocus(tiny)
  assert.equal(f.pcm.length, 100)
  assert.notEqual(f.pcm, tiny, 'a new array: the transcriber takes ownership of it')
})
