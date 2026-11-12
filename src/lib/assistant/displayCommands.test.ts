import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchDisplayCommand } from './displayCommands'
import { matchGarageCommand } from '../garage/commands'

const m = (s: string, walking = false) => matchDisplayCommand(s, { walking })

test('present mode: show it / put it on screen', () => {
  for (const s of ['Show me.', 'Show it', 'show it again', 'Put it on screen', 'Jarvis, put that on the screen please', 'bring it back up', 'Show me that again']) {
    assert.deepEqual(m(s), { kind: 'show' }, s)
  }
})

test('open the last report, diagnosis or chart', () => {
  assert.deepEqual(m('Open the last report'), { kind: 'open', which: 'last', target: 'report' })
  assert.deepEqual(m('show me the previous diagnosis'), { kind: 'open', which: 'last', target: 'diagnosis' })
  assert.deepEqual(m('pull up the last chart'), { kind: 'open', which: 'last', target: 'chart' })
  assert.deepEqual(m('open the report for P0299'), { kind: 'open', which: 'query', target: 'report', query: 'p0299' })
  assert.deepEqual(m('find the diagnosis about the BMW from yesterday'), { kind: 'open', which: 'query', target: 'diagnosis', query: 'bmw from yesterday' })
})

test('maximise and restore', () => {
  assert.deepEqual(m('Maximise the chart'), { kind: 'maximise', target: 'chart' })
  assert.deepEqual(m('maximize it'), { kind: 'maximise', target: null })
  assert.deepEqual(m('make it full screen'), { kind: 'maximise', target: null })
  assert.deepEqual(m('restore it'), { kind: 'restore' })
  assert.deepEqual(m('make it smaller'), { kind: 'restore' })
})

test('go back, close, hide the sources, show all, history, sleep', () => {
  assert.deepEqual(m('Go back.'), { kind: 'back' })
  assert.deepEqual(m('Close the report'), { kind: 'close' })
  assert.deepEqual(m('close it'), { kind: 'close' })
  assert.deepEqual(m('Hide the sources'), { kind: 'sources', show: false })
  assert.deepEqual(m('show the sources'), { kind: 'sources', show: true })
  assert.deepEqual(m('show all'), { kind: 'show_all' })
  assert.deepEqual(m('show the history'), { kind: 'navigate', area: 'library' })
  assert.deepEqual(m('Go to sleep.'), { kind: 'sleep' })
  assert.deepEqual(m('Jarvis, go to sleep'), { kind: 'sleep' })
})

test('walk me through it', () => {
  for (const s of ['Walk me through it.', 'take me through the report', 'talk me through that step by step', 'walk me through the checks']) {
    assert.deepEqual(m(s), { kind: 'walkthrough' }, s)
  }
  // Something new to be walked through is a question for the model.
  assert.equal(m('walk me through replacing a clutch'), null)
})

test('walk-through controls only mean something during a walk-through', () => {
  assert.equal(m('next'), null)
  assert.equal(m('pause'), null)
  assert.equal(m('stop'), null)
  assert.deepEqual(m('next', true), { kind: 'walk', step: 'next' })
  assert.deepEqual(m('previous', true), { kind: 'walk', step: 'previous' })
  assert.deepEqual(m('go back', true), { kind: 'walk', step: 'previous' })
  assert.deepEqual(m('pause', true), { kind: 'walk', step: 'pause' })
  assert.deepEqual(m('carry on', true), { kind: 'walk', step: 'resume' })
  assert.deepEqual(m('stop', true), { kind: 'walk', step: 'stop' })
})

test('real questions are never caught', () => {
  for (const s of [
    'Show me how to bleed the brakes',
    'Can you show me where the MAF sensor is on a Golf',
    'What does P0299 mean?',
    'Open eBay',
    'Search eBay for brake pads',
    'Close the bonnet and start the engine, what should I hear?',
    'Why does it go back into limp mode',
    'Explain the report',
    'Next service interval for a 320d',
  ]) {
    assert.equal(m(s), null, s)
  }
})

test('garage confirmations are left to Garage Records', () => {
  for (const s of ['confirm', 'cancel', 'save it', 'yes confirm']) {
    assert.ok(matchGarageCommand(s, { pending: true }), s)
  }
  // App checks garage commands first; "cancel" outside a walk-through is not a display command either.
  assert.equal(m('cancel'), null)
})

test('the redesign brief: every spoken display command is recognised', async () => {
  const { matchGarageCommand } = await import('../garage/commands')
  assert.deepEqual(matchGarageCommand('Open Garage Records'), { kind: 'open' })
  const expect: [string, string][] = [
    ['Show diagnostics', 'navigate'],
    ['Show my last report', 'open'],
    ['Put it on screen', 'show'],
    ['Maximise this', 'maximise'],
    ['Close this', 'close'],
    ['Walk me through it', 'walkthrough'],
    ['Go to sleep', 'sleep'],
  ]
  for (const [said, kind] of expect) assert.equal(matchDisplayCommand(said)?.kind, kind, said)
})
