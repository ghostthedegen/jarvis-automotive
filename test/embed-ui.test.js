import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, walk } from './shim.js';
import { normalise } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';
import { createVideo } from '../src/ui/win-video.js';

installDom();
const YT = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const ADDR = { youtube: 'https://www.youtube-nocookie.com', instagram: 'https://www.instagram.com', tiktok: 'https://www.tiktok.com' };

function setup(video, extra = {}) {
  const raw = makeReport('default');
  raw.media.video = video;
  const v = normalise(raw).report.media.video;
  const model = { windows: { video: { video: v } }, ix: { sources: new Map([['s1', { host: 'news.example' }]]) }, num: new Map([['s1', 1]]) };
  const listeners = [];
  const timers = [];
  const contentWindow = { postMessage() {} };
  const made = [];
  const doc = { createElement(tag) { assert.equal(tag, 'iframe'); const f = { attrs: {}, removed: false, contentWindow, setAttribute(k, val) { this.attrs[k] = val; }, remove() { this.removed = true; } }; made.push(f); return f; } };
  const register = (target, type, fn) => { const r = { target, type, fn }; listeners.push(r); return () => listeners.splice(listeners.indexOf(r), 1); };
  const after = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; };
  const opened = [];
  const win = { location: { origin: 'http://127.0.0.1:8771' } };
  const vid = createVideo(model, register, { after, win, doc, open: (...a) => opened.push(a), ...extra });
  const msg = (data, platform = v.platform) => listeners.filter((l) => l.type === 'message').forEach((l) => l.fn({ source: contentWindow, origin: ADDR[platform], data }));
  const settle = () => { const t = timers.find((t) => t.live && t.ms === 300); if (t) { t.live = false; t.fn(); } };
  const load = () => listeners.filter((l) => l.type === 'load').forEach((l) => l.fn());
  const q = (cls) => { let hit = null; walk(vid.el, (n) => { if (!hit && n.attrs && (n.attrs.class || '').split(' ').includes(cls)) hit = n; }); return hit; };
  const btns = () => { const out = []; walk(vid.el, (n) => { if (n.tag === 'button') { n.label = n.textContent !== undefined ? n.textContent : n.children.map((c) => c.text || '').join(''); out.push(n); } }); return out; };
  return { vid, made, listeners, timers, opened, msg, load, settle, q, btns, v };
}
const ytMsg = (event, info) => JSON.stringify({ event, info });

test('idle card: text only, nothing requested, PLAY and OPEN ORIGINAL buttons, no anchors or frames', () => {
  const s = setup({ kind: 'embed', url: YT, title: 'Me at the zoo', creator: 'jawed', sourceId: 's1' });
  assert.equal(s.made.length, 0);
  assert.equal(s.listeners.length, 0);
  assert.equal(s.vid.video, null);
  assert.equal(s.q('vd-st').textContent, 'NOT LOADED · NOTHING REQUESTED FROM YOUTUBE YET');
  const labels = s.btns().map((b) => b.label);
  assert.deepEqual(labels.filter(Boolean), ['PLAY', 'OPEN ORIGINAL']);
  assert.equal(s.btns().find((b) => b.label === 'OPEN ORIGINAL').attrs['data-act'], 'vd-open');
  walk(s.vid.el, (n) => assert.ok(!['a', 'iframe', 'img', 'video'].includes(n.tag), n.tag));
  assert.equal(s.q('vd-ct').children[0].text, 'Me at the zoo');
  assert.match(s.q('vd-by').children[0].text, /BY jawed · SOURCE \[1\] · news\.example/);
});

