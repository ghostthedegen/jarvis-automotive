// Video window: a native <video> with NO controls attribute, a local poster/src only, and JARVIS's own control bar.
// State comes from the element's events; the displayed duration is the manifest's, not video.duration.
import { h } from '../dom.js';
import { localSrc } from '../assets.js';
import { createEmbedVideo } from './win-embed.js';

const SPEEDS = [0.5, 1, 1.5, 2];
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const icon = (d, cls = '') => h('svg', { viewBox: '0 0 24 24', class: `vd-i ${cls}`, focusable: 'false', 'aria-hidden': 'true' }, d.map((p) => h('path', { d: p, fill: p.startsWith('F') ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })));
const PLAY = ['M7 5l12 7-12 7z'];
const PAUSE = ['M8 5v14', 'M16 5v14'];
const VOL = ['M4 9v6h4l5 4V5L8 9z', 'M16.5 9a4 4 0 0 1 0 6'];
const MUTE = ['M4 9v6h4l5 4V5L8 9z', 'M17 9l5 6M22 9l-5 6'];


/** No playable local source: a text-only state with the title and the source name. No control bar, no play button, no link. */
function unavailableVideo(model, meta, v) {
  const src = model.ix.sources.get(meta.sourceId);
  const name = src ? src.host : 'Local demonstration clip';
  const el = h('div', { class: 'vd vd-off' }, h('div', { class: 'unavail', role: 'status' },
    h('span', { class: 'disp big' }, 'VIDEO UNAVAILABLE'), h('span', { class: 'copy vd-off-t' }, meta.title), h('span', { class: 'mono dim' }, `SOURCE · ${name}`)));
  const none = () => {};
  return { el, video: v, scrub: null, unavailable: true, act: none, step: none, freeze: none, pause: none, stop: none, stats: () => ({ controls: v.controls, autoplay: v.autoplay, muted: v.muted, preload: v.getAttribute('preload') }), dispose: none };
}

