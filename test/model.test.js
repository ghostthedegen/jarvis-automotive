import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCounts, show, formatElapsed, formatStamp, walkSteps, paginate, pageSizeFor, panelBlocks, tierFor, panelPageCount, sourcedPoints, buildIndex } from '../src/model.js';
import { normalise } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';

const load = (k, o) => normalise(makeReport(k, o)).report;

test('deriveCounts follows the counts.ts rules on a hand-built report (parity)', () => {
  const report = { sources: [{ id: 's1' }, { id: 's2' }], claims: [
    { id: 'c1', kind: 'fact', sourceIds: ['s1', 'gone'], support: 'corroborated' }, { id: 'c2', kind: 'inference', sourceIds: ['s2'], support: 'single_source' }],
  conflicts: [{}], blocks: [{ kind: 'findings', status: 'ready', findings: [{ claimIds: ['c1'] }, { claimIds: ['c2'] }, { claimIds: ['nope'] }] }, { kind: 'notes', status: 'skipped' }, { kind: 'notes', status: 'failed' }] };
  assert.deepEqual(deriveCounts(report), { sources: 2, findings: 1, blocksReady: 1, blocksTotal: 2, claims: 2, corroborated: 1, conflicts: 1 });
});

test('deriveCounts: default fixture, zero sources, 500 sources; null counts display a dash', () => {
  const c = deriveCounts(load('default'));
  assert.equal(c.blocksReady, 13); assert.equal(c.sources, 42);
  assert.equal(deriveCounts(load('zero')).sources, 0);
  assert.equal(deriveCounts(load('default', { sources: 500 })).sources, 500);
  assert.equal(show(null), '—'); assert.equal(show(undefined), '—'); assert.equal(show(0), '0');
  assert.equal(formatElapsed(65000), '1:05'); assert.equal(formatElapsed(-5), '0:00');
});

test('formatStamp reads the ISO stamp as written and falls back to a dash', () => {
  assert.equal(formatStamp('2026-11-24T10:04:12.000Z'), '10:04 · 24 NOV 2026');
  for (const bad of ['', null, 'yesterday', '2026-13-01T00:00:00Z']) assert.equal(formatStamp(bad), '—');
});

test('panelBlocks: default has every overlay panel; failed blocks stay as unavailable; no notes or fact panels exist', () => {
  const p = panelBlocks(load('default'));
  assert.deepEqual(Object.keys(p).sort(), ['chartA', 'chartB', 'comparison', 'conflict', 'digest', 'findings', 'recommendation', 'summary']);
  assert.equal(panelBlocks(load('failed')).findings.failed, true);
  assert.ok(!panelBlocks(load('noconflict')).conflict);
});

test('charts need sourced numbers: points without a cited source are dropped', () => {
  const r = load('default');
  const ix = buildIndex(r);
  const block = r.blocks.find((b) => b.kind === 'chart');
  assert.equal(sourcedPoints(block, ix).length, 3);
  r.claims.find((c) => c.id === 'c11').sourceIds = [];
  assert.equal(sourcedPoints(block, buildIndex(r)).length, 2);
});

test('walkSteps: order, verbatim text, skips failed blocks, conflicts and uncertainty included', () => {
  const r = load('default');
  const present = Object.keys(panelBlocks(r));
  const steps = walkSteps(r, present);
  assert.deepEqual(steps.map((s) => s.panelId), ['summary', 'findings', 'comparison', 'chartA', 'chartB', 'recommendation', 'conflict']);
  assert.ok(steps[0].text.includes(r.claims[0].text));
  assert.match(steps.at(-1).text, /Two retailers quote different prices/);
  const failed = load('failed');
  assert.ok(!walkSteps(failed, Object.keys(panelBlocks(failed))).some((s) => s.panelId === 'findings'));
});

test('comparison narration identifies each value by subject', () => {
  const r = load('default');
  const step = walkSteps(r, Object.keys(panelBlocks(r))).find((s) => s.panelId === 'comparison');
  assert.match(step.text, /Capacity — Helio-Cell 7 S 5 kWh, Helio-Cell 7 Plus 10 kWh, Helio-Cell 7 Max 15 kWh/);
});

