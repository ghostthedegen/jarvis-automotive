import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DETAIL_MARK } from '../answer'
import { buildResult } from './blocks'
import { createWalker, walkSteps, type Walk } from './walkthrough'

const RESULT = buildResult(
  [
    'The underboost code is the lead, sir. See https://example.com for the diagram.',
    DETAIL_MARK,
    'Fault codes:',
    '- P0299 Turbocharger underboost',
    'Safety:',
    '- Let the engine cool first.',
    'Tests:',
    '1. Smoke test the intake.',
    '2. Check the vane actuator.',
    'References:',
    '- Workshop manual, boost control',
  ].join('\n'),
  { requestId: 'r1', final: true },
)

/** A speaker whose sentences finish only when the test says so. */
function fakeSpeech() {
  const said: string[] = []
  const pending: { resolve: () => void; cancelled: boolean }[] = []
  return {
    said,
    pending,
    speak(text: string) {
      said.push(text)
      let resolve!: () => void
      const done = new Promise<void>((r) => (resolve = r))
      const p = { resolve, cancelled: false }
      pending.push(p)
      return {
        done,
        cancel: () => {
          p.cancelled = true
          resolve()
        },
      }
    },
    /** Let the sentence in progress finish. */
    async finish() {
      const p = pending[pending.length - 1]
      p.resolve()
      await new Promise((r) => setTimeout(r, 0))
    },
  }
}

function setup(voice = true) {
  const speech = fakeSpeech()
  const states: (Walk | null)[] = []
  const ends: string[] = []
  const audio = { on: voice }
  let releases = 0
  const w = createWalker({
    speak: (t) => speech.speak(t),
    voice: () => audio.on,
    onChange: (s) => states.push(s),
    onEnd: (how) => ends.push(how),
    onRelease: () => releases++,
  })
  return { w, speech, states, ends, audio, releases: () => releases }
}

test('the steps: each block, checklist a step at a time, sources not read, links never spoken', () => {
  const steps = walkSteps(RESULT)
  const kinds = steps.map((s) => RESULT.blocks.find((b) => b.id === s.blockId)!.kind)
  assert.deepEqual(kinds, ['answer', 'diagnosis', 'checklist', 'checklist', 'checklist'])
  assert.deepEqual(steps.slice(2).map((s) => s.item), [null, 0, 1])
  assert.ok(steps.every((s) => !s.text.includes('http')))
  assert.ok(!steps.some((s) => /Workshop manual/.test(s.text)))
})

test('highlight and speech stay in step: the lit block is the one being spoken', async () => {
  const { w, speech } = setup()
  w.start(RESULT)
  const steps = walkSteps(RESULT)
  for (let i = 0; i < steps.length; i++) {
    const st = w.state()!
    assert.equal(st.index, i)
    assert.equal(st.status, 'playing')
    assert.equal(speech.said[i], steps[i].text, `step ${i} spoke its own text`)
    await speech.finish()
  }
  assert.equal(w.state()?.status, 'done')
})

test('it only advances when the speech has finished', async () => {
  const { w } = setup()
  w.start(RESULT)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(w.state()?.index, 0)
})

test('pause keeps the place; resume repeats that block; next and previous move', async () => {
  const { w, speech } = setup()
  w.start(RESULT)
  await speech.finish()
  assert.equal(w.state()?.index, 1)
  w.pause()
  assert.equal(w.state()?.status, 'paused')
  assert.equal(speech.pending[1].cancelled, true)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(w.state()?.index, 1, 'a cancelled sentence does not advance')
  w.resume()
  assert.equal(speech.said[2], speech.said[1])
  w.next()
  assert.equal(w.state()?.index, 2)
  w.previous()
  assert.equal(w.state()?.index, 1)
})

test('barge-in: "Hi Jarvis" stops the speech, keeps the place, and a stale playback cannot move it', async () => {
  const { w, speech, ends } = setup()
  w.start(RESULT)
  w.interrupted()
  assert.equal(w.state()?.status, 'paused')
  assert.equal(w.state()?.index, 0)
  // The interrupted sentence settles late: ignored.
  speech.pending[0].resolve()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(w.state()?.index, 0)
  assert.deepEqual(ends, [])
  w.next()
  assert.equal(w.state()?.index, 1)
})

test('stop ends it and says so once; dismiss ends it quietly', () => {
  const a = setup()
  a.w.start(RESULT)
  a.w.stop()
  assert.equal(a.w.state(), null)
  assert.deepEqual(a.ends, ['stopped'])
  const b = setup()
  b.w.start(RESULT)
  b.w.dismiss()
  assert.equal(b.w.state(), null)
  assert.deepEqual(b.ends, [])
})

test('with Voice Response off nothing is spoken and nothing moves on its own', async () => {
  const { w, speech } = setup(false)
  w.start(RESULT)
  assert.equal(speech.said.length, 0)
  assert.equal(w.state()?.status, 'paused')
  w.next()
  assert.equal(w.state()?.index, 1)
  assert.equal(speech.said.length, 0)
})

test('voice going off mid-walk hands the conversation back instead of holding it silently', async () => {
  const { w, speech, audio, releases, ends } = setup()
  w.start(RESULT)
  assert.equal(releases(), 0)
  // Voice Response switched off: the sentence is cut, and the next step finds nothing to say.
  audio.on = false
  speech.pending[0].cancelled = true
  speech.pending[0].resolve()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(w.state()?.status, 'paused')
  assert.equal(releases(), 1, 'released, so the microphone is not left guarding')
  assert.deepEqual(ends, [])
})

test('pausing releases; being cut off does not (whoever cut it off decides)', () => {
  const a = setup()
  a.w.start(RESULT)
  a.w.pause()
  assert.equal(a.releases(), 1)
  a.w.pause()
  assert.equal(a.releases(), 1, 'pausing a paused walk changes nothing')
  const b = setup()
  b.w.start(RESULT)
  b.w.interrupted()
  b.w.dismiss()
  assert.equal(b.releases(), 0)
})

test('nothing to walk through', () => {
  const { w } = setup()
  assert.equal(w.start({ ...RESULT, blocks: [] }), false)
  assert.equal(w.state(), null)
})
