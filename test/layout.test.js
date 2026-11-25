import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesFor, areaSize, dominantOf, pageOf, panelIds, entryIndex, ENTRY_ORDER } from '../src/layout.js';
import { panelBlocks } from '../src/model.js';
import { normalise } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';

const KINDS = ['default', 'long', 'sparse', 'noconflict', 'zero', 'one', 'many', 'hostile', 'failed'];
const load = (k) => normalise(makeReport(k)).report;
const plan = (k) => panelBlocks(load(k));
const cells = (a) => { const out = []; for (let c = a.c[0]; c <= a.c[1]; c++) for (let r = a.r[0]; r <= a.r[1]; r++) out.push(`${c},${r}`); return out; };

test('default report: two pages at xl, three at md and sm, as in the plan', () => {
  const xl = pagesFor(plan('default'), 'xl');
  assert.deepEqual(xl.map((p) => p.label), ['OVERVIEW', 'EVIDENCE']);
  assert.deepEqual(xl[0].areas.summary, { c: [1, 7], r: [1, 3] });
  assert.deepEqual(xl[0].areas.findings, { c: [1, 7], r: [4, 6] });
  assert.deepEqual(xl[0].areas.recommendation, { c: [8, 12], r: [1, 2] });
  assert.deepEqual(xl[0].areas.conflict, { c: [8, 12], r: [3, 6] });
  assert.deepEqual(xl[1].areas, { comparison: { c: [1, 8], r: [1, 3] }, chartB: { c: [1, 8], r: [4, 6] }, chartA: { c: [9, 12], r: [1, 6] } });
  for (const t of ['md', 'sm']) {
    const p = pagesFor(plan('default'), t);
    assert.deepEqual(p.map((x) => x.label), ['SUMMARY', 'FINDINGS', 'EVIDENCE']);
    assert.deepEqual(p[0].areas.summary, { c: [1, 7], r: [1, 3] });
    assert.deepEqual(p[0].areas.findings, { c: [1, 7], r: [4, 6] });
    assert.deepEqual(p[0].areas.conflict, { c: [8, 12], r: [3, 6] });
    assert.deepEqual(p[1].areas.findings, { c: [1, 12], r: [1, 6] });
    assert.deepEqual(p[2].areas.chartA, { c: [9, 12], r: [1, 6] });
    assert.deepEqual(p[2].areas.digest, { c: [1, 8], r: [4, 6] });
  }
});

test('no two areas on a page overlap and all stay inside 12 x 6, for every dataset and tier', () => {
  for (const k of KINDS) for (const t of ['xl', 'md', 'sm']) for (const page of pagesFor(plan(k), t)) {
    const seen = new Map();
    for (const [id, a] of Object.entries(page.areas)) {
      assert.ok(a.c[0] >= 1 && a.c[1] <= 12 && a.r[0] >= 1 && a.r[1] <= 6 && a.c[0] <= a.c[1] && a.r[0] <= a.r[1], `${k} ${t} ${id}`);
      for (const cell of cells(a)) { assert.ok(!seen.has(cell), `${k} ${t}: ${id} overlaps ${seen.get(cell)}`); seen.set(cell, id); }
    }
  }
});

test('summary leads its page and is at least as wide as every other panel', () => {
  for (const k of KINDS) for (const t of ['xl', 'md', 'sm']) for (const page of pagesFor(plan(k), t)) {
    const summary = page.areas.summary;
    if (!summary) continue;
    assert.equal(Object.keys(page.areas)[0], 'summary');
    assert.deepEqual([summary.c[0], summary.r[0]], [1, 1]);
    for (const area of Object.values(page.areas)) assert.ok(summary.c[1] - summary.c[0] >= area.c[1] - area.c[0], `${k} ${t}`);
  }
});

test('missing panels: no conflicts widens the recommendation; no comparison and no charts drops the evidence page', () => {
  const nc = pagesFor(plan('noconflict'), 'xl')[0].areas;
  assert.ok(!nc.conflict); assert.deepEqual(nc.recommendation, { c: [9, 12], r: [1, 6] }); assert.deepEqual(nc.summary, { c: [1, 8], r: [1, 3] });
  const sparse = pagesFor(plan('sparse'), 'xl');
  assert.equal(sparse.length, 1);
  const noEvidence = pagesFor(plan('sparse'), 'md');
  assert.deepEqual(noEvidence.map((p) => p.label), ['SUMMARY', 'FINDINGS']);
});

test('zero sources: digest fills below the comparison', () => {
  const p = pagesFor(plan('zero'), 'xl');
  assert.deepEqual(p[1].areas.digest, { c: [1, 12], r: [4, 6] });
  assert.ok(!p[1].areas.chartA);
});

test('fewer than 3 panels: one page, the dominant panel twice as wide as the other', () => {
  const r = load('sparse');
  r.blocks = r.blocks.filter((b) => b.kind === 'summary');
  const pages = pagesFor(panelBlocks(r), 'xl');
  assert.equal(pages.length, 1);
  const [main, other] = Object.values(pages[0].areas);
  assert.equal(main.c[1] - main.c[0] + 1, 2 * (other.c[1] - other.c[0] + 1));
  r.blocks = [];
  assert.deepEqual(Object.keys(pagesFor(panelBlocks(r), 'md')[0].areas), ['digest']);
});

test('helpers: pageOf, panelIds and the entrance order', () => {
  const pages = pagesFor(plan('default'), 'xl');
  assert.equal(pageOf(pages, 'comparison'), 1); assert.equal(pageOf(pages, 'summary'), 0); assert.equal(pageOf(pages, 'nope'), 0);
  assert.ok(panelIds(pages).includes('chartB'));
  assert.equal(entryIndex('summary'), 0); assert.equal(entryIndex('digest'), 6); assert.equal(ENTRY_ORDER[1], 'recommendation');
});