test('paginate: 0, 1, 42 and 500 items; clamps page numbers', () => {
  assert.deepEqual([paginate([], 5, 1).pages, paginate([], 5, 1).items.length, paginate([], 5, 1).start], [1, 0, 0]);
  assert.equal(paginate([1], 5, 1).pages, 1);
  assert.equal(paginate(Array(42).fill(0), 5, 1).pages, 9);
  assert.equal(paginate(Array(500).fill(0), 5, 1).pages, 100);
  for (const p of [-5, 0, 1, 50, 999, NaN, 2.7]) { const x = paginate(Array(42).fill(0), 5, p); assert.ok(x.page >= 1 && x.page <= x.pages); }
  assert.equal(paginate(Array(42).fill(0), 5, 999).items.length, 2);
});

test('pageSizeFor, panelPageCount and tierFor', () => {
  assert.deepEqual(['xl', 'md', 'sm'].map((t) => pageSizeFor(t, 'findings')), [4, 4, 4]);
  assert.deepEqual(['xl', 'md', 'sm'].map((t) => pageSizeFor(t, 'comparison')), [5, 4, 4]);
  assert.deepEqual(['xl', 'md', 'sm'].map((t) => pageSizeFor(t, 'sources')), [7, 5, 4]);
  assert.deepEqual([1920, 1366, 1280, 1700, 1300, 1299].map(tierFor), ['xl', 'md', 'sm', 'xl', 'md', 'sm']);
  const r = load('default');
  const plan = panelBlocks(r);
  assert.equal(panelPageCount(r, plan, 'xl', 'findings'), 1);
  assert.equal(panelPageCount(r, plan, 'md', 'findings'), 1);
  assert.equal(panelPageCount(r, plan, 'md', 'findings', 'small'), 2);
  assert.equal(panelPageCount(r, plan, 'md', 'comparison'), 1);
});

test('splitSubjects drops the words every subject shares', async () => {
  const { splitSubjects } = await import('../src/components.js');
  assert.deepEqual(splitSubjects(['Helio-Cell 7 S', 'Helio-Cell 7 Plus', 'Helio-Cell 7 Max']), { prefix: 'Helio-Cell 7', short: ['S', 'Plus', 'Max'] });
  assert.deepEqual(splitSubjects(['Alpha', 'Beta']).short, ['Alpha', 'Beta']);
  assert.deepEqual(splitSubjects(['Same', 'Same']).short, ['Same', 'Same']);
  assert.deepEqual(splitSubjects(['Solo name']).short, ['Solo name']);
});

test('chart points cannot claim a citation for a different numerical value', async () => {
  const { isSourcedPoint } = await import('../src/model.js');
  const ix = { numbers: new Map([['n', { value: 42, claimId: 'c' }]]), claims: new Map([['c', { sourceIds: ['s'] }]]), sources: new Map([['s', {}]]) };
  assert.equal(isSourcedPoint(ix, { numberId: 'n', y: 42 }), true);
  assert.equal(isSourcedPoint(ix, { numberId: 'n', y: 99 }), false);
});

test('windowSet: nine windows by default; missing data omits the window, never invents it', async () => {
  const { windowSet, walkText, marketPoints } = await import('../src/model.js');
  const ids = (k) => Object.keys(windowSet(load(k)).windows).sort();
  assert.deepEqual(ids('default'), ['findings', 'growth', 'preview', 'price', 'recommendation', 'report', 'sources', 'summary', 'video']);
  assert.ok(!ids('novideo').includes('video') && !ids('nopreview').includes('preview') && !ids('nomarket').includes('growth'));
  assert.ok(ids('zero').includes('sources') && !ids('zero').includes('growth'));
  const r = load('default'); const s = windowSet(r);
  assert.ok(marketPoints(r, s.ix).length >= 2);
  for (const id of ids('default')) assert.ok(walkText(id, r, s).length > 5, id);
});
