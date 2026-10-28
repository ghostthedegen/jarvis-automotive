import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FOLLOW_SLACK_PX, keepFollowing, nearBottom } from './follow'

test('a log scrolled to the end is at the bottom', () => {
  assert.equal(nearBottom({ scrollTop: 740, scrollHeight: 1000, clientHeight: 260 }), true)
})

test('a log that fits without scrolling is at the bottom', () => {
  assert.equal(nearBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 260 }), true)
})

test('a line or two of new text below the reader still counts as the bottom', () => {
  const end = 1000 - 260
  assert.equal(nearBottom({ scrollTop: end - FOLLOW_SLACK_PX, scrollHeight: 1000, clientHeight: 260 }), true)
  assert.equal(nearBottom({ scrollTop: end - FOLLOW_SLACK_PX - 1, scrollHeight: 1000, clientHeight: 260 }), false)
})

test('a reader scrolled back to the start of a long answer is not followed', () => {
  assert.equal(nearBottom({ scrollTop: 0, scrollHeight: 4000, clientHeight: 260 }), false)
})

test('dragging the log upward stops following, even inside the slack', () => {
  assert.equal(keepFollowing(true, 740, { scrollTop: 730, scrollHeight: 1000, clientHeight: 260 }, true), false)
})

test('the first frame of a smooth wheel scroll upward does not resume following', () => {
  // The wheel handler already stopped it; the frame lands inside the slack.
  assert.equal(keepFollowing(false, 740, { scrollTop: 730, scrollHeight: 1000, clientHeight: 260 }), false)
})

test('the browser moving scrollTop up while the log grows is not the reader', () => {
  assert.equal(keepFollowing(true, 740, { scrollTop: 700, scrollHeight: 1200, clientHeight: 300 }), true)
})

test('scrolling back down to the bottom resumes following', () => {
  assert.equal(keepFollowing(false, 600, { scrollTop: 740 - 10, scrollHeight: 1000, clientHeight: 260 }), true)
})

test('scrolling down but still well above the bottom does not resume following', () => {
  assert.equal(keepFollowing(false, 100, { scrollTop: 300, scrollHeight: 1000, clientHeight: 260 }), false)
})

test('creeping further up inside the slack after following stopped does not resume it', () => {
  assert.equal(keepFollowing(false, 730, { scrollTop: 729.5, scrollHeight: 1000, clientHeight: 260 }), false)
})

test('the browser clamping scrollTop after the content shrank is not the reader scrolling up', () => {
  assert.equal(keepFollowing(true, 740, { scrollTop: 140, scrollHeight: 400, clientHeight: 260 }), true)
})

test('an upward move ending within a pixel of the bottom does not resume following', () => {
  assert.equal(keepFollowing(false, 740, { scrollTop: 739.5, scrollHeight: 1000, clientHeight: 260 }), false)
})

test('resting on the bottom resumes following', () => {
  assert.equal(keepFollowing(false, 740, { scrollTop: 740, scrollHeight: 1000, clientHeight: 260 }), true)
})
