import test from 'node:test';
import assert from 'node:assert/strict';
import { contrast, geometryProblems, inter, overlapProblems, over, WORST_BACKDROP, hashText } from '../src/check-wall.js';

test('contrast maths and the worst-case backdrop stay dark', () => {
  assert.ok(Math.abs(contrast([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
  assert.equal(contrast([9, 9, 9], [9, 9, 9]), 1);
  assert.deepEqual(over([0, 0, 0, 1], [255, 255, 255]), [0, 0, 0]);
  assert.ok(WORST_BACKDROP.every((v) => v < 60));
});

test('inter ignores touching edges and sub-pixel slivers; overlapProblems names the pair', () => {
  assert.equal(inter({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), 0);
  assert.equal(inter({ x: 0, y: 0, w: 10, h: 10 }, { x: 9.8, y: 0, w: 10, h: 10 }), 0);
  assert.ok(inter({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }) > 0);
  assert.deepEqual(overlapProblems({ a: { x: 0, y: 0, w: 10, h: 10 }, b: { x: 5, y: 5, w: 10, h: 10 }, c: { x: 20, y: 0, w: 5, h: 5 } }), ['windows overlap: a / b']);
});

test('geometryProblems allows 1px and flags drift or unplanned windows', () => {
  const want = { a: { x: 10, y: 10, w: 100, h: 50 } };
  assert.deepEqual(geometryProblems({ a: { x: 10.8, y: 10, w: 100, h: 50 } }, want), []);
  assert.equal(geometryProblems({ a: { x: 12, y: 10, w: 100, h: 50 } }, want).length, 1);
  assert.deepEqual(geometryProblems({ z: { x: 0, y: 0, w: 1, h: 1 } }, want), ['z: no planned rect']);
});

test('hashText is stable and sensitive', async () => {
  assert.equal(await hashText('abc'), await hashText('abc'));
  assert.notEqual(await hashText('abc'), await hashText('abd'));
});
