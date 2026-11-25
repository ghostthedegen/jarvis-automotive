import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, walk } from './shim.js';
import { normalise } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';

installDom();
const { windowSet, deriveCounts } = await import('../src/model.js');
const { panelSet } = await import('../src/pm.js');
const { drawPanel, metaOf } = await import('../src/ui/fp-content.js');
const { renderStrip, chipLabel } = await import('../src/strip.js');
const { createPanel, TITLES, SHORT } = await import('../src/ui/panel.js');
const { initial, reduce } = await import('../src/pm.js');

function modelFor(kind = 'default') {
  const { report } = normalise(makeReport(kind));
  const set = windowSet(report);
  return { report, ix: set.ix, plan: set.plan, windows: set.windows, counts: deriveCounts(report), num: new Map(report.sources.map((s, i) => [s.id, i + 1])) };
}
const ctx = (model, mode = 'tile', tier = 'xl') => ({ model, tier, mode, page: 1, pad: 12, bodyW: 338, bodyH: 196, register: () => () => {} });
const texts = (nodes) => { const out = []; nodes.filter(Boolean).forEach((n) => walk(n, (x) => { if (x.nodeType === 3) out.push(x.text); })); return out; };
const tags = (nodes) => { const out = []; nodes.filter(Boolean).forEach((n) => walk(n, (x) => { if (x.tag) out.push(x.tag); })); return out; };

test('the summary preview: a short lead and the top two findings with citation chips, no more', () => {
  const m = modelFor();
  const nodes = drawPanel('summary', ctx(m));
  const t = texts(nodes);
  assert.ok(t.some((s) => s.startsWith('The Helio-Cell 7')));
  assert.ok(t.includes('Three capacities from one stackable design') && t.includes('Efficiency holds at 92 to 94 percent'));
  assert.ok(!t.includes('The Plus is the best value per kilowatt-hour'), 'only two findings in the preview');
  assert.equal(t.filter((s) => /^\[\d+\]$/.test(s)).length, 2);
});

test('the summary detail: the findings (all of them) and the recommendation excerpt', () => {
  const m = modelFor();
  const t = texts(drawPanel('summary', { ...ctx(m, 'full'), bodyW: 900, bodyH: 700 }));
  for (const f of m.windows.findings.block.findings) assert.ok(t.includes(f.headline), f.headline);
  assert.ok(t.includes('RECOMMENDATION'));
  const c = ctx(m, 'full'); drawPanel('summary', c);
  assert.ok(c.pages >= 1);
});

test('the article card is structured text and an image from the allow-list only: no link, no iframe, no remote url', () => {
  const m = modelFor();
  const nodes = drawPanel('preview', ctx(m));
  const all = tags(nodes);
  assert.ok(!all.includes('a') && !all.includes('iframe'));
  const t = texts(nodes);
  assert.ok(t.includes('Gridnotes Research') && t.some((s) => s.startsWith('Home Battery Storage')));
  const srcs = []; nodes.forEach((n) => walk(n, (x) => { if (x.attrs && x.attrs.src) srcs.push(x.attrs.src); }));
  assert.ok(srcs.every((s) => /^assets\//.test(s)));
});

test('every panel kind draws for every data kind without throwing and without links, with text children only', () => {
  for (const kind of ['default', 'long', 'sparse', 'zero', 'one', 'many', 'hostile', 'failed', 'novideo', 'nopreview', 'nomarket', 'noconflict']) {
    const m = modelFor(kind);
    const ps = panelSet(m.windows, m.plan);
    for (const id of ps.all.filter((x) => x !== 'video')) for (const mode of ['tile', 'full']) {
      const nodes = drawPanel(id, ctx(m, mode));
      assert.ok(nodes.length > 0, `${kind} ${id} ${mode}`);
      assert.ok(!tags(nodes).some((x) => ['a', 'iframe', 'script', 'object', 'embed'].includes(x)), `${kind} ${id}`);
      for (const s of texts(nodes)) assert.ok(typeof s === 'string');
    }
  }
});

test('missing data means a missing panel, never an invented one', () => {
  const none = (kind) => panelSet(modelFor(kind).windows, modelFor(kind).plan);
  assert.ok(!none('novideo').all.includes('video'));
  assert.deepEqual(none('novideo').first, ['summary', 'preview', 'growth']);
  assert.ok(!none('nopreview').all.includes('preview'));
  assert.ok(!none('nomarket').all.includes('growth'));
  assert.equal(none('nomarket').chart, 'price');
  assert.ok(!none('noconflict').all.includes('conflicts'));
  assert.ok(none('default').all.includes('conflicts'));
});

test('the growth chart panel uses currency symbols: £4.1 bn and £9.8 bn', () => {
  const m = modelFor();
  const t = texts(drawPanel('growth', ctx(m)));
  assert.ok(t.includes('£4.1 bn') && t.includes('£9.8 bn'));
  assert.ok(!t.some((s) => /GBP/.test(s)));
  assert.ok(texts(drawPanel('growth', ctx(m, 'full'))).includes('£4.1 bn'));
});

test('metaOf gives short header text; the chrome has a drag header, three buttons, no link', () => {
  const m = modelFor();
  assert.equal(metaOf('sources', m), '42 SOURCES');
  assert.equal(metaOf('findings', m), '4 FINDINGS');
  assert.equal(metaOf('video', m), '');
  const p = createPanel('summary', TITLES.summary, 'x');
  assert.equal(p.el.attrs['data-panel'], 'summary');
  assert.equal(p.head.attrs['data-drag'], 'summary');
  const acts = []; walk(p.el, (x) => { if (x.attrs && x.attrs['data-act']) acts.push(x.attrs['data-act']); });
  assert.deepEqual(acts, ['p-expand', 'p-min', 'p-close']);
  assert.ok(!tags([p.el]).includes('a'));
});

test('the strip: one chip per panel with its state, counts on lists, CLOSE ALL at the end', () => {
  const ids = ['summary', 'video', 'findings', 'sources'];
  let pm = initial(ids);
  pm = reduce(reduce(pm, { type: 'show', id: 'summary', slot: 'ul' }), { type: 'settle', id: 'summary' });
  pm = reduce(reduce(reduce(pm, { type: 'show', id: 'video', slot: 'ur' }), { type: 'settle', id: 'video' }), { type: 'minimise', id: 'video' });
  const nodes = renderStrip({ pm, order: ids, counts: { findings: 4, sources: 42 }, tier: 'xl' });
  const chips = []; nodes.forEach((n) => walk(n, (x) => { if (x.attrs && x.attrs['data-act']) chips.push([x.attrs['data-act'], x.attrs['data-id'], x.attrs['data-state'], x.children.map((c) => c.text).join('')]); }));
  assert.deepEqual(chips, [['chip', 'summary', 'on', 'SUMMARY'], ['chip', 'video', 'dim', 'VIDEO'], ['chip', 'findings', 'off', 'KEY FINDINGS 4'], ['chip', 'sources', 'off', 'SOURCES 42'], ['close-all', undefined, undefined, 'CLOSE ALL']]);
  assert.equal(chipLabel('findings', { findings: 4 }, 'sm'), 'FINDINGS 4');
  assert.equal(chipLabel('video', {}, 'md'), 'VIDEO');
  for (const id of Object.keys(TITLES)) assert.ok(SHORT[id] && SHORT[id].length <= TITLES[id].length);
});
