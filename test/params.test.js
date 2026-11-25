import test from 'node:test';
import assert from 'node:assert/strict';
import { parseParams, STATES, DATA_KINDS, WIN_IDS, DOCK_MODES } from '../src/params.js';

test('every documented state parses; the default is before', () => {
  for (const s of STATES) assert.equal(parseParams(`?state=${s}`).state, s);
  assert.equal(parseParams('').state, 'before');
  assert.deepEqual(STATES, ['before', 'progress', 'ready', 'opening', 'panels', 'expanded', 'moved', 'minimised', 'strip-extras', 'video', 'closing', 'after']);
  for (const k of ['long', 'sparse', 'zero', 'one', 'many', 'hostile', 'failed', 'novideo', 'nopreview', 'nomarket']) assert.ok(DATA_KINDS.includes(k));
  assert.deepEqual(WIN_IDS, ['summary', 'video', 'article', 'chart', 'findings', 'sources', 'recommendation', 'price', 'growth', 'conflicts']);
  assert.deepEqual(DOCK_MODES, ['edge', '1', '0']);
});

test('parses every key; unknown values fall back with an issue', () => {
  const p = parseParams('?state=expanded&freeze=1&data=long&sources=500&page=3&win=video&dock=0&motion=reduce&check=flow&debug=1&auto=1');
  assert.deepEqual([p.state, p.freeze, p.data, p.sources, p.page, p.win, p.dock, p.motion, p.check, p.debug, p.auto], ['expanded', true, 'long', 500, 3, 'video', '0', 'reduce', 'flow', true, true]);
  assert.equal(p.issues.length, 0);
  const bad = parseParams('?state=nope&data=<x>&sources=7&motion=fast&page=0&check=9&win=zz&dock=2');
  assert.deepEqual([bad.state, bad.data, bad.sources, bad.motion, bad.page, bad.check, bad.win, bad.dock], ['before', 'default', null, null, 1, null, null, 'edge']);
  assert.equal(bad.issues.length, 8);
  assert.ok(bad.issues.every((i) => !i.includes('<')));
});

test('the dock defaults to the JARVIS edge reveal; 1 is always shown, 0 is none', () => {
  assert.equal(parseParams('').dock, 'edge');
  assert.equal(parseParams('?dock=1').dock, '1');
  assert.equal(parseParams('?dock=0').dock, '0');
  assert.equal(parseParams('?dock=edge').dock, 'edge');
});

test('win is null unless given (each state picks its own default panel)', () => {
  assert.equal(parseParams('?state=expanded').win, null);
  assert.equal(parseParams('?state=expanded&win=chart').win, 'chart');
  assert.equal(parseParams('?win=article').win, 'article');
});

test('freeze defaults: progress 24000, opening 900, closing 70, video 2400; others end; t ignored without freeze', () => {
  assert.equal(parseParams('?state=progress&freeze=1').t, 24000);
  assert.equal(parseParams('?state=opening&freeze=1').t, 900);
  assert.equal(parseParams('?state=closing&freeze=1').t, 70);
  assert.equal(parseParams('?state=video&freeze=1').t, 2400);
  assert.equal(parseParams('?state=panels&freeze=1').t, 'end');
  assert.equal(parseParams('?state=opening&freeze=1&t=100').t, 100);
  assert.equal(parseParams('?state=opening&freeze=1&t=end').t, 'end');
  const loose = parseParams('?state=opening&t=100');
  assert.equal(loose.t, 'end');
  assert.ok(loose.issues.some((i) => i.startsWith('t:')));
  assert.ok(parseParams('?state=opening&freeze=1&t=abc').issues.some((i) => i.startsWith('t:')));
});

test('?live=1 enables the platform-case data names; without it they fall back to default with an issue', async () => {
  const { LIVE_DATA } = await import('../src/params.js');
  const { LIVE_VIDEOS } = await import('../src/embed/live-fixtures.js');
  assert.deepEqual(Object.keys(LIVE_VIDEOS).sort(), [...LIVE_DATA].sort());
  for (const name of LIVE_DATA) {
    assert.equal(parseParams(`?live=1&state=video&data=${name}`).data, name);
    const off = parseParams(`?state=video&data=${name}`);
    assert.equal(off.data, 'default');
    assert.ok(off.issues.some((i) => i.startsWith('data:')));
  }
  assert.equal(parseParams('?live=1').live, true);
  assert.equal(parseParams('?live=0').live, false);
});
