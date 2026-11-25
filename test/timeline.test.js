import test from 'node:test';
import assert from 'node:assert/strict';
import { ENTRY_START, ENTRY_STAGGER, SLOTS, closeTable, openTable, researchAt, sceneAt, stageAt, transition, visuals, freshScene } from '../src/timeline.js';
import { ENTRY_ORDER } from '../src/wall.js';

test('every transition cue list is sorted by time and has unique ids', () => {
  for (const motion of ['full', 'reduce']) for (const auto of [false, true]) {
    for (const name of ['progress', 'ready', 'opening', 'windows', 'closing']) {
      const cues = transition(name, { motion, auto });
      assert.deepEqual(cues.map((c) => c.at), [...cues.map((c) => c.at)].sort((a, b) => a - b), `${name} ${motion}`);
      assert.equal(new Set(cues.map((c) => c.id)).size, cues.length);
    }
  }
});

test('entry: windows start at 260 ms and every 130 ms in entry order; settle at 1700 (full) and 620 (reduced)', () => {
  const o = openTable('full');
  assert.deepEqual(ENTRY_ORDER, ['report', 'summary', 'findings', 'video', 'price', 'growth', 'preview', 'sources', 'recommendation']);
  ENTRY_ORDER.forEach((_, i) => assert.equal(o.pn(i)[0], ENTRY_START + ENTRY_STAGGER * i));
  assert.equal(ENTRY_START, 260); assert.equal(ENTRY_STAGGER, 130);
  assert.equal(o.end, 1700); assert.equal(o.flurryEnd, 420);
  const r = openTable('reduce');
  assert.equal(r.end, 620); assert.equal(r.flurryEnd, 0);
  assert.equal(r.pn(1)[0] - r.pn(0)[0], 40);
  const settle = (m) => transition('opening', { motion: m }).find((c) => c.id === 'settled').at;
  assert.equal(settle('full'), 1700); assert.equal(settle('reduce'), 620);
  assert.ok(!transition('opening', { motion: 'reduce' }).some((c) => c.id === 'flurry-off'));
});

test('exit: bar first, windows in reverse order with a 50 ms stagger, dispose at 760 ms (reduced 300)', () => {
  const c = closeTable('full');
  assert.equal(c.pn(SLOTS - 1)[0], 0); assert.equal(c.pn(0)[0], 400); assert.equal(c.end, 760);
  assert.equal(closeTable('reduce').end, 300);
  assert.equal(transition('closing', { motion: 'full' }).find((x) => x.id === 'dispose').at, 760);
});

test('visuals: nothing at t=0 of opening, everything at its end; the reverse for closing; the flurry only before 420 ms', () => {
  const a = visuals('opening', 0);
  assert.deepEqual([a.bd, a.hd, ...a.pn], [0, 0, ...Array(SLOTS).fill(0)]);
  const b = visuals('opening', 1700);
  assert.deepEqual([b.bd, b.hd, ...b.pn], [1, 1, ...Array(SLOTS).fill(1)]);
  assert.ok(visuals('opening', 300).fl >= 0 && visuals('opening', 900).fl === -1 && visuals('open', 0).fl === -1);
  const c0 = visuals('closing', 0); const c1 = visuals('closing', 760);
  assert.equal(c0.hd, 1); assert.deepEqual(c1.pn, Array(SLOTS).fill(0)); assert.equal(c1.bd, 0);
  assert.deepEqual(visuals('closed', 5).pn, Array(SLOTS).fill(0));
});

test('mid-opening at 900 ms: the first windows are placed, the last are still hidden', () => {
  const v = visuals('opening', 900);
  assert.equal(v.pn[0], 1); assert.ok(v.pn[4] > 0 && v.pn[4] < 1); assert.equal(v.pn[8], 0);
});

test('sceneAt: every state', () => {
  const ids = ENTRY_ORDER;
  assert.equal(sceneAt('before', 'end', { ids }).phase, 'closed');
  assert.equal(sceneAt('progress', 'end', { ids }).cards, 'progress');
  assert.equal(sceneAt('ready', 'end', { ids }).cards, 'ready');
  const op = sceneAt('opening', 900, { ids });
  assert.equal(op.phase, 'opening'); assert.equal(op.cards, 'none'); assert.equal(op.flurry, false);
  assert.equal(sceneAt('opening', 300, { ids }).flurry, true);
  assert.equal(sceneAt('windows', 'end', { ids }).phase, 'open');
  assert.equal(sceneAt('sources', 'end', { ids }).wm.max, 'sources');
  assert.equal(sceneAt('max', 'end', { ids, win: 'price' }).wm.max, 'price');
  assert.equal(sceneAt('max', 'end', { ids, win: 'nope' }).wm.max, 'report');
  assert.deepEqual(sceneAt('walk', 'end', { ids, walkIds: ids, step: 2 }).walk, { step: 1, paused: false, ids });
  assert.equal(sceneAt('walk', 'end', { ids, walkIds: ids, step: 99 }).walk.step, 8);
  assert.equal(sceneAt('closing', 320, { ids }).phase, 'closing');
  assert.equal(sceneAt('closing', 760, { ids }).phase, 'closed');
  assert.deepEqual(freshScene(['a']).wm, { wins: { a: 'open' }, max: null });
});

test('progress card counters: dashes first, deterministic, monotonic; stage labels', () => {
  assert.deepEqual(researchAt(0), { found: null, cited: null, blocks: null });
  let last = -1;
  for (let t = 3000; t <= 60000; t += 1000) { const r = researchAt(t); assert.ok(r.found >= last); last = r.found; }
  assert.deepEqual(researchAt(60000), { found: 42, cited: 37, blocks: 13 });
  assert.deepEqual([0, 12000, 33000, 45000, 54000].map(stageAt), ['planning', 'searching', 'reading', 'cross-checking', 'building']);
});
