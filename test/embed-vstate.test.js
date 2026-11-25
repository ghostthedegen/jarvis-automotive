import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNALLING, TIMEOUT_MS, init, statusText, step } from '../src/embed/vstate.js';

const run = (st, ...evs) => evs.reduce(step, st);
const E = (type, extra = {}) => ({ type, ...extra });

test('idle is the first state and loads nothing; load starts loading', () => {
  const s = init('youtube');
  assert.equal(s.status, 'idle');
  assert.equal(run(s, E('load')).status, 'loading');
  assert.equal(run(s, E('ready')).status, 'idle', 'never ready before it is loading');
  assert.equal(run(s, E('player-state', { value: 'playing' })).status, 'idle');
});

test('YouTube and TikTok: loading -> ready only on the platform signal, then playing, paused, ended', () => {
  for (const p of SIGNALLING) {
    let s = run(init(p), E('load'));
    assert.equal(s.status, 'loading');
    assert.equal(run(s, E('loaded')).status, 'loading', 'a frame load is not a ready signal');
    s = run(s, E('ready'));
    assert.equal(s.status, 'ready');
    s = run(s, E('player-state', { value: 'playing' }));
    assert.equal(s.status, 'playing');
    assert.equal(run(s, E('player-state', { value: 'paused' })).status, 'paused');
    assert.equal(run(s, E('player-state', { value: 'ended' })).status, 'ended');
    assert.equal(run(s, E('player-state', { value: 'bogus' })), s);
  }
});

test('Instagram and Facebook: frame load gives loaded-unverified and they never reach ready or playing', () => {
  for (const p of ['instagram', 'facebook']) {
    let s = run(init(p), E('load'));
    s = run(s, E('ready'), E('player-state', { value: 'playing' }));
    assert.equal(s.status, 'loading');
    s = run(s, E('loaded'), E('ready'), E('player-state', { value: 'playing' }), E('play-request'));
    assert.equal(s.status, 'loaded');
    assert.equal(statusText(s, p), 'PLAYER LOADED · PLAYBACK NOT CONFIRMED');
  }
});

test('errors move any live state to error with their kind; idle ignores them', () => {
  assert.equal(run(init('youtube'), E('error', { kind: 'timeout' })).status, 'idle');
  for (const st of ['loading', 'ready', 'playing']) {
    let s = run(init('tiktok'), E('load'));
    if (st !== 'loading') s = run(s, E('ready'));
    if (st === 'playing') s = run(s, E('player-state', { value: 'playing' }));
    const e = run(s, E('error', { kind: 'private-or-removed' }));
    assert.deepEqual([e.status, e.kind], ['error', 'private-or-removed']);
  }
  assert.equal(run(init('youtube'), E('load'), E('error', {})).kind, 'unknown');
});

test('timeout only applies while loading and uses the per-platform budget', () => {
  assert.deepEqual(TIMEOUT_MS, { youtube: 12000, tiktok: 12000, instagram: 15000, facebook: 15000 });
  const e = run(init('instagram'), E('load'), E('timeout'));
  assert.deepEqual([e.status, e.kind], ['error', 'timeout']);
  assert.equal(run(init('youtube'), E('load'), E('ready'), E('timeout')).status, 'ready');
  assert.equal(run(init('instagram'), E('load'), E('loaded'), E('timeout')).status, 'loaded');
});

test('autoplay blocked returns to ready (not an error) and a play request marks the second click', () => {
  let s = run(init('tiktok'), E('load'), E('ready'), E('autoplay-blocked'));
  assert.equal(s.status, 'ready');
  s = run(s, E('play-request'));
  assert.equal(s.requested, true);
  assert.match(statusText(s, 'tiktok'), /STARTING/);
  assert.equal(run(s, E('player-state', { value: 'playing' })).requested, false);
});

test('stop from every state ends in idle; a second load works', () => {
  const paths = [[], [E('load')], [E('load'), E('ready')], [E('load'), E('ready'), E('player-state', { value: 'playing' })], [E('load'), E('error', { kind: 'timeout' })]];
  for (const p of paths) assert.equal(run(init('youtube'), ...p, E('stop')).status, 'idle');
  assert.equal(run(init('facebook'), E('load'), E('loaded'), E('stop')).status, 'idle');
  assert.equal(run(init('facebook'), E('load'), E('loaded'), E('stop'), E('load')).status, 'loading');
});

test('manifest availability skips loading: removed, private and restricted start in the fallback and stay there', () => {
  for (const a of ['removed', 'private', 'restricted']) {
    const s = init('youtube', a);
    assert.deepEqual([s.status, s.kind], ['error', 'reported']);
    assert.equal(run(s, E('load')), s);
    assert.equal(run(s, E('stop')), s);
  }
  assert.equal(init('youtube', 'ok').status, 'idle');
  assert.equal(init('youtube', 'unknown').status, 'idle');
});

test('the status text is plain and never says playable before ready', () => {
  const idle = statusText(init('youtube'), 'YouTube');
  assert.match(idle, /NOT LOADED/);
  for (const st of [init('youtube'), run(init('youtube'), E('load')), run(init('instagram'), E('load'), E('loaded'))]) assert.ok(!/READY|PLAYING|PLAYABLE/.test(statusText(st, 'x')), statusText(st, 'x'));
});

test('events do not mutate their input and unknown events return the same object', () => {
  const s = init('youtube');
  const frozen = Object.freeze({ ...s });
  assert.doesNotThrow(() => step(frozen, E('load')));
  assert.equal(step(s, E('nonsense')), s);
});

test('autoplay blocked before readiness does not claim the player is ready', () => {
  const loading = step(init('youtube'), { type: 'load' });
  assert.equal(step(loading, { type: 'autoplay-blocked' }).status, 'loading');
});
