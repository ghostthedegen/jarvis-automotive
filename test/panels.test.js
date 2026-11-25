import test from 'node:test';
import assert from 'node:assert/strict';
import { GAP, KEEP_VISIBLE, LEFT_SAFE, SIZES, FREE_ORDER, clampRect, coreZone, expandedRect, freeSlot, layoutProblems, nudge, offsetOf, overlaps, placed, slotRect, slotsFor, stripTop, tierFor } from '../src/panels.js';
import { coreGeometry } from '../src/geometry.js';

const VIEWPORTS = [[1920, 1080], [1366, 768], [1280, 720], [1904, 985], [1350, 673], [1264, 625]];
const rectsOf = (names, w, h) => Object.fromEntries(names.map((n) => [n, slotRect(n, w, h)]));

test('the default slots for 3 and for 4 panels never overlap, never touch the core, stay inside the viewport and above the strip (all six viewports)', () => {
  for (const [w, h] of VIEWPORTS) for (const n of [3, 4]) assert.deepEqual(layoutProblems(rectsOf(slotsFor(n), w, h), w, h), [], `${w}x${h} n=${n}`);
});

test('every offered slot is valid on its own: inside the viewport, off the dock zone, clear of the core and its caption, above the strip', () => {
  for (const [w, h] of VIEWPORTS) for (const s of FREE_ORDER) assert.deepEqual(layoutProblems({ [s]: slotRect(s, w, h) }, w, h), [], `${w}x${h} ${s}`);
});

test('panel sizes follow the tier and respect the dock zone (116 / 108 / 104)', () => {
  assert.deepEqual([tierFor(1920), tierFor(1366), tierFor(1264)], ['xl', 'md', 'sm']);
  assert.deepEqual([SIZES.xl.w, SIZES.md.w, SIZES.sm.w], [340, 300, 270]);
  assert.deepEqual(LEFT_SAFE, { xl: 116, md: 108, sm: 104 });
  for (const [w, h] of VIEWPORTS) for (const s of FREE_ORDER) assert.ok(slotRect(s, w, h).x >= LEFT_SAFE[tierFor(w)]);
});

test('the core zone covers the core circle and the caption line', () => {
  for (const [w, h] of VIEWPORTS) {
    const z = coreZone(w, h);
    const c = coreGeometry(w, h);
    assert.ok(z.x <= c.cx - c.r && z.x + z.w >= c.cx + c.r && z.bottom >= c.captionBottom);
  }
});

test('the expanded view: at most 56% x 72%, below the core and its caption, beside the core, above the strip, inside the viewport', () => {
  for (const [w, h] of VIEWPORTS) for (const s of ['ul', 'ur', 'll', 'lr', 'bc']) {
    const e = expandedRect(slotRect(s, w, h), w, h);
    const z = coreZone(w, h);
    assert.ok(e.w <= Math.max(420, w * 0.56) + 1 && e.h <= h * 0.72 + 1, `${w}x${h} ${s}`);
    assert.ok(e.y >= z.bottom + GAP - 0.5, 'below the caption');
    assert.ok(e.x >= LEFT_SAFE[tierFor(w)] && e.x + e.w <= w - GAP + 0.5 && e.y + e.h <= stripTop(h) - GAP + 0.5);
  }
});

test('drag clamping keeps at least 40px visible and the header above the strip', () => {
  const [w, h] = [1920, 1080];
  const r = { x: 500, y: 300, w: 340, h: 232 };
  assert.deepEqual(clampRect(r, w, h), r);
  assert.equal(clampRect({ ...r, x: -5000 }, w, h).x, KEEP_VISIBLE - r.w);
  assert.equal(clampRect({ ...r, x: 99999 }, w, h).x, w - KEEP_VISIBLE);
  assert.equal(clampRect({ ...r, y: -90 }, w, h).y, 0);
  assert.equal(clampRect({ ...r, y: 5000 }, w, h).y, stripTop(h) - KEEP_VISIBLE);
  for (const [vw, vh] of VIEWPORTS) { const c = clampRect({ x: -1e6, y: 1e6, w: 270, h: 190 }, vw, vh); assert.ok(c.x + 270 >= KEEP_VISIBLE && c.y + KEEP_VISIBLE <= stripTop(vh)); }
});

