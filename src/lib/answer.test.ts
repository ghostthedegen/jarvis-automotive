import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DETAIL_MARK,
  detailRequest,
  detailTag,
  makeDetailTracker,
  makeSpokenFilter,
  plainAnswer,
  speakable,
  splitAnswer,
} from './answer'

const ANSWER = [
  'Sir, the underboost code is the lead, but nothing is confirmed yet. Start with a smoke test of the intake.',
  DETAIL_MARK,
  'Fault codes reported:',
  '- P0299 [current] Turbocharger underboost [Scanner p2 L9]',
  '',
  'Recommended tests:',
  '1. Smoke test the intake and charge pipes.',
].join('\n')

/** Feed a string in chunks of n, as the stream does, and collect what is spoken. */
function spoken(text: string, n: number): string {
  const f = makeSpokenFilter()
  let out = ''
  for (let i = 0; i < text.length; i += n) out += f.feed(text.slice(i, i + n))
  return out + f.flush()
}

test('splitAnswer separates the spoken summary from the written detail', () => {
  const { summary, detail } = splitAnswer(ANSWER)
  assert.match(summary, /^Sir, the underboost code/)
  assert.ok(!summary.includes(DETAIL_MARK))
  assert.match(detail!, /^Fault codes reported:/)
  assert.match(detail!, /Smoke test the intake/)
})

test('an answer without the marker is all summary', () => {
  assert.deepEqual(splitAnswer('The render is complete, sir.'), { summary: 'The render is complete, sir.', detail: null })
})

test('plainAnswer keeps every written word and drops only the marker', () => {
  const plain = plainAnswer(ANSWER)
  assert.ok(!plain.includes(DETAIL_MARK))
  for (const line of ANSWER.split('\n').filter((l) => l && l !== DETAIL_MARK)) assert.ok(plain.includes(line), line)
})

test('the spoken filter speaks the summary and none of the detail, however the stream is cut', () => {
  for (const n of [1, 2, 3, 5, 7, 13, 1000]) {
    const out = spoken(ANSWER, n)
    assert.equal(out.trim(), splitAnswer(ANSWER).summary, `chunk ${n}`)
  }
})

test('a model that forgets the marker and starts a list still has only its summary spoken', () => {
  const text = 'Two codes are stored, sir.\n- P0299 underboost\n- P0401 EGR flow'
  for (const n of [1, 4, 1000]) assert.equal(spoken(text, n).trim(), 'Two codes are stored, sir.', `chunk ${n}`)
  const headed = 'Two codes are stored, sir.\nPossible causes:\nA boost leak.'
  assert.equal(spoken(headed, 3).trim(), 'Two codes are stored, sir.')
})

test('an ordinary spoken answer passes through whole', () => {
  const text = 'The altitude record is eighty-five thousand feet, sir. Shall I put it on screen?'
  for (const n of [1, 6, 1000]) assert.equal(spoken(text, n), text, `chunk ${n}`)
})

test('the spoken filter does not hold speech back once a line is plainly prose', () => {
  const f = makeSpokenFilter()
  assert.equal(f.feed('Sir, the scan shows two codes. '), 'Sir, the scan shows two codes. ')
})

test('speakable reads the whole written answer without report locations or source tags', () => {
  const s = speakable(ANSWER)
  assert.match(s, /^Sir, the underboost code/)
  assert.match(s, /Fault codes reported\./)
  assert.match(s, /P0299 \[current\] Turbocharger underboost\./)
  assert.match(s, /Smoke test the intake and charge pipes\./)
  assert.ok(!/p2 L9|Scanner|\[DETAIL\]|^-|\n/.test(s), s)
})

test('detailRequest recognises a request about the previous answer', () => {
  for (const t of [
    'more detail',
    'More detail please, Jarvis.',
    'Can you go deeper?',
    'give me the full analysis',
    'tell me more',
    'explain that in more detail',
    'deep analysis on that',
    'elaborate',
  ]) {
    assert.equal(detailRequest(t), 'expand', t)
  }
  for (const t of [
    'read the full explanation',
    'Read it all out, sir.',
    'read me the whole answer aloud',
    'read the rest',
    'can you read the full answer out loud',
    'say everything',
  ]) {
    assert.equal(detailRequest(t), 'read-full', t)
  }
})

test('detailRequest leaves real questions alone', () => {
  for (const t of [
    'tell me more about the EGR valve',
    'what does P0299 mean',
    'read the boost pressure reading',
    'more detail on the turbo actuator vacuum test please',
    'should I replace the turbo',
    'what is the weather',
    '',
  ]) {
    assert.equal(detailRequest(t), null, t)
  }
})

test('the detail tag goes once per setting on the bridge, every turn on the direct path', () => {
  const t = makeDetailTracker()
  assert.equal(t.take('professional', false), detailTag('professional'))
  assert.equal(t.take('professional', false), '')
  assert.equal(t.take('quick', false), detailTag('quick'))
  // A one-off deep answer, then the real setting is restated.
  assert.match(t.take('quick', false, 'deep'), /Deep Analysis — for this answer only/)
  assert.equal(t.take('quick', false), detailTag('quick'))
  t.forget()
  assert.equal(t.take('quick', false), detailTag('quick'))
  const d = makeDetailTracker()
  assert.equal(d.take('professional', true), detailTag('professional'))
  assert.equal(d.take('professional', true), detailTag('professional'))
})
