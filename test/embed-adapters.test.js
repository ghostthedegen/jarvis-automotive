import test from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS, REFERRER, SANDBOX, createEmbed } from '../src/embed/adapters.js';
import { openOriginal } from '../src/embed/open.js';

const YT = 'jNQXAC9IVRw';
const TT = '6718335390845095173';
const URLS = {
  youtube: `https://www.youtube.com/watch?v=${YT}`, tiktok: `https://www.tiktok.com/@scout2015/video/${TT}`,
  instagram: 'https://www.instagram.com/reel/DEqUnhhzuyt/', facebook: 'https://www.facebook.com/facebook/videos/10153231379946729/',
};

/** A fake DOM, window, clock and iframe: records every attribute, listener, timer and posted message. */
function rig(platform, url = URLS[platform]) {
  const posts = [];
  const listeners = [];
  const timers = [];
  const contentWindow = { postMessage: (m, o) => posts.push([m, o]) };
  const frame = {
    attrs: {}, removed: false, listeners: [], contentWindow,
    setAttribute(k, v) { this.attrs[k] = v; }, remove() { this.removed = true; },
  };
  const host = { kids: [], appendChild(c) { this.kids.push(c); } };
  const doc = { created: [], createElement(t) { this.created.push(t); return frame; } };
  const win = {};
  const register = (target, type, fn) => { const rec = { target, type, fn }; listeners.push(rec); return () => { listeners.splice(listeners.indexOf(rec), 1); }; };
  const after = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; };
  const events = [];
  const emb = createEmbed({ spec: { url }, host, doc, win, origin: 'http://127.0.0.1:8771', register, after, onEvent: (e) => events.push(e) });
  const send = (data, o = {}) => listeners.filter((l) => l.type === 'message').forEach((l) => l.fn({ source: contentWindow, origin: ADAPTERS[platform].origin, data, ...o }));
  const loadFrame = () => listeners.filter((l) => l.target === frame && l.type === 'load').forEach((l) => l.fn());
  const fire = (i) => { const t = timers.filter((x) => x.live)[i]; t.live = false; t.fn(); };
  return { emb, frame, host, doc, win, posts, listeners, timers, events, send, loadFrame, fire, contentWindow };
}
const yt = (event, info) => JSON.stringify({ event, info, channel: 'widget', id: 'jarvis' });
const info = (extra) => yt('infoDelivery', extra);

test('attribute strings are exact and the same for all four: sandbox, referrerpolicy, loading, allow lists', () => {
  assert.equal(SANDBOX, 'allow-scripts allow-same-origin allow-presentation');
  assert.equal(REFERRER, 'strict-origin-when-cross-origin');
  const allow = { youtube: 'autoplay; fullscreen; encrypted-media', tiktok: 'autoplay; fullscreen', instagram: 'fullscreen', facebook: 'fullscreen; autoplay' };
  for (const p of Object.keys(URLS)) {
    const r = rig(p);
    r.emb.start();
    assert.deepEqual(r.doc.created, ['iframe']);
    assert.deepEqual([r.frame.attrs.sandbox, r.frame.attrs.referrerpolicy, r.frame.attrs.loading, r.frame.attrs.allow], [SANDBOX, REFERRER, 'eager', allow[p]], p);
    assert.ok(!/allow-(top-navigation|popups|forms|modals|downloads|pointer-lock)/.test(r.frame.attrs.sandbox));
    assert.ok(!/camera|microphone|geolocation|display-capture/.test(r.frame.attrs.allow));
    assert.equal(r.host.kids[0], r.frame);
  }
});

test('iframe src is built from the validated id and the exact embed host, never from the input string', () => {
  const src = (p, url) => { const r = rig(p, url); r.emb.start(); return r.frame.attrs.src; };
  assert.equal(src('youtube'), `https://www.youtube-nocookie.com/embed/${YT}?enablejsapi=1&origin=${encodeURIComponent('http://127.0.0.1:8771')}&playsinline=1&controls=1&rel=0&autoplay=1`);
  assert.equal(src('youtube', `https://youtu.be/${YT}?si=<script>&x=y`).includes('script'), false);
  assert.equal(src('tiktok'), `https://www.tiktok.com/player/v1/${TT}?controls=1&autoplay=1&rel=0&description=0&music_info=0`);
  assert.equal(src('instagram'), 'https://www.instagram.com/reel/DEqUnhhzuyt/embed/');
  assert.equal(src('instagram', 'https://www.instagram.com/p/DEqUnhhzuyt/'), 'https://www.instagram.com/p/DEqUnhhzuyt/embed/');
  assert.equal(src('facebook'), `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(URLS.facebook)}&show_text=false&width=560`);
  for (const bad of ['javascript:alert(1)', 'https://evil.example/x', 'https://youtube.com.evil.example/watch?v=' + YT, 'http://www.youtube.com/watch?v=' + YT, '', null]) assert.throws(() => rig('youtube', bad), /not a platform video/, String(bad));
});

