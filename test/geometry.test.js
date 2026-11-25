import test from 'node:test';
import assert from 'node:assert/strict';
import { MARGINS, coreGeometry, overlayRect, tierFor } from '../src/geometry.js';

test('overlay rect at the three target sizes (CSS px)', () => {
  assert.deepEqual(overlayRect(1920, 1080), { x: 96, y: 220, w: 1728, h: 816 });
  assert.deepEqual(overlayRect(1366, 768), { x: 56, y: 160, w: 1254, h: 576 });
  assert.deepEqual(overlayRect(1280, 720), { x: 48, y: 152, w: 1184, h: 540 });
  assert.deepEqual(overlayRect(1280, 721), { x: 48, y: 152, w: 1184, h: 541 });
});

test('the overlay never rises above the caption and stays inside the viewport, at odd sizes too', () => {
  for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 720], [1280, 721], [1936, 1175], [1382, 863], [1296, 815], [2560, 1440], [1700, 600], [1300, 1000], [1000, 700]]) {
    const r = overlayRect(w, h);
    const g = coreGeometry(w, h);
    assert.ok(r.y >= g.captionBottom + 4 - 1e-9, `${w}x${h} top ${r.y} vs caption ${g.captionBottom}`);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= w && r.y + r.h <= h, `${w}x${h} inside`);
    assert.ok(r.h > 0 && r.w > 0);
  }
});

test('every visible strip around the overlay is at least 28px at the target sizes', () => {
  for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 720], [1280, 721]]) {
    const r = overlayRect(w, h);
    assert.ok(Math.min(r.x, w - r.x - r.w, r.y, h - r.y - r.h) >= 28, `${w}x${h}`);
  }
});

test('core geometry follows the proportions of the real Home screen', () => {
  const g = coreGeometry(1920, 1080);
  assert.equal(Math.round(g.cx), 960); assert.equal(Math.round(g.cy), 94); assert.equal(Math.round(g.r), 78);
  assert.equal(Math.round(coreGeometry(1366, 768).cy), 67);
  assert.equal(Math.round(coreGeometry(1280, 720).r), 52);
});

test('tiers and margins tables', () => {
  assert.deepEqual([1920, 1700, 1699, 1366, 1300, 1299, 1280].map(tierFor), ['xl', 'xl', 'md', 'md', 'md', 'sm', 'sm']);
  assert.deepEqual(Object.keys(MARGINS), ['xl', 'md', 'sm']);
});

test('intermediate viewports keep the core clear and select the expected layout tier', () => {
  for (const [w, h, tier] of [[1350, 673, 'md'], [1600, 900, 'md'], [1904, 985, 'xl']]) {
    assert.equal(tierFor(w), tier);
    const r = overlayRect(w, h);
    assert.ok(r.y >= coreGeometry(w, h).captionBottom + 4);
    assert.ok(r.h > 0 && r.y + r.h <= h);
  }
});


test('short intermediate viewports reserve complete lines in source cards', async () => {
  const { sourcePageSize, tierFor } = await import('../src/geometry.js');
  for (const [width, height, expected] of [[1350, 673, 3], [1264, 625, 3], [1904, 985, 7], [1366, 768, 5]]) {
    assert.equal(sourcePageSize(tierFor(width), height), expected);
  }
});