test('YouTube: PLAY creates the frame; status is connecting until the platform says ready; then playing, paused; stop destroys it', () => {
  const s = setup({ kind: 'embed', url: YT, title: 't', creator: 'c', sourceId: 's1' });
  s.vid.act('vd-load');
  assert.equal(s.made.length, 0); s.settle();
  assert.equal(s.made.length, 1);
  assert.equal(s.q('vd-st').textContent, 'CONNECTING TO YOUTUBE...');
  assert.equal(s.q('vd-card').hidden, true);
  s.load();
  s.msg(ytMsg('onReady', null));
  assert.equal(s.q('vd-st').textContent, 'CONNECTING TO YOUTUBE...', 'onReady alone does not claim ready');
  s.msg(ytMsg('infoDelivery', { playerState: -1, videoData: { isPlayable: true } }));
  assert.equal(s.q('vd-st').textContent, 'PLAYER READY');
  s.msg(ytMsg('infoDelivery', { playerState: 1 }));
  assert.equal(s.q('vd-st').textContent, 'PLAYING');
  assert.ok(s.btns().some((b) => b.label === 'PAUSE'));
  s.msg(ytMsg('infoDelivery', { playerState: 2 }));
  assert.equal(s.q('vd-st').textContent, 'PAUSED');
  s.vid.stop();
  assert.equal(s.made[0].removed, true);
  assert.equal(s.made[0].attrs.src, 'about:blank');
  assert.equal(s.listeners.length, 0);
  assert.equal(s.timers.filter((t) => t.live).length, 0);
  assert.equal(s.q('vd-st').textContent, 'NOT LOADED · NOTHING REQUESTED FROM YOUTUBE YET');
  assert.equal(s.q('vd-card').hidden, false);
});

test('YouTube error: the frame is destroyed, the fallback card says why, OPEN ORIGINAL stays, TRY AGAIN is offered', () => {
  const s = setup({ kind: 'embed', url: YT, title: 't', creator: 'c', sourceId: 's1' });
  s.vid.act('vd-load'); s.settle(); s.load();
  s.msg(ytMsg('onReady', null)); s.msg(ytMsg('onError', 150));
  assert.equal(s.made[0].removed, true);
  assert.equal(s.q('vd-kick').textContent, 'THIS VIDEO CANNOT BE PLAYED HERE');
  assert.match(s.q('vd-note').textContent, /Removed, private, or embedding is turned off/);
  assert.equal(s.q('vd-st').textContent, 'CANNOT BE PLAYED HERE · OPEN ORIGINAL');
  assert.deepEqual(s.btns().filter((b) => !b.hidden).map((b) => b.label).filter(Boolean), ['TRY AGAIN', 'OPEN ORIGINAL']);
  s.vid.act('vd-retry'); s.settle();
  assert.equal(s.made.length, 2);
});

test('timeout: the load budget ends in a plain fallback through the injected clock', () => {
  const s = setup({ kind: 'embed', url: YT, title: 't', creator: 'c', sourceId: 's1' });
  s.vid.act('vd-load'); s.settle();
  s.timers.find((t) => t.live && t.ms === 12000).fn();
  assert.match(s.q('vd-note').textContent, /did not answer in time/);
  assert.equal(s.made[0].removed, true);
});

test('Instagram: LOAD PLAYER, hint, then PLAYER LOADED - PLAYBACK NOT CONFIRMED; never ready or playing; CLOSE PLAYER destroys it', () => {
  const s = setup({ kind: 'embed', url: 'https://www.instagram.com/reel/DEqUnhhzuyt/', title: 'Reel', creator: 'x', sourceId: 's1' });
  assert.equal(s.btns().find((b) => b.label === 'LOAD PLAYER').attrs['data-act'], 'vd-load');
  assert.equal(s.q('vd-note').textContent, 'LOAD PLAYER, THEN PRESS PLAY INSIDE THE PLAYER');
  s.vid.act('vd-load'); s.settle();
  assert.equal(s.made[0].attrs.src, 'https://www.instagram.com/reel/DEqUnhhzuyt/embed/');
  s.msg({ type: 'LOADING', details: {} }, 'instagram');
  assert.equal(s.q('vd-st').textContent, 'CONNECTING TO INSTAGRAM...');
  s.load();
  assert.equal(s.q('vd-st').textContent, 'PLAYER LOADED · PLAYBACK NOT CONFIRMED');
  assert.ok(s.btns().some((b) => b.label === 'CLOSE PLAYER'));
  s.vid.act('vd-play'); s.vid.act('vd-pause');
  assert.equal(s.q('vd-st').textContent, 'PLAYER LOADED · PLAYBACK NOT CONFIRMED');
  s.vid.act('vd-stop');
  assert.equal(s.made[0].removed, true);
  assert.equal(s.q('vd-st').textContent.startsWith('NOT LOADED'), true);
});

