import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityLine, applyEvent, INITIAL_LIFECYCLE, newRequestId, progressLabel, requestSeq, type LifecycleState } from './lifecycle'

const at = 1000

function started(id = newRequestId()): { id: string; s: LifecycleState } {
  return { id, s: applyEvent(INITIAL_LIFECYCLE, { type: 'request_received', requestId: id, input: 'voice', text: 'P0299 on a 320d', at }) }
}

test('request ids are issued in order', () => {
  const a = newRequestId()
  const b = newRequestId()
  assert.ok(requestSeq(b) > requestSeq(a))
  assert.equal(requestSeq('nonsense'), 0)
})

test('every event carries the request id; an unknown id changes nothing', () => {
  const { s } = started()
  const other = applyEvent(s, { type: 'task_started', requestId: 'r999999', label: 'Searching the web', source: 'WebSearch', at })
  assert.equal(other, s)
})

test('stale responses: an older request can never replace a newer one', () => {
  const old = newRequestId()
  const fresh = newRequestId()
  let s = applyEvent(INITIAL_LIFECYCLE, { type: 'request_received', requestId: old, input: 'voice', text: 'first', at })
  s = applyEvent(s, { type: 'request_received', requestId: fresh, input: 'voice', text: 'second', at })
  // The first request's late answer and progress arrive after the second began.
  const after = applyEvent(s, { type: 'result_ready', requestId: old, resultId: 'res-old', at })
  assert.equal(after, s)
  assert.equal(applyEvent(s, { type: 'progress_changed', requestId: old, label: 'x', source: 'y', at }), s)
  // And a request that started earlier cannot take over on arrival.
  assert.equal(applyEvent(s, { type: 'request_received', requestId: old, input: 'voice', text: 'first', at }), s)
  assert.equal(s.task?.text, 'second')
})

test('genuine progress: only a real change of state adds a step', () => {
  let { id, s } = started()
  s = applyEvent(s, { type: 'task_started', requestId: id, label: 'Searching the web', source: 'WebSearch', at })
  s = applyEvent(s, { type: 'progress_changed', requestId: id, label: 'Searching the web', source: 'WebSearch', at: at + 1 })
  assert.equal(s.task?.steps.length, 1, 'the same step twice is not progress')
  s = applyEvent(s, { type: 'progress_changed', requestId: id, label: 'Reading the page', source: 'WebFetch', at: at + 2 })
  assert.equal(s.task?.steps.length, 2)
  assert.equal(s.task?.status, 'working')
  assert.equal(activityLine(s.task), 'Reading the page')
})

test('there is no progress without an event: a fresh task says only that it is understanding', () => {
  const { s } = started()
  assert.equal(s.task?.steps.length, 0)
  assert.equal(activityLine(s.task), 'Understanding the request')
})

test('acknowledged once', () => {
  let { id, s } = started()
  s = applyEvent(s, { type: 'acknowledged', requestId: id, line: 'Searching.', at })
  const again = applyEvent(s, { type: 'acknowledged', requestId: id, line: 'Compiling.', at })
  assert.equal(again, s)
  assert.equal(s.task?.acknowledged, 'Searching.')
})

test('cancellation is final: a late answer does not revive the task', () => {
  let { id, s } = started()
  s = applyEvent(s, { type: 'answer_streaming', requestId: id, at })
  s = applyEvent(s, { type: 'cancelled', requestId: id, at })
  assert.equal(s.task?.status, 'cancelled')
  assert.equal(applyEvent(s, { type: 'result_ready', requestId: id, resultId: 'r', at }), s)
  assert.equal(applyEvent(s, { type: 'progress_changed', requestId: id, label: 'x', source: 'y', at }), s)
  assert.equal(activityLine(s.task), 'Stopped')
})

test('tool failure is shown as failure, not replaced by a result', () => {
  let { id, s } = started()
  s = applyEvent(s, { type: 'action_failed', requestId: id, reason: 'The bridge disconnected mid-answer.', at })
  assert.equal(s.task?.status, 'failed')
  assert.equal(applyEvent(s, { type: 'result_ready', requestId: id, resultId: 'r', at }), s)
  assert.match(activityLine(s.task), /^Failed · The bridge disconnected/)
})

test('a record change is only successful after a confirmation was waiting', () => {
  let { id, s } = started()
  // Success out of nowhere is refused.
  assert.equal(applyEvent(s, { type: 'action_succeeded', requestId: id, operation: 'Add customer', at }), s)
  s = applyEvent(s, { type: 'confirmation_required', requestId: id, resultId: 'g1', operation: 'Add customer', at })
  assert.equal(s.task?.status, 'awaiting_confirmation')
  assert.equal(activityLine(s.task), 'Waiting for your confirmation')
  s = applyEvent(s, { type: 'action_succeeded', requestId: id, operation: 'Add customer', at })
  assert.equal(s.task?.status, 'succeeded')
})

test('progress labels come from the real tool name', () => {
  assert.equal(progressLabel('WebSearch'), 'Searching the web')
  assert.equal(progressLabel('WebFetch'), 'Reading the page')
  assert.equal(progressLabel('jarvis · show visuals'), 'Finding reference pictures')
  assert.equal(progressLabel('jarvis_garage · garage action'), 'Checking garage records')
  assert.equal(progressLabel('jarvis_eyes · look'), 'Looking through the camera')
  assert.equal(progressLabel('jarvis_chrome · chrome navigate'), 'Opening the page in the browser')
  assert.equal(progressLabel('jarvis_ui · ui theme'), 'Adjusting the display')
  // Unrecognised tools are named as they are, never dressed up.
  assert.equal(progressLabel('mixpanel · run query'), 'Running mixpanel · run query')
  assert.equal(progressLabel('mcp__thing__lookup_part'), 'Running thing · lookup part')
})
