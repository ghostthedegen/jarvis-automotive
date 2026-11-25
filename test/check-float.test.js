import test from 'node:test';
import assert from 'node:assert/strict';
import { panelLayoutProblems } from '../src/check-float.js';
import { initial, reduce } from '../src/pm.js';
import { expandedRect, slotRect, slotsFor, stripTop } from '../src/panels.js';

const IDS = ['summary', 'video', 'preview', 'growth'];
const [w, h] = [1920, 1080];
const opened = () => IDS.reduce((st, id, i) => reduce(reduce(st, { type: 'show', id, slot: slotsFor(4)[i] }), { type: 'settle', id }), initial(IDS));
const rects = (names) => Object.fromEntries(IDS.map((id, i) => [id, slotRect(names[i], w, h)]));
const strip = { x: 460, y: stripTop(h), w: 1000, h: 40 };

test('panels at rest in their default slots pass', () => {
  assert.deepEqual(panelLayoutProblems({ w, h, tier: 'xl', rects: rects(slotsFor(4)), pm: opened(), strip }), []);
});

test('overlapping panels, the core and the strip are reported', () => {
  const pm = opened();
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: { ...rects(slotsFor(4)), video: slotRect('ul', w, h) }, pm, strip }).some((p) => /covers .* header/.test(p)));
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: { ...rects(slotsFor(4)), video: { x: 840, y: 20, w: 340, h: 232 } }, pm, strip }).some((p) => /core/.test(p)));
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: { ...rects(slotsFor(4)), growth: { ...slotRect('lr', w, h), y: stripTop(h) - 100 } }, pm, strip }).some((p) => /strip/.test(p)));
});

test('a moved panel is allowed anywhere reachable, but never over the core', () => {
  let pm = reduce(opened(), { type: 'move', id: 'summary', off: { dx: -60, dy: 120 } });
  const r = rects(slotsFor(4));
  r.summary = { x: 116, y: 750, w: 340, h: 200 };
  delete r.video; delete r.preview; delete r.growth;
  assert.deepEqual(panelLayoutProblems({ w, h, tier: 'xl', rects: r, pm, strip }), []);
  r.summary = { x: 800, y: 40, w: 340, h: 232 };
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: r, pm, strip }).some((p) => /core/.test(p)));
  r.summary = { x: -400, y: 40, w: 340, h: 232 };
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: r, pm, strip }).some((p) => /reachable/.test(p)));
  pm = opened();
});

test('an expanded panel must sit below the caption and above the strip', () => {
  const pm = reduce(opened(), { type: 'expand', id: 'summary' });
  const e = expandedRect(slotRect('ul', w, h), w, h);
  assert.deepEqual(panelLayoutProblems({ w, h, tier: 'xl', rects: { summary: e }, pm, strip }), []);
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: { summary: { ...e, y: 60 } }, pm, strip }).some((p) => /over the core/.test(p)));
  assert.ok(panelLayoutProblems({ w, h, tier: 'xl', rects: { summary: { ...e, h: e.h + 120 } }, pm, strip }).some((p) => /above the strip/.test(p)));
});