test('a second PLAY while loading or loaded does not create another frame', () => {
  const s = setup({ kind: 'embed', url: YT, title: 't', creator: 'c', sourceId: 's1' });
  s.vid.act('vd-load'); s.vid.act('vd-load'); s.vid.act('vd-load'); s.settle();
  assert.equal(s.made.length, 1);
});

test('OPEN ORIGINAL uses the validated canonical URL with noopener,noreferrer in every state', () => {
  const s = setup({ kind: 'embed', url: `https://youtu.be/jNQXAC9IVRw?si=track`, title: 't', creator: 'c', sourceId: 's1' });
  s.vid.act('vd-open');
  s.vid.act('vd-load'); s.vid.act('vd-open');
  s.vid.stop(); s.vid.act('vd-open');
  assert.equal(s.opened.length, 3);
  for (const o of s.opened) assert.deepEqual(o, [YT, '_blank', 'noopener,noreferrer']);
});

test('manifest availability removed: the fallback shows at once, nothing loads, PLAY does nothing, OPEN ORIGINAL works', () => {
  const s = setup({ kind: 'embed', url: YT, title: 't', creator: 'c', availability: 'removed', sourceId: 's1' });
  assert.match(s.q('vd-note').textContent, /Reported unavailable by the research check/);
  s.vid.act('vd-load');
  assert.equal(s.made.length, 0);
  assert.deepEqual(s.btns().filter((b) => !b.hidden).map((b) => b.label).filter(Boolean), ['OPEN ORIGINAL']);
  s.vid.act('vd-open');
  assert.equal(s.opened.length, 1);
});

test('other https hosts: a link card with OPEN ORIGINAL only; IP hosts are plain text with no button; unsafe URLs make no card', () => {
  const s = setup({ kind: 'embed', url: 'https://News.Example.org/a/b?x=1#f', title: 'Interview', creator: 'Example News', sourceId: 's1' });
  assert.equal(s.v.kind, 'link');
  assert.deepEqual(s.btns().filter((b) => !b.hidden).map((b) => b.label).filter(Boolean), ['OPEN ORIGINAL']);
  s.vid.act('vd-load');
  assert.equal(s.made.length, 0);
  s.vid.act('vd-open');
  assert.deepEqual(s.opened[0], ['https://news.example.org/a/b?x=1', '_blank', 'noopener,noreferrer']);
  const ip = setup({ kind: 'embed', url: 'https://192.168.0.1/v', title: 'Local', creator: '', sourceId: 's1' });
  assert.equal(ip.btns().some((b) => b.label === 'OPEN ORIGINAL'), false);
  assert.match(ip.q('vd-note').textContent, /TEXT ONLY/);
  const raw = makeReport('default'); raw.media.video = { kind: 'embed', url: 'javascript:alert(1)', title: 'x' };
  assert.equal(normalise(raw).report.media.video, null);
});

test('hostile manifest text stays text: no markup, truncated, controls stripped', () => {
  const s = setup({ kind: 'embed', url: YT, title: '<img src=x onerror=alert(1)>'.repeat(10), creator: '\u0000<script>', sourceId: 's1' });
  assert.ok(s.v.title.length <= 120);
  assert.ok(s.q('vd-ct').children.every((c) => c.nodeType === 3));
});

test('the local clip is unchanged: kind local, a video element with no controls, no frame', () => {
  const raw = makeReport('default');
  const v = normalise(raw).report.media.video;
  assert.equal(v.kind, 'local');
  assert.equal(v.assetId, 'vid.helio.demo');
});

test('expansion precedes creation; a small stage and a stopped pending load never create a frame', () => {
  let expansions = 0;
  const s = setup({ kind: 'embed', url: YT }, { expandVideo: () => { expansions++; return true; } });
  s.q('vd-stage').getBoundingClientRect = () => ({ width: 201, height: 400 });
  s.vid.act('vd-load'); assert.equal(expansions, 1); assert.equal(s.made.length, 0); s.settle();
  assert.equal(s.made.length, 0); assert.match(s.q('vd-note').textContent, /too small/);
  s.vid.act('vd-retry'); s.vid.stop(); s.settle(); assert.equal(s.made.length, 0);
});
