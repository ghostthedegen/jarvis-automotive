import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeAction, initial, isEmpty, live, minimised, reduce, shown } from '../src/wm.js';

const S = initial(['a', 'b', 'c']);

test('minimise, restore, maximise, close and arrange', () => {
  let s = reduce(S, { type: 'minimise', id: 'a' });
  assert.deepEqual([s.wins.a, minimised(s), shown(s)], ['min', ['a'], ['b', 'c']]);
  s = reduce(s, { type: 'restore', id: 'a' }); assert.equal(s.wins.a, 'open');
  s = reduce(s, { type: 'maximise', id: 'b' }); assert.equal(s.max, 'b');
  s = reduce(s, { type: 'unmaximise' }); assert.equal(s.max, null);
  s = reduce(s, { type: 'close', id: 'c' }); assert.deepEqual(live(s), ['a', 'b']);
  s = reduce(s, { type: 'arrange' }); assert.deepEqual([s.wins.c, s.max], ['open', null]);
});

test('invalid and repeated actions return the same state object', () => {
  assert.equal(reduce(S, { type: 'restore', id: 'a' }), S);
  assert.equal(reduce(S, { type: 'minimise', id: 'zz' }), S);
  assert.equal(reduce(S, { type: 'unmaximise' }), S);
  assert.equal(reduce(S, { type: 'bogus', id: 'a' }), S);
  const m = reduce(S, { type: 'minimise', id: 'a' });
  assert.equal(reduce(m, { type: 'minimise', id: 'a' }), m);
  const x = reduce(S, { type: 'maximise', id: 'a' });
  assert.equal(reduce(x, { type: 'maximise', id: 'a' }), x);
  assert.equal(reduce(x, { type: 'minimise', id: 'a' }), x, 'the maximised window cannot be minimised');
  const c = reduce(S, { type: 'close', id: 'a' });
  assert.equal(reduce(c, { type: 'close', id: 'a' }), c);
  assert.equal(reduce(c, { type: 'maximise', id: 'a' }), c);
  assert.equal(reduce(S, { type: 'maximise', id: '__proto__' }), S);
});

test('closing the maximised window clears the maximise; the last close empties the wall', () => {
  let s = reduce(S, { type: 'maximise', id: 'a' });
  s = reduce(s, { type: 'close', id: 'a' }); assert.equal(s.max, null);
  s = reduce(reduce(s, { type: 'close', id: 'b' }), { type: 'close', id: 'c' });
  assert.equal(isEmpty(s), true);
});

test('Esc priority: maximise, then walkthrough, then close all', () => {
  const x = reduce(S, { type: 'maximise', id: 'a' });
  assert.equal(escapeAction(x, true), 'unmaximise');
  assert.equal(escapeAction(S, true), 'walk-exit');
  assert.equal(escapeAction(S, false), 'close-all');
});
