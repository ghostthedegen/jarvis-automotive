import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, walk } from './shim.js';
import { h } from '../src/dom.js';

installDom();

test('h() creates text nodes for string children', () => {
  const el = h('p', { class: 'x' }, '<img src=x onerror=alert(1)>', 7, null, false, ['a']);
  assert.deepEqual(el.children.map((c) => [c.nodeType, c.text]), [[3, '<img src=x onerror=alert(1)>'], [3, '7'], [3, 'a']]);
});

test('h() throws on onclick, onerror, href, src, srcdoc, style string', () => {
  for (const k of ['onclick', 'onerror', 'href', 'src', 'srcdoc', 'style', 'xlink:href']) assert.throws(() => h('div', { [k]: 'x' }), /not allowed/);
});

test('h() allows aria-, data-, class, role, tabindex; svg geometry only on svg tags', () => {
  const el = h('div', { 'aria-label': 'a', 'data-x': 1, class: 'c', role: 'img', tabindex: 0, hidden: true });
  assert.equal(el.attrs['aria-label'], 'a');
  assert.equal(el.attrs.hidden, '');
  assert.throws(() => h('div', { viewBox: '0 0 1 1' }));
  assert.ok(h('rect', { x: 1, width: 2 }).ns);
});

test('h() refuses banned tags', () => {
  for (const t of ['script', 'iframe', 'a', 'ul', 'ol', 'object', 'style', 'embed', 'form', 'link']) assert.throws(() => h(t, null), /not allowed/);
});

const prep = async (kind) => {
  const { makeReport } = await import('../src/fixtures.js');
  const { normalise } = await import('../src/normalise.js');
  const { buildIndex, deriveCounts, panelBlocks } = await import('../src/model.js');
  const { report } = normalise(makeReport(kind));
  return { report, model: { report, ix: buildIndex(report), counts: deriveCounts(report), plan: panelBlocks(report) } };
};

test('rendering the text windows of the hostile dataset yields no script, iframe, a, list, form or style attribute from data, and src only from the allow-list', async () => {
  const { windowSet, walkText } = await import('../src/model.js');
  const { renderReport } = await import('../src/ui/win-report.js');
  const { renderSummary, renderFindings, renderRecommendation } = await import('../src/ui/win-text.js');
  const { renderSources } = await import('../src/ui/win-sources.js');
  const { report, model } = await prep('hostile');
  const set = windowSet(report);
  for (const id of Object.keys(set.windows)) assert.equal(typeof walkText(id, report, set), 'string', id);
  const tags = new Set(); const attrs = new Map();
  const look = (n) => walk(n, (x) => { if (x.tag) { tags.add(x.tag); for (const [k, v] of Object.entries(x.attrs)) attrs.set(k, v); } });
  for (const mode of ['compact', 'full']) {
    const ctx = { model: { ...model, windows: set.windows, plan: set.plan, num: new Map(report.sources.map((s, i) => [s.id, i + 1])) }, mode, page: 1, tier: 'sm', bodyH: 300, pad: 8 };
    for (const r of [renderReport, renderSummary, renderFindings, renderRecommendation, renderSources]) if (r !== renderRecommendation || set.windows.recommendation) [r(ctx)].flat(2).filter(Boolean).forEach(look);
  }
  for (const bad of ['script', 'iframe', 'a', 'ul', 'ol', 'li', 'form', 'input']) assert.ok(!tags.has(bad), bad);
  for (const bad of ['href', 'style', 'onerror', 'onload', 'srcdoc']) assert.ok(!attrs.has(bad), bad);
  if (attrs.has('src')) assert.match(attrs.get('src'), /^assets\//);
});

test('recommendation omits a caveat emptied by normalization', async () => {
  const { makeReport } = await import('../src/fixtures.js');
  const { normalise } = await import('../src/normalise.js');
  const { buildIndex, deriveCounts, panelBlocks } = await import('../src/model.js');
  const { RecommendationPanel } = await import('../src/components.js');
  const raw = makeReport('hostile');
  raw.claims.find((c) => c.id === 'c19').text = '\u202e\u200b\u0007';
  const { report } = normalise(raw);
  assert.equal(report.claims.find((c) => c.id === 'c19').text, '');
  const model = { report, ix: buildIndex(report), counts: deriveCounts(report), plan: panelBlocks(report) };
  const nodes = [];
  walk(RecommendationPanel(model), (node) => nodes.push(node));
  assert.equal(nodes.some((node) => /\bcavs\b/.test(node.attrs?.class || '')), false);
});

test('source cards show only the host as text, never a link, and single-line meta', async () => {
  const { SourceCard } = await import('../src/sources.js');
  const { report, model } = await prep('hostile');
  const nodes = [];
  walk(SourceCard(report.sources[6], model.ix, 7), (node) => nodes.push(node));
  assert.equal(nodes.find((node) => /\bs-meta\b/.test(node.attrs?.class || '')).attrs['data-lines'], '1');
  assert.ok(!nodes.some((node) => node.tag === 'a' || 'href' in (node.attrs || {})));
});

test('charts are drawn only from sourced points: zero-source data has no chart panels', async () => {
  const { model } = await prep('zero');
  assert.ok(!model.plan.chartA && !model.plan.chartB);
  const ok = await prep('default');
  assert.ok(ok.model.plan.chartA && ok.model.plan.chartB);
});
