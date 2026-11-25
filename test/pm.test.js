import test from 'node:test';
import assert from 'node:assert/strict';
import { chipState, escapeAction, initial, isEmpty, live, minimised, panelSet, reduce, shown } from '../src/pm.js';

const IDS = ['summary', 'video', 'preview', 'growth', 'sources'];
const open = (st, id, slot = 'ul') => reduce(reduce(st, { type: 'show', id, slot }), { type: 'settle', id });

test('every panel starts hidden; nothing is live', () => {
  const st = initial(IDS);
  assert.deepEqual(Object.values(st.panels).map((p) => p.s), IDS.map(() => 'hidden'));
  assert.ok(isEmpty(st));
  assert.deepEqual(shown(st), []);
});

test('show -> appearing -> settle -> open; show only works from hidden or closed', () => {
  let st = reduce(initial(IDS), { type: 'show', id: 'summary', slot: 'ul' });
  assert.equal(st.panels.summary.s, 'appearing');
  assert.equal(st.panels.summary.slot, 'ul');
  assert.equal(reduce(st, { type: 'show', id: 'summary', slot: 'ur' }), st);
  st = reduce(st, { type: 'settle', id: 'summary' });
  assert.equal(st.panels.summary.s, 'open');
  assert.equal(reduce(st, { type: 'settle', id: 'summary' }), st);
});

test('minimise, restore, close, reopen', () => {
  let st = open(initial(IDS), 'video', 'ur');
  st = reduce(st, { type: 'minimise', id: 'video' });
  assert.deepEqual(minimised(st), ['video']);
  assert.equal(chipState(st, 'video'), 'dim');
  assert.equal(reduce(st, { type: 'minimise', id: 'video' }), st);
  st = reduce(st, { type: 'restore', id: 'video' });
  assert.equal(st.panels.video.s, 'open');
  st = reduce(st, { type: 'close', id: 'video' });
  assert.equal(chipState(st, 'video'), 'off');
  assert.equal(reduce(st, { type: 'close', id: 'video' }), st);
  st = reduce(st, { type: 'show', id: 'video', slot: 'ur' });
  assert.equal(st.panels.video.s, 'appearing');
  assert.equal(chipState(st, 'video'), 'on');
});

test('at most one panel is expanded; collapse returns it; minimise or close of the expanded one clears it', () => {
  let st = open(open(initial(IDS), 'summary'), 'video', 'ur');
  st = reduce(st, { type: 'expand', id: 'summary' });
  assert.equal(st.expanded, 'summary');
  st = reduce(st, { type: 'expand', id: 'video' });
  assert.equal(st.expanded, 'video');
  assert.equal(st.panels.summary.s, 'open');
  assert.equal(reduce(st, { type: 'expand', id: 'video' }), st);
  const back = reduce(st, { type: 'collapse' });
  assert.deepEqual([back.expanded, back.panels.video.s], [null, 'open']);
  assert.equal(reduce(back, { type: 'collapse' }), back);
  assert.equal(reduce(st, { type: 'minimise', id: 'video' }).expanded, null);
  assert.equal(reduce(st, { type: 'close', id: 'video' }).expanded, null);
});

test('move stores an offset only for shown panels; the offset survives minimise and restore; a new slot resets it', () => {
  let st = open(initial(IDS), 'summary');
  st = reduce(st, { type: 'move', id: 'summary', off: { dx: 10, dy: -4 } });
  assert.deepEqual(st.panels.summary.off, { dx: 10, dy: -4 });
  st = reduce(reduce(st, { type: 'minimise', id: 'summary' }), { type: 'restore', id: 'summary' });
  assert.deepEqual(st.panels.summary.off, { dx: 10, dy: -4 });
  assert.equal(reduce(initial(IDS), { type: 'move', id: 'summary', off: { dx: 1, dy: 1 } }).panels.summary.off, null);
  st = reduce(reduce(st, { type: 'close', id: 'summary' }), { type: 'show', id: 'summary', slot: 'ur' });
  assert.equal(st.panels.summary.off, null);
});

test('front raises the stacking order; restore, expand and show also come to the front', () => {
  let st = open(open(initial(IDS), 'summary'), 'video', 'ur');
  assert.ok(st.panels.video.z > st.panels.summary.z);
  st = reduce(st, { type: 'front', id: 'summary' });
  assert.ok(st.panels.summary.z > st.panels.video.z);
  assert.equal(reduce(st, { type: 'front', id: 'summary' }), st);
});

test('unknown ids and actions return the same state; __proto__ is not a panel', () => {
  const st = initial(IDS);
  assert.equal(reduce(st, { type: 'show', id: '__proto__' }), st);
  assert.equal(reduce(st, { type: 'show', id: 'nope' }), st);
  assert.equal(reduce(st, { type: 'dance', id: 'summary' }), st);
});

test('Esc: collapse first, then close all', () => {
  let st = open(initial(IDS), 'summary');
  assert.equal(escapeAction(st), 'close-all');
  st = reduce(st, { type: 'expand', id: 'summary' });
  assert.equal(escapeAction(st), 'collapse');
});

test('live = on screen or minimised; the strip never counts closed panels', () => {
  let st = open(open(initial(IDS), 'summary'), 'video', 'ur');
  st = reduce(reduce(st, { type: 'minimise', id: 'video' }), { type: 'close', id: 'summary' });
  assert.deepEqual(live(st), ['video']);
});

test('panelSet: summary, video, article and one chart open first; the rest are strip extras; missing data is simply absent', () => {
  const w = { summary: {}, findings: {}, video: {}, preview: {}, growth: {}, price: {}, sources: {}, recommendation: {} };
  const s = panelSet(w, { conflict: {} });
  assert.deepEqual(s.first, ['summary', 'video', 'preview', 'growth']);
  assert.deepEqual(s.extras, ['findings', 'sources', 'recommendation', 'price', 'conflicts']);
  assert.equal(s.chart, 'growth');
  assert.deepEqual(panelSet({ ...w, video: undefined }, null).first, ['summary', 'preview', 'growth']);
  assert.deepEqual(panelSet({ ...w, growth: undefined }, null).first, ['summary', 'video', 'preview', 'price']);
  const none = panelSet({ summary: {}, sources: {} }, null);
  assert.deepEqual(none.first, ['summary']);
  assert.equal(none.chart, null);
  assert.ok(!panelSet(w, null).all.includes('conflicts'));
});
