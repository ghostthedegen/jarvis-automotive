import test from 'node:test';
import assert from 'node:assert/strict';
import { cycle, restoreTarget } from '../src/focus.js';

test('Tab and Shift+Tab cycle inside the trap', () => {
  assert.equal(cycle(4, 0, false), 1);
  assert.equal(cycle(4, 3, false), 0);
  assert.equal(cycle(4, 0, true), 3);
  assert.equal(cycle(4, 2, true), 1);
  assert.equal(cycle(4, -1, false), 0);
  assert.equal(cycle(4, -1, true), 3);
  assert.equal(cycle(0, -1, false), -1);
  assert.equal(cycle(1, 0, false), 0);
  const seen = new Set();
  for (let i = 0, at = -1; i < 12; i++) { at = cycle(5, at, false); seen.add(at); }
  assert.equal(seen.size, 5);
});

test('focus restore order: the invoker when still connected, else the fallback, never the body', () => {
  const live = { isConnected: true }; const gone = { isConnected: false }; const off = { isConnected: true, disabled: true };
  assert.equal(restoreTarget(live, gone), live);
  assert.equal(restoreTarget(gone, live), live);
  assert.equal(restoreTarget(off, live), live);
  assert.equal(restoreTarget(null, live), live);
  assert.equal(restoreTarget(gone, gone), null);
  assert.equal(restoreTarget(undefined, undefined), null);
});
