import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPartialLine, paintedClampLines, shouldCheckPanelLines } from '../src/check.js';

test('detects a line cut by either clipping edge, but ignores fully hidden lines', () => {
  const clip = { top: 0, bottom: 18 };
  assert.equal(hasPartialLine([{ top: 1, bottom: 11 }, { top: 13, bottom: 23 }], clip), true);
  assert.equal(hasPartialLine([{ top: -4, bottom: 6 }], clip), true);
  assert.equal(hasPartialLine([{ top: 1, bottom: 11 }, { top: 20, bottom: 30 }], clip), false);
  assert.equal(hasPartialLine([{ top: 1, bottom: 18.5 }], clip), false);
});

test('line-clamp suppresses later range rectangles even when they overlap the clip', () => {
  const lines = [{ top: 0, bottom: 16 }, { top: 16, bottom: 32 }, { top: 16.2, bottom: 32.2 }];
  const clip = { top: 0, bottom: 24 };
  assert.equal(hasPartialLine(lines, clip), true);
  assert.equal(hasPartialLine(paintedClampLines(lines, 1), clip), false);
  assert.equal(hasPartialLine(paintedClampLines(lines, 2), clip), true);
  assert.equal(hasPartialLine(paintedClampLines(lines, NaN), clip), true);
});

test('partial line checks only inspect visible settled panels during placement', () => {
  for (const phase of ['hidden', 'ghost', 'arriving', 'placing']) assert.equal(shouldCheckPanelLines({ visible: true, phase }), false);
  for (const phase of ['live', 'outline']) assert.equal(shouldCheckPanelLines({ visible: true, phase }), true);
  assert.equal(shouldCheckPanelLines({ visible: false, phase: 'live' }), false);
});

test('partial line detection tolerates leading and fractional rounding but catches a half-line peek', () => {
  assert.equal(hasPartialLine([{ top: -1.5, bottom: 14.5 }], { top: 0, bottom: 13 }), false);
  assert.equal(hasPartialLine([{ top: 10.333, bottom: 26.333 }], { top: 10.667, bottom: 26 }), false);
  assert.equal(hasPartialLine([{ top: 0, bottom: 16 }, { top: 16, bottom: 32 }], { top: 0, bottom: 24 }), true);
  assert.equal(hasPartialLine([{ top: 0, bottom: 16 }], { top: 0, bottom: 12 }), false);
  assert.equal(hasPartialLine([{ top: 0, bottom: 16 }], { top: 0, bottom: 11.9 }), true);
});
