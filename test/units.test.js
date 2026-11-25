import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUnit, marketLabel } from '../src/model.js';
import { boxesOverlap, labelBox, placeLabel } from '../src/ui/labels.js';
import { drawLine } from '../src/ui/win-charts.js';
import { installDom, walk } from './shim.js';

installDom();

test('currency codes become symbols: GBP £, USD $, EUR €', () => {
  assert.equal(formatUnit(4.1, 'GBP bn'), '£4.1 bn');
  assert.equal(formatUnit(9.8, 'GBP bn'), '£9.8 bn');
  assert.equal(formatUnit(12, 'USD m'), '$12 m');
  assert.equal(formatUnit(3, 'EUR'), '€3');
  assert.equal(formatUnit(5600, 'GBP'), '£5600');
  assert.equal(formatUnit(7, 'bn GBP'), '£7 bn');
});

test('other units follow the number; no unit gives the bare number; odd input never throws or leaks markup', () => {
  assert.equal(formatUnit(93, '%'), '93 %');
  assert.equal(formatUnit(3000, 'cycles'), '3000 cycles');
  assert.equal(formatUnit(2, ''), '2');
  assert.equal(formatUnit(2, null), '2');
  assert.equal(formatUnit(2, undefined), '2');
  assert.equal(formatUnit(2, '__proto__ GBP'), '£2 __proto__');
  assert.equal(formatUnit(2, 'constructor'), '2 constructor');
});

test('marketLabel is derived from the validated number value and unit, never from free text', () => {
  const ix = { numbers: new Map([['n1', { value: 4.1, unit: 'GBP bn' }]]) };
  assert.equal(marketLabel(ix, { numberId: 'n1', label: '£999 bn' }), '£4.1 bn');
});

/** The same geometry as drawLine without the axis: left 8, right margin 16, top fs + 12, bottom fs + 10. */
function plot(ys, w, h, fs) {
  const t = fs + 12;
  const hh = h - t - fs - 10;
  const xy = ys.map((v, i) => [8 + ((w - 24) * i) / (ys.length - 1), t + hh * (1 - v / 10)]);
  return { xy, bounds: { x0: 2, y0: 2, x1: w - 2, y1: t + hh - 2 } };
}

test('a label box covers its text and boxes overlap only when they share area', () => {
  const b = labelBox(100, 50, 'middle', '£4.1 bn', 12);
  assert.ok(b.x < 100 && b.x + b.w > 100 && b.y < 50 && b.y + b.h > 40);
  assert.ok(!boxesOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }));
  assert.ok(boxesOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 9, w: 5, h: 5 }));
});

test('first and last labels never touch a marker or the line next to them, at the three tiers and for rising, falling and flat series', () => {
  for (const [w, h, fs] of [[330, 190, 12], [300, 170, 10.5], [270, 140, 10]]) for (const ys of [[4.1, 5, 6.1, 7.2, 8.2, 9, 9.8], [9.8, 8, 6, 5, 4.1], [5, 5, 5, 5], [1, 9, 1, 9, 1]]) {
    const { xy, bounds } = plot(ys, w, h, fs);
    const taken = [];
    for (const i of [0, ys.length - 1]) {
      const at = placeLabel({ pts: xy, i, text: '£9.8 bn', fs, r: 3.6, bounds, taken });
      taken.push(at.box);
      assert.ok(at.clear, `fs ${fs} ${ys} i${i}`);
      const b = at.box;
      assert.ok(b.x >= bounds.x0 && b.x + b.w <= bounds.x1 && b.y >= bounds.y0 && b.y + b.h <= bounds.y1);
      for (const [px, py] of xy) { const dx = Math.max(b.x - px, 0, px - (b.x + b.w)); const dy = Math.max(b.y - py, 0, py - (b.y + b.h)); assert.ok(Math.hypot(dx, dy) >= 3.6 + 2 - 0.01, `marker touched ${ys} i${i}`); }
    }
  }
});

test('drawLine writes the symbol labels (£4.1 bn, £9.8 bn) as text and keeps them inside the svg', () => {
  const labels = [4.1, 5, 6.1, 7.2, 8.2, 9, 9.8].map((v) => `£${v} bn`);
  const points = labels.map((_, i) => ({ x: String(2024 + i), y: [4.1, 5, 6.1, 7.2, 8.2, 9, 9.8][i] }));
  for (const [w, h, fs] of [[800, 300, 12], [300, 140, 10]]) {
    const svg = drawLine(points, w, h, { fs, axis: false, full: false, labels, aria: 'x' });
    const texts = [];
    walk(svg, (n) => { if (n.tag === 'text') texts.push(n); });
    const vals = texts.filter((t) => String(t.attrs.class).includes('val'));
    assert.deepEqual(vals.map((t) => t.children[0].text), ['£4.1 bn', '£9.8 bn']);
    for (const t of vals) assert.ok(Number(t.attrs.x) > 0 && Number(t.attrs.x) < w && Number(t.attrs.y) > 0 && Number(t.attrs.y) < h);
  }
});