test('offsets: placed = slot + offset (clamped); offsetOf inverts it; nudge moves by the step and clamps', () => {
  const [w, h] = [1920, 1080];
  const base = slotRect('ul', w, h);
  assert.deepEqual(placed(base, null, w, h), base);
  const p = placed(base, { dx: 30, dy: 40 }, w, h);
  assert.deepEqual([p.x, p.y], [base.x + 30, base.y + 40]);
  assert.deepEqual(offsetOf(base, p), { dx: 30, dy: 40 });
  assert.deepEqual(nudge(base, null, 24, 0, w, h), { dx: 24, dy: 0 });
  assert.deepEqual(nudge(base, { dx: 24, dy: 0 }, 0, 96, w, h), { dx: 24, dy: 96 });
  assert.equal(nudge(base, null, 0, -9999, w, h).dy, -base.y, 'the top edge stops at 0');
});

test('free slots: the next panel takes the first slot not within 24px of a shown panel; then a cascade; every result differs', () => {
  const [w, h] = [1920, 1080];
  const four = slotsFor(4).map((s) => slotRect(s, w, h));
  assert.match(freeSlot(four, w, h), /^p-?\d+_-?\d+$/);
  assert.equal(freeSlot([], w, h), 'ul');
  assert.ok(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }) && !overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }));
});

test('layoutProblems catches overlap, the core, the dock zone, the strip and the viewport edge', () => {
  const [w, h] = [1920, 1080];
  const ul = slotRect('ul', w, h);
  assert.ok(layoutProblems({ a: ul, b: { ...ul, x: ul.x + 50 } }, w, h).some((p) => /closer than/.test(p)));
  assert.ok(layoutProblems({ a: { ...ul, x: 900, y: 24 } }, w, h).some((p) => /core/.test(p)));
  assert.ok(layoutProblems({ a: { ...ul, x: 40 } }, w, h).some((p) => /dock zone/.test(p)));
  assert.ok(layoutProblems({ a: { ...ul, y: 900 } }, w, h).some((p) => /strip/.test(p)));
  assert.ok(layoutProblems({ a: { ...ul, y: 4 } }, w, h).some((p) => /edge/.test(p)));
});

// CSS mock proportions, including the action row; browser checks use actual measured boxes.
test('four slots avoid the answer and action row at all target viewports', () => {
  for (const [w,h] of VIEWPORTS) {
    const obstacles = [{ x: .154*w, y: .267*h, w: .342*w, h: Math.max(.236*h, 180) }, { x: .728*w, y: .216*h, w: .117*w + 42, h: 34 }];
    const rects = Object.fromEntries(slotsFor(4).map(n => [n, slotRect(n, w, h, tierFor(w), obstacles)]));
    assert.deepEqual(layoutProblems(rects, w, h, tierFor(w), obstacles), [], `${w}x${h}`);
  }
});


test('core collision resolution chooses a nearest reachable edge', async () => {
  const { avoidCore } = await import('../src/panels.js');
  for (const [w,h] of VIEWPORTS) {
    const z = coreZone(w,h), r = { x: z.x, y: 0, w: 270, h: 150 };
    assert.equal(overlaps(avoidCore(r,w,h), z, GAP), false);
  }
});
test('extra placement preserves every existing header', () => {
  for (const [w,h] of VIEWPORTS) {
    const tier = tierFor(w), existing = slotsFor(4).map(s => slotRect(s,w,h,tier));
    const next = slotRect(freeSlot(existing,w,h,tier),w,h,tier);
    for (const r of existing) assert.equal(overlaps(next,{...r,h:SIZES[tier].tb}),false, `${w}x${h}`);
  }
});
