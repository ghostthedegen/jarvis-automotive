import test from 'node:test';
import assert from 'node:assert/strict';
import { contrast, over, WORST_BACKDROP, rectProblems, hashText } from '../src/check-overlay.js';
import { overlayRect } from '../src/geometry.js';

test('contrast maths: black on white is 21:1, equal colours 1:1', () => {
  assert.ok(Math.abs(contrast([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
  assert.equal(contrast([10, 20, 30], [10, 20, 30]), 1);
});

test('the worst-case backdrop is the frame fill over white, and it is still dark', () => {
  assert.deepEqual(over([0, 0, 0, 1], [255, 255, 255]), [0, 0, 0]);
  assert.ok(WORST_BACKDROP.every((v) => v < 50));
});

test('rectProblems accepts the exact rect and flags a shifted, shrunken or off-screen one', () => {
  for (const [w, h, tier] of [[1920, 1080, 'xl'], [1366, 768, 'md'], [1280, 721, 'sm']]) {
    const r = overlayRect(w, h, tier);
    assert.deepEqual(rectProblems(r, w, h, tier), []);
    assert.ok(rectProblems({ ...r, x: r.x - 20 }, w, h, tier).length > 0);
    assert.ok(rectProblems({ ...r, y: r.y - 30, h: r.h + 30 }, w, h, tier).length > 0);
    assert.ok(rectProblems({ ...r, w: r.w + 400 }, w, h, tier).some((p) => /viewport|margin/.test(p)));
  }
});

test('hashText is stable and sensitive to every character', async () => {
  const a = await hashText('mock');
  assert.equal(a, await hashText('mock'));
  assert.notEqual(a, await hashText('mocK'));
});

test('drawer coverage rejects only partially covered visible panels', async () => {
  const { drawerCoverageProblems } = await import('../src/check-overlay.js');
  const drawer = { x: 50, y: 0, w: 50, h: 100 };
  const panel = (id, x, w, hidden = false) => ({ id, rect: { x, y: 0, w, h: 100 }, hidden });
  assert.deepEqual(drawerCoverageProblems(drawer, [panel('clear', 0, 40), panel('covered', 60, 40), panel('hidden', 40, 30, true)]), []);
  assert.deepEqual(drawerCoverageProblems(drawer, [panel('cut', 40, 30)]), ['drawer: partially covers visible panel cut']);
});

test('layout keeps content compact and dims the body beneath the drawer', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../styles/overlay.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-drawer="1"\] \.ro-body\s*\{[^}]*opacity:\s*\.4/);
  assert.match(css, /\.panel\[data-drawer-hidden="1"\]\s*\{[^}]*visibility:\s*hidden/);
  assert.match(css, /\.cmp-rows\s*\{[^}]*grid-auto-rows:\s*minmax\(0,\s*max-content\)/);
  assert.match(css, /\.cpair\s*\{[^}]*flex:\s*0 1 auto/);
  assert.doesNotMatch(css, /\.panel\.hero \.stats[^}]*margin-top:\s*auto/);
  assert.match(css, /\.panel\s*\{\s*opacity:\s*clamp\(0,\s*calc\(\(var\(--pn\) - \.43\)/);
});

test('excess space uses a strict 30 percent threshold', async () => {
  const { excessSpaceProblem } = await import('../src/check-overlay.js');
  assert.equal(excessSpaceProblem('summary', 10, 110, 80), null);
  assert.equal(excessSpaceProblem('summary', 10, 110, 79), 'excess empty space: summary');
});


test('summary dominance requires all four visible properties', async () => {
  const { summaryDominanceProblems } = await import('../src/check-overlay.js');
  const summary = { first: true, topLeft: true, accent: true, width: 700, fontSize: 24 };
  assert.deepEqual(summaryDominanceProblems(summary, [{ width: 500, fontSize: 20 }]), []);
  assert.deepEqual(summaryDominanceProblems({ ...summary, first: false, accent: false }, [{ width: 701.5, fontSize: 25 }]), ['reading order', 'accent edge', 'width', 'text size']);
});
