import test from 'node:test';
import assert from 'node:assert/strict';
import { ENTRY_ORDER, WALK_ORDER, splitCols, wallPlan } from '../src/wall.js';
import { wallRects } from '../src/geometry.js';
import { inter } from '../src/check-wall.js';

const ALL = ENTRY_ORDER;
const sub = (...gone) => ALL.filter((id) => !gone.includes(id));

test('splitCols shares columns equally; the remainder goes to the first ones', () => {
  assert.deepEqual(splitCols(['a', 'b', 'c'], 1, 12), { a: [1, 4], b: [5, 8], c: [9, 12] });
  assert.deepEqual(splitCols(['a', 'b', 'c'], 1, 9), { a: [1, 3], b: [4, 6], c: [7, 9] });
  assert.deepEqual(splitCols(['a', 'b'], 1, 9), { a: [1, 5], b: [6, 9] });
  assert.deepEqual(splitCols(['a'], 1, 12), { a: [1, 12] });
  assert.deepEqual(splitCols(['a', 'b'], 1, 12, { a: 2 }), { a: [1, 8], b: [9, 12] });
});

test('the default wall is the concept: three rows, preview spans rows 1 and 2, sources and recommendation split row 3', () => {
  const p = wallPlan(ALL);
  assert.deepEqual(p.rows, [3.1, 2.7, 2.0]);
  assert.deepEqual(p.areas.report, { c: [1, 3], r: [1, 1] });
  assert.deepEqual(p.areas.summary, { c: [4, 6], r: [1, 1] });
  assert.deepEqual(p.areas.findings, { c: [7, 9], r: [1, 1] });
  assert.deepEqual(p.areas.preview, { c: [10, 12], r: [1, 2] });
  assert.deepEqual(p.areas.video, { c: [1, 3], r: [2, 2] });
  assert.deepEqual(p.areas.price, { c: [4, 6], r: [2, 2] });
  assert.deepEqual(p.areas.growth, { c: [7, 9], r: [2, 2] });
  assert.deepEqual(p.areas.sources, { c: [1, 6], r: [3, 3] });
  assert.deepEqual(p.areas.recommendation, { c: [7, 12], r: [3, 3] });
});

const cases = { all: ALL, novideo: sub('video'), nopreview: sub('preview'), nomarket: sub('growth'), norec: sub('recommendation'), nopreviewnovideo: sub('preview', 'video'),
  row2gone: sub('video', 'price', 'growth'), row1gone: sub('report', 'summary', 'findings'), three: ['summary', 'sources', 'recommendation'], two: ['summary', 'sources'], one: ['sources'], sparse: ['report', 'summary', 'sources'] };

test('areas never overlap, stay inside 12 columns and the rows, for every missing-window combination', () => {
  for (const [name, ids] of Object.entries(cases)) {
    const p = wallPlan(ids);
    assert.deepEqual(Object.keys(p.areas).sort(), [...ids].sort(), name);
    const cells = new Set();
    for (const [id, a] of Object.entries(p.areas)) {
      assert.ok(a.c[0] >= 1 && a.c[1] <= 12 && a.c[0] <= a.c[1] && a.r[0] >= 1 && a.r[1] <= p.rows.length, `${name} ${id}`);
      for (let c = a.c[0]; c <= a.c[1]; c++) for (let r = a.r[0]; r <= a.r[1]; r++) { assert.ok(!cells.has(`${c},${r}`), `${name} overlap at ${c},${r}`); cells.add(`${c},${r}`); }
    }
  }
});

test('missing windows are filled by their neighbours: no empty cell in a used row', () => {
  for (const [name, ids] of Object.entries(cases)) {
    const p = wallPlan(ids);
    p.rows.forEach((_, ri) => {
      const used = new Set();
      for (const a of Object.values(p.areas)) if (a.r[0] <= ri + 1 && a.r[1] >= ri + 1) for (let c = a.c[0]; c <= a.c[1]; c++) used.add(c);
      assert.equal(used.size, 12, `${name} row ${ri + 1} has a gap`);
    });
  }
});

test('no recommendation: sources take the whole row; fewer than three windows: one centred row, the dominant one twice as wide', () => {
  assert.deepEqual(wallPlan(sub('recommendation')).areas.sources.c, [1, 12]);
  const two = wallPlan(['summary', 'sources']);
  assert.deepEqual(two.rows, [1]);
  assert.deepEqual([two.areas.summary.c, two.areas.sources.c], [[1, 8], [9, 12]]);
});

test('wallRects at the three target sizes never overlap and match the plan numbers', () => {
  const p = wallPlan(ALL);
  for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 720], [1904, 985], [1350, 673], [1264, 625]]) {
    const r = wallRects(p, w, h);
    const ids = Object.keys(r);
    ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => assert.equal(inter(r[a], r[b]), 0, `${w}x${h} ${a}/${b}`)));
  }
  const r = wallRects(p, 1920, 1080);
  assert.deepEqual([r.report.x, r.report.y, Math.round(r.report.h)], [116, 100, 353]);
  assert.ok(Math.abs(r.report.w - 436.5) < 0.1);
  assert.ok(Math.abs(r.video.h - 307.4) < 0.6 && Math.abs(r.sources.h - 227.7) < 0.6);
});

test('walk order skips nothing by itself and lists all nine', () => {
  assert.deepEqual(WALK_ORDER, ['report', 'summary', 'findings', 'price', 'growth', 'video', 'preview', 'sources', 'recommendation']);
  assert.deepEqual([...WALK_ORDER].sort(), [...ENTRY_ORDER].sort());
});