test('nothing is created before start, and start twice creates one frame', () => {
  const r = rig('youtube');
  assert.equal(r.doc.created.length, 0);
  assert.equal(r.listeners.length, 0);
  r.emb.start(); r.emb.start();
  assert.equal(r.doc.created.length, 1);
});

test('YouTube: listening handshake repeats until onReady; ready only on a playable infoDelivery', () => {
  const r = rig('youtube');
  r.emb.start();
  r.loadFrame();
  assert.deepEqual(r.posts[0], [JSON.stringify({ event: 'listening', id: 'jarvis', channel: 'widget' }), 'https://www.youtube-nocookie.com']);
  r.fire(1); // the repeat timer (the first live timer is the load timeout)
  assert.equal(r.posts.length, 2);
  r.send(yt('onReady', null));
  assert.deepEqual(r.events, []); // onReady alone is not "ready": bad ids also send it
  r.fire(1);
  assert.equal(r.posts.length, 2, 'the handshake stops once the player answered');
  r.send(info({ playerState: -1, videoData: { isPlayable: true, errorCode: null } }));
  assert.deepEqual(r.events, [{ type: 'ready' }]);
});

test('YouTube: a bad or removed id sends onReady then onError 150: never ready, error embed-disabled', () => {
  const r = rig('youtube');
  r.emb.start(); r.loadFrame();
  r.send(yt('onReady', null));
  r.send(yt('initialDelivery', { apiInterface: ['playVideo'] }));
  r.send(yt('onError', 150));
  assert.deepEqual(r.events, [{ type: 'error', kind: 'embed-disabled' }]);
});

test('YouTube error codes map: 2 invalid, 5 player, 100 private-or-removed, 101 and 150 embed-disabled, 153 referrer, other unknown', () => {
  const want = { 2: 'invalid', 5: 'player', 100: 'private-or-removed', 101: 'embed-disabled', 150: 'embed-disabled', 153: 'referrer', 7: 'unknown', null: 'unknown' };
  for (const [code, kind] of Object.entries(want)) {
    const r = rig('youtube'); r.emb.start();
    r.send(yt('onError', code === 'null' ? null : Number(code)));
    assert.deepEqual(r.events, [{ type: 'error', kind }], code);
  }
});

test('YouTube states come from infoDelivery.playerState and onStateChange, once per change; commands are exact', () => {
  const r = rig('youtube');
  r.emb.start(); r.loadFrame();
  r.send(yt('onReady', null));
  r.send(info({ playerState: -1, videoData: { isPlayable: true } }));
  r.events.length = 0;
  r.send(info({ playerState: 3 }));
  r.send(info({ playerState: 1 }));
  r.send(info({ playerState: 1 }));
  r.send(yt('onStateChange', 2));
  r.send(yt('onStateChange', 0));
  assert.deepEqual(r.events.map((e) => e.value), ['playing', 'paused', 'ended']);
  r.posts.length = 0;
  r.emb.play(); r.emb.pause();
  assert.deepEqual(r.posts, ['playVideo', 'pauseVideo'].map((f) => [JSON.stringify({ event: 'command', func: f, args: [], id: 'jarvis', channel: 'widget' }), 'https://www.youtube-nocookie.com']));
  r.send(yt('onAutoplayBlocked', null));
  assert.deepEqual(r.events.at(-1), { type: 'autoplay-blocked' });
});

test('TikTok: ready, states, errors and commands follow the documented protocol', () => {
  const r = rig('tiktok');
  r.emb.start(); r.loadFrame();
  const m = (type, value) => ({ 'x-tiktok-player': true, type, value });
  r.send('[tea-sdk]ready'); r.send(m('onError', 1)); r.send({ type: 'onPlayerReady' });
  assert.deepEqual(r.events, [], 'unmarked and legacy messages are ignored');
  r.send(m('onStateChange', 1));
  assert.deepEqual(r.events, [], 'a state before ready is ignored');
  r.send(m('onPlayerReady'));
  r.send(m('onStateChange', 1)); r.send(m('onStateChange', 2)); r.send(m('onStateChange', 0)); r.send(m('onStateChange', 3));
  assert.deepEqual(r.events.map((e) => e.type === 'ready' ? 'ready' : e.value), ['ready', 'playing', 'paused', 'ended']);
  r.emb.play(); r.emb.pause();
  assert.deepEqual(r.posts, [[{ 'x-tiktok-player': true, type: 'play' }, 'https://www.tiktok.com'], [{ 'x-tiktok-player': true, type: 'pause' }, 'https://www.tiktok.com']]);
});

test('TikTok error codes: 1001 private-or-removed, 2001 server, 3001 player, 3002 autoplay blocked (not an error)', () => {
  const m = (code) => ({ 'x-tiktok-player': true, type: 'onPlayerError', value: { errorCode: code, errorType: 'X' } });
  const out = {};
  for (const code of [1001, 2001, 3001, 3002, 9]) { const r = rig('tiktok'); r.emb.start(); r.send(m(code)); out[code] = r.events[0]; }
  assert.deepEqual(out, { 1001: { type: 'error', kind: 'private-or-removed' }, 2001: { type: 'error', kind: 'server' }, 3001: { type: 'error', kind: 'player' }, 3002: { type: 'autoplay-blocked' }, 9: { type: 'error', kind: 'unknown' } });
});