/** deps: { after, win, doc, open } for platform links (the controller clock, the window, the document, window.open). */
export function createVideo(model, register, deps) {
  const meta = model.windows.video.video;
  if (meta.kind === 'embed' || meta.kind === 'link') return createEmbedVideo(model, register, deps);
  const dur = meta.durationMs;
  const st = { cc: false, speed: 1, forced: null, t: 0 };
  const v = h('video', { class: 'vd-v', preload: 'metadata', playsinline: true });
  v.muted = true; v.controls = false; v.autoplay = false;
  const hasSrc = localSrc(v, meta.assetId);
  if (hasSrc) localSrc(v, meta.posterId, 'poster');
  if (!hasSrc) return unavailableVideo(model, meta, v);
  const big = h('button', { type: 'button', class: 'vd-big', 'data-act': 'vd-play', 'aria-label': 'Play video', disabled: false }, icon(PLAY, 'big-i'));
  const pp = h('button', { type: 'button', class: 'vd-b', 'data-act': 'vd-play', 'aria-label': 'Play' }, icon(PLAY));
  const time = h('span', { class: 'vd-time mono' }, `0:00 / ${clock(dur)}`);
  const fill = h('i', { class: 'vd-fill' });
  const scrub = h('div', { class: 'vd-scrub', 'data-act': 'vd-seek', role: 'slider', tabindex: 0, 'aria-label': 'Seek', 'aria-valuemin': 0, 'aria-valuemax': Math.round(dur / 1000), 'aria-valuenow': 0 }, h('i', { class: 'vd-track' }), fill);
  const mute = h('button', { type: 'button', class: 'vd-b', 'data-act': 'vd-mute', 'aria-label': 'Unmute', 'aria-pressed': 'true' }, icon(MUTE));
  const cc = h('button', { type: 'button', class: 'vd-b vd-cc', 'data-act': 'vd-cc', 'aria-label': 'Captions', 'aria-pressed': 'false' }, 'CC');
  const speed = h('button', { type: 'button', class: 'vd-b vd-sp mono', 'data-act': 'vd-speed', 'aria-label': 'Playback speed' }, '1x');
  const max = h('button', { type: 'button', class: 'vd-b', 'data-act': 'p-expand', 'data-id': 'video', 'aria-label': 'Expand or collapse the video panel' }, h('i', { class: 'wg wg-big', 'aria-hidden': 'true' }));
  const cap = h('div', { class: 'vd-cap', 'aria-live': 'off' });
  const stage = h('div', { class: 'vd-stage' }, v, cap, big);
  const bar = h('div', { class: 'vd-bar' }, pp, time, scrub, mute, cc, speed, max);
  const n = meta.sourceId && model.num.get(meta.sourceId);
  const src = model.ix.sources.get(meta.sourceId);
  const foot = h('p', { class: 'mono dim vd-src' }, src ? `SOURCE ${n ? `[${n}] ` : ''}· ${src.host}` : 'LOCAL DEMONSTRATION CLIP');
  const root = h('div', { class: 'vd' }, stage, bar, foot);

  const playing = () => (st.forced !== null ? st.forced : !v.paused && !v.ended);
  const now = () => Math.min(dur, Math.round((st.forced !== null ? st.t : v.currentTime * 1000)));
  function paint() {
    const p = playing();
    const t = now();
    pp.replaceChildren(icon(p ? PAUSE : PLAY));
    pp.setAttribute('aria-label', p ? 'Pause' : 'Play');
    big.hidden = !hasSrc || p || t > 0;
    time.textContent = `${clock(t)} / ${clock(dur)}`;
    fill.style.setProperty('--w', `${Math.min(100, (t / dur) * 100)}%`);
    scrub.setAttribute('aria-valuenow', String(Math.round(t / 1000)));
    const c = meta.captions.find((k) => t >= k.fromMs && t < k.toMs);
    cap.textContent = st.cc && c ? c.text : '';
    cap.hidden = !(st.cc && c);
  }
  const unlisten = ['loadedmetadata', 'timeupdate', 'play', 'pause', 'ended', 'seeked'].map((ev) => register(v, ev, () => { st.forced = null; paint(); }));
  paint();

  const seek = (ms) => { if (!hasSrc) return; st.forced = null; v.currentTime = Math.min(dur, Math.max(0, ms)) / 1000; paint(); };
  const acts = {
    'vd-play': () => { if (!hasSrc) return; st.forced = null; if (v.paused || v.ended) { if (v.ended) v.currentTime = 0; const r = v.play(); if (r && r.catch) r.catch(() => paint()); } else v.pause(); paint(); },
    'vd-mute': () => { v.muted = !v.muted; mute.replaceChildren(icon(v.muted ? MUTE : VOL)); mute.setAttribute('aria-pressed', String(v.muted)); mute.setAttribute('aria-label', v.muted ? 'Unmute' : 'Mute'); },
    'vd-cc': () => { st.cc = !st.cc; cc.setAttribute('aria-pressed', String(st.cc)); paint(); },
    'vd-speed': () => { st.speed = SPEEDS[(SPEEDS.indexOf(st.speed) + 1) % SPEEDS.length]; v.playbackRate = st.speed; speed.textContent = `${st.speed}x`; },
    'vd-seek': (e) => { const r = scrub.getBoundingClientRect(); if (e && r.width) seek(((e.clientX - r.left) / r.width) * dur); },
  };
  return {
    el: root, video: v, scrub,
    act: (name, e) => { if (acts[name]) acts[name](e); },
    step: (deltaMs) => seek(now() + deltaMs),
    /** Frozen snapshot: seek to t and show the playing UI without depending on autoplay. */
    freeze: (t, playingNow) => { st.forced = playingNow; st.t = t; if (hasSrc) v.currentTime = t / 1000; paint(); },
    pause: () => { st.forced = null; if (!v.paused) v.pause(); paint(); },
    stop: () => { st.forced = null; if (!v.paused) v.pause(); paint(); },
    stats: () => ({ controls: v.controls, autoplay: v.autoplay, muted: v.muted, preload: v.getAttribute('preload') }),
    dispose() { unlisten.forEach((off) => off()); v.pause(); v.removeAttribute('src'); v.removeAttribute('poster'); v.load(); },
  };
}
