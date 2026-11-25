import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom, walk } from './shim.js';
import { makeReport } from '../src/fixtures.js';
import { normalise } from '../src/normalise.js';
import { buildIndex } from '../src/model.js';
import { renderSources } from '../src/ui/win-sources.js';

installDom();
test('window backing stays opaque when content is dimmed and entry stays in its cell', () => {
  const css = readFileSync(new URL('../styles/windows.css', import.meta.url), 'utf8');
  const rule = css.match(/\.rw \{[\s\S]*?\}/)[0];
  assert.match(rule, /background:\s*#06121f/);
  assert.doesNotMatch(rule.match(/opacity:[^;]+/)[0], /--dm/);
  assert.doesNotMatch(rule.match(/transform:[^;]+/)[0], /--pp/);
  assert.match(css, /\.rw > \.rw-tb, \.rw > \.rw-body \{ opacity:.*--dm/);
  assert.match(css, /\(var\(--pp\) - \.85\)/);
});
test('sources fit five compact rows at target sizes and twelve cards when expanded', () => {
  const { report } = normalise(makeReport('default'));
  for (const [tier, bodyH, pad, mode, expected, pages] of [['md',130,10,'tile',5,9], ['sm',122,8,'tile',4,11], ['md',610,10,'full',12,4]]) {
    const ctx = { model: { report, ix: buildIndex(report) }, tier, bodyH, pad, mode, page: 1 };
    const nodes = renderSources(ctx); let count = 0;
    nodes.forEach((n) => walk(n, (x) => { if (/\b(src-row|scard)\b/.test(x.attrs?.class || '')) count++; }));
    assert.equal(count, expected); assert.equal(ctx.pages, pages);
  }
});

test('video pauses when hidden or walkthrough moves away and unregisters media listeners', () => {
  const stage = readFileSync(new URL('../src/stage.js', import.meta.url), 'utf8');
  const video = readFileSync(new URL('../src/ui/win-video.js', import.meta.url), 'utf8');
  assert.match(stage, /videoControlsInert\(scene, id\)/);
  assert.match(video, /unlisten\.forEach\(\(off\) => off\(\)\)/);
});

test('market chart and narration derive labels from sourced value and unit', async () => {
  const { windowSet, walkText } = await import('../src/model.js');
  const { renderGrowth } = await import('../src/ui/win-charts.js');
  const raw = makeReport('default'); raw.market.points[0].label = '£999 bn';
  const { report } = normalise(raw); const set = windowSet(report);
  const nodes = renderGrowth({ model: { ...set, report }, mode: 'full', tier: 'xl', bodyW: 800, bodyH: 400, pad: 12 });
  const text = []; nodes.forEach((n) => walk(n, (x) => { if (x.nodeType === 3) text.push(x.text); }));
  assert.ok(text.includes('£4.1 bn')); assert.ok(!text.includes('£999 bn'));
  assert.match(walkText('growth', report, set), /£4\.1 bn/); assert.doesNotMatch(walkText('growth', report, set), /999/);
});

test('video pauses whenever its controls become inaccessible', async () => {
  const { videoControlsInert } = await import('../src/stage.js');
  const scene = { phase: 'open', wm: { wins: { video: 'open' }, max: null }, walk: null };
  assert.equal(videoControlsInert(scene, 'video'), false);
  assert.equal(videoControlsInert({ ...scene, wm: { ...scene.wm, max: 'price' } }, 'video'), true);
  assert.equal(videoControlsInert({ ...scene, wm: { ...scene.wm, max: 'video' } }, 'video'), false);
  assert.equal(videoControlsInert({ ...scene, wm: { ...scene.wm, wins: { video: 'min' } } }, 'video'), true);
  assert.equal(videoControlsInert({ ...scene, walk: { ids: ['price'], step: 0 } }, 'video'), true);
  assert.equal(videoControlsInert({ ...scene, phase: 'closing' }, 'video'), true);
});

test('rejected video shows a text-only unavailable state: title and source, no control bar, no play button', async () => {
  const { createVideo } = await import('../src/ui/win-video.js');
  const report = normalise(makeReport('default')).report; report.media.video.assetId = null;
  const { windowSet } = await import('../src/model.js'); const set = windowSet(report);
  const v = createVideo({ ...set, num: new Map() }, () => () => {}); const nodes = [];
  walk(v.el, (n) => nodes.push(n));
  assert.ok(nodes.some((n) => n.text === 'VIDEO UNAVAILABLE'));
  assert.ok(nodes.some((n) => n.text === report.media.video.title));
  assert.equal(nodes.filter((n) => n.attrs && (n.attrs['data-act'] || String(n.attrs.class || '').includes('vd-bar'))).length, 0);
  assert.ok(!nodes.some((n) => n.tag === 'button' || n.tag === 'video'));
  v.act('vd-play'); v.step(1000); v.freeze(10, true); v.pause(); v.dispose();
});

test('small source rows fill available height and full chart bars widen', async () => {
  const css = readFileSync(new URL('../styles/windows.css', import.meta.url), 'utf8');
  assert.match(css, /\.src-row \{ flex: 1 1 0/); assert.doesNotMatch(css, /\.src-row[^}]*height: 16px/);
  const { drawBar } = await import('../src/ui/win-charts.js');
  const svg = drawBar([{ x: 'A', y: 1 }, { x: 'B', y: 2 }], 1000, 300, { fs: 12, axis: true, full: true, labels: ['1','2'], aria: 'chart' });
  const bars = []; walk(svg, (n) => { if (n.tag === 'rect') bars.push(n); });
  assert.ok(bars.every((n) => Number(n.attrs.width) > 64));
});

test('read time includes report prose beyond claims and sources wording is accurate', async () => {
  const { windowSet, walkText } = await import('../src/model.js');
  const raw = makeReport('default'); raw.claims.forEach((c) => { c.text = ''; });
  raw.previews[0].paragraphs = Array(6).fill('word '.repeat(75));
  const { report } = normalise(raw);
  assert.ok(report.readMinutes >= 2);
  assert.match(walkText('sources', report, windowSet(report)), /sources are listed/);
});