test('Instagram and Facebook: the frame load is the only event; their messages and commands do nothing', () => {
  for (const p of ['instagram', 'facebook']) {
    const r = rig(p);
    r.emb.start();
    r.send({ type: 'LOADING', details: {} });
    r.send(yt('onReady', null)); r.send({ 'x-tiktok-player': true, type: 'onPlayerReady' });
    assert.deepEqual(r.events, [], p);
    r.loadFrame();
    assert.deepEqual(r.events, [{ type: 'loaded' }], p);
    r.emb.play(); r.emb.pause();
    assert.deepEqual(r.posts, [], 'no command is ever sent to a player with no API');
    assert.equal(r.emb.caps.play, false);
  }
});

test('messages from the wrong origin, the wrong source or in unknown shapes are ignored', () => {
  const r = rig('youtube');
  r.emb.start();
  const good = yt('onError', 100);
  r.send(good, { origin: 'https://www.youtube.com' });
  r.send(good, { origin: 'https://www.youtube-nocookie.com.evil.example' });
  r.send(good, { source: { postMessage() {} } });
  r.send(good, { source: null });
  for (const junk of [null, undefined, 42, '', 'not json', '[1,2]', '{"event":5}', JSON.stringify({ event: 'unknown' }), 'x'.repeat(200000), { event: 'onError', info: 100 }.toString()]) r.send(junk);
  assert.deepEqual(r.events, []);
  r.send(good);
  assert.deepEqual(r.events, [{ type: 'error', kind: 'private-or-removed' }]);
});

test('the load timeout goes through the injected clock, is cancelled by a signal, and fires once otherwise', () => {
  const a = rig('instagram');
  a.emb.start();
  assert.deepEqual(a.timers.map((t) => t.ms), [15000]);
  a.fire(0);
  assert.deepEqual(a.events, [{ type: 'timeout' }]);
  const b = rig('youtube');
  b.emb.start();
  assert.equal(b.timers[0].ms, 12000);
  b.loadFrame();
  b.send(yt('onReady', null));
  b.send(info({ videoData: { isPlayable: true } }));
  assert.equal(b.timers[0].live, false, 'a ready signal cancels the timeout');
});

test('stop pauses through the API when ready, blanks and removes the frame, and leaves no listener or timer', () => {
  const r = rig('youtube');
  r.emb.start(); r.loadFrame();
  r.send(yt('onReady', null)); r.send(info({ playerState: -1, videoData: { isPlayable: true } }));
  r.posts.length = 0;
  r.emb.stop();
  assert.equal(JSON.parse(r.posts[0][0]).func, 'pauseVideo');
  assert.deepEqual([r.frame.attrs.src, r.frame.removed, r.listeners.length, r.timers.filter((t) => t.live).length, r.emb.frame], ['about:blank', true, 0, 0, null]);
  r.send(yt('onError', 100));
  assert.deepEqual(r.events.filter((e) => e.type === 'error'), [], 'a message after stop is ignored');
  r.emb.stop(); // idempotent
  for (const p of ['instagram', 'facebook', 'tiktok']) { const x = rig(p); x.emb.start(); x.emb.stop(); assert.deepEqual([x.frame.removed, x.listeners.length, x.timers.filter((t) => t.live).length, x.posts.length], [true, 0, 0, 0], p); }
});

test('after stop the player can be started again from scratch', () => {
  const r = rig('youtube');
  r.emb.start(); r.loadFrame(); r.send(yt('onReady', null)); r.send(info({ videoData: { isPlayable: true } }));
  r.emb.stop();
  r.emb.start();
  assert.equal(r.doc.created.length, 2);
  r.loadFrame();
  r.send(yt('onReady', null)); r.send(info({ videoData: { isPlayable: true } }));
  assert.equal(r.events.filter((e) => e.type === 'ready').length, 2);
});

test('no postMessage to a wildcard origin anywhere in the adapters', () => {
  const r = rig('youtube'); r.emb.start(); r.loadFrame();
  for (const [, o] of r.posts) assert.ok(o && o !== '*');
});

test('openOriginal opens the validated URL with noopener,noreferrer and refuses everything else', () => {
  const calls = [];
  const open = (...a) => calls.push(a);
  assert.equal(openOriginal(`https://youtu.be/${YT}?si=1`, { open }), true);
  assert.deepEqual(calls[0], [`https://www.youtube.com/watch?v=${YT}`, '_blank', 'noopener,noreferrer']);
  assert.equal(openOriginal('https://news.example.org/a#frag', { open }), true);
  assert.equal(calls[1][0], 'https://news.example.org/a');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://www.youtube.com/watch?v=' + YT, 'https://192.168.0.1/x', 'https://u:p@news.example.org/', '', null, undefined]) assert.equal(openOriginal(bad, { open }), false, String(bad));
  assert.equal(calls.length, 2);
  assert.equal(openOriginal('https://news.example.org/a', { open: null }), false);
});
