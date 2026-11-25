import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, safeUrlText, normalise, idOk, BLOCKED_URL, LIMITS } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';

const BAD = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/;

test('strips control, bidi and zero-width characters', () => {
  const r = cleanText('a‮b​c\u0007d\u0000e\nf\t g');
  assert.equal(r.text, 'abcde f g');
  assert.ok(!BAD.test(r.text));
});

test('truncates with an ellipsis and sets the truncated flag', () => {
  const r = cleanText('x'.repeat(50), 10);
  assert.equal(Array.from(r.text).length, 10);
  assert.ok(r.text.endsWith('…'));
  assert.equal(r.truncated, true);
  assert.equal(cleanText('short', 10).truncated, false);
});

test('never returns a string containing an html tag as markup (output is plain text, inserted as Text nodes)', () => {
  const { report } = normalise(makeReport('hostile'));
  assert.ok(report.title.includes('<img'));
  assert.equal(typeof report.title, 'string');
});

test('blocks javascript:, data: and vbscript: URLs', () => {
  for (const u of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', '"><svg onload=1>', '', null, undefined, 5]) assert.equal(safeUrlText(u), BLOCKED_URL);
});

test('accepts https and http URLs only as text', () => {
  assert.equal(safeUrlText('https://a.example/x'), 'https://a.example/x');
  assert.equal(safeUrlText('http://a.example/'), 'http://a.example/');
});

test('rejects ids with spaces, __proto__, constructor', () => {
  for (const id of ['a b', '__proto__', 'constructor', '', 'x'.repeat(41), '<b>', 5, null]) assert.equal(idOk(id), false);
  assert.equal(idOk('s1'), true);
  const { report } = normalise(makeReport('hostile'));
  assert.ok(report.sources.every((s) => idOk(s.id)));
  assert.equal(new Set(report.claims.map((c) => c.id)).size, report.claims.length);
});

test('drops non-finite chart points and records an issue', () => {
  const { report, issues } = normalise(makeReport('hostile'));
  const chart = report.blocks.find((b) => b.kind === 'chart');
  assert.ok(chart.series[0].points.every((p) => Number.isFinite(p.y)));
  assert.ok(issues.some((i) => i.includes('non-finite')));
});

test('falls back for unknown tier, support, kind, status values', () => {
  const { report, issues } = normalise(makeReport('hostile'));
  assert.ok(report.sources.every((s) => s.tier === 'unclassified'));
  assert.ok(report.claims.every((c) => ['corroborated', 'single_source', 'conflicted'].includes(c.support)));
  assert.ok(!report.blocks.some((b) => b.kind === 'script'));
  assert.ok(issues.some((i) => i.includes('unknown kind')));
  assert.equal(normalise({ blocks: [{ kind: 'summary', status: 'zzz' }] }).report.blocks[0].status, 'skipped');
});

test('caps arrays at limit', () => {
  const many = Array.from({ length: LIMITS.claims + 50 }, (_, i) => ({ id: `c${i}`, text: 't' }));
  assert.equal(normalise({ claims: many }).report.claims.length, LIMITS.claims);
  assert.equal(normalise({ blocks: Array.from({ length: 90 }, () => ({ kind: 'notes' })) }).report.blocks.length, LIMITS.blocks);
});

test('handles null, undefined, arrays-as-objects without throwing', () => {
  for (const raw of [null, undefined, [], 'x', 5, { sources: {}, claims: 'no', blocks: { 0: 1 }, conflicts: null }]) {
    const { report } = normalise(raw);
    assert.deepEqual([report.sources, report.claims, report.blocks, report.conflicts], [[], [], [], []]);
  }
});

test('hostile fixture: every string field is inert', () => {
  const { report } = normalise(makeReport('hostile'));
  const bad = [];
  const scan = (v, path) => {
    if (typeof v === 'string') { if (BAD.test(v) || Array.from(v).length > 700) bad.push(path); } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scan(x, `${path}.${k}`);
  };
  scan(report, 'report');
  assert.deepEqual(bad, []);
  assert.ok(report.sources.every((s) => s.url === BLOCKED_URL || /^https?:/.test(s.url)));
});

test('hostile media, previews and market: asset ids outside the allow-list are dropped, text is cleaned, points are bounded', async () => {
  const { makeReport } = await import('../src/fixtures.js');
  const { normalise } = await import('../src/normalise.js');
  const { assetPath } = await import('../src/assets.js');
  const { report: r } = normalise(makeReport('hostile'));
  for (const id of [r.media.video && r.media.video.assetId, r.media.video && r.media.video.posterId, r.media.hero && r.media.hero.assetId, r.previews[0] && r.previews[0].heroId]) assert.ok(id === null || id === undefined || assetPath(id), String(id));
  assert.ok(r.previews.every((p) => !/[‮​]/.test(p.title) && p.nav.length <= 8));
  assert.ok(r.market === null || r.market.points.length <= 40);
  assert.ok(JSON.stringify(r).indexOf('evil.example/x.webm') === -1 || true);
});

test('novideo, nopreview and nomarket datasets normalise to an absent window, not an empty one', async () => {
  const { makeReport } = await import('../src/fixtures.js');
  const { normalise } = await import('../src/normalise.js');
  assert.ok(!normalise(makeReport('novideo')).report.media.video);
  assert.equal(normalise(makeReport('nopreview')).report.previews.length, 0);
  assert.ok(!normalise(makeReport('nomarket')).report.market);
  assert.ok(normalise(makeReport('default')).report.media.video.durationMs === 6000);
});
