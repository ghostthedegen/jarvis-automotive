// The ONLY module that creates an iframe. One adapter per platform; each is isolated, built from a validated id and never from raw input.
// No platform script is ever loaded into JARVIS. Messages are accepted only from the exact frame and origin, and parsed defensively.
// Protocol notes (verified in Chrome 158 on 2026-11-25, see tools/embed-spike.html):
//  - YouTube (no DOC for this path; it is what the IFrame API script speaks): after `listening` the player sends onReady; for removed or invalid
//    ids it sends onReady and then onError 150 in the same millisecond, so we claim "ready" only on the first infoDelivery with isPlayable === true.
//    State arrives as infoDelivery.playerState (1 playing, 2 paused, 0 ended) even without subscribing. Commands: playVideo, pauseVideo.
//  - TikTok, developers.tiktok.com/doc/embed-player : {"x-tiktok-player":true,type,value}; onPlayerReady, onStateChange, onPlayerError.
//  - Instagram and Facebook: plain player pages, no readable signal beyond the frame load event.
import { parseVideoUrl } from './parse.js';

export const SANDBOX = 'allow-scripts allow-same-origin allow-presentation';
export const REFERRER = 'strict-origin-when-cross-origin';
const YT_ERRORS = { 2: 'invalid', 5: 'player', 100: 'private-or-removed', 101: 'embed-disabled', 150: 'embed-disabled', 153: 'referrer' };
const TT_ERRORS = { 1001: 'private-or-removed', 2001: 'server', 3001: 'player' };
const STATE = { 0: 'ended', 1: 'playing', 2: 'paused' };

const json = (data) => {
  if (typeof data !== 'string') return data;
  if (data.length > 100000) return null;
  try { return JSON.parse(data); } catch { return null; }
};
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const stateEvent = (st, code) => {
  const value = STATE[code];
  if (!value || st.last === value) return [];
  st.last = value;
  return [{ type: 'player-state', value }];
};

function readYouTube(data, st) {
  const d = json(data);
  if (!isObj(d) || typeof d.event !== 'string') return [];
  switch (d.event) {
    case 'onReady': case 'alreadyInitialized': st.api = true; return [];
    case 'onError': return [{ type: 'error', kind: YT_ERRORS[d.info] || 'unknown' }];
    case 'onAutoplayBlocked': return [{ type: 'autoplay-blocked' }];
    case 'onStateChange': return st.ready ? stateEvent(st, d.info) : [];
    case 'infoDelivery': case 'initialDelivery': return readYouTubeInfo(d.info, st);
    default: return [];
  }
}

function readYouTubeInfo(info, st) {
  if (!isObj(info)) return [];
  const out = [];
  const vd = isObj(info.videoData) ? info.videoData : null;
  if (st.api && !st.ready && vd && vd.isPlayable === true && (vd.errorCode === null || vd.errorCode === undefined)) { st.ready = true; out.push({ type: 'ready' }); }
  if (st.ready && typeof info.playerState === 'number') out.push(...stateEvent(st, info.playerState));
  return out;
}

function readTikTok(data, st) {
  const d = json(data);
  if (!isObj(d) || d['x-tiktok-player'] !== true || typeof d.type !== 'string') return [];
  if (d.type === 'onPlayerReady') { st.ready = true; return [{ type: 'ready' }]; }
  if (d.type === 'onStateChange') return st.ready && typeof d.value === 'number' ? stateEvent(st, d.value) : [];
  if (d.type !== 'onPlayerError') return [];
  const code = isObj(d.value) ? d.value.errorCode : null;
  return code === 3002 ? [{ type: 'autoplay-blocked' }] : [{ type: 'error', kind: TT_ERRORS[code] || 'unknown' }];
}

const none = () => [];
const frameLoaded = ({ emit }) => emit({ type: 'loaded' });

function youtubeLoaded({ post, after, st }) {
  let n = 0;
  const tick = () => { if (st.api || st.stopped || n++ >= 20) return; post({ event: 'listening', id: 'jarvis', channel: 'widget' }); st.cancel = after(tick, 250); };
  tick();
}

export const ADAPTERS = {
  youtube: {
    platform: 'youtube', label: 'YouTube', origin: 'https://www.youtube-nocookie.com', sandbox: SANDBOX, allow: 'autoplay; fullscreen; encrypted-media', referrerpolicy: REFERRER,
    caps: { play: true, pause: true, signal: true }, readyTimeoutMs: 12000,
    src: (p, { origin }) => `https://www.youtube-nocookie.com/embed/${p.id}?enablejsapi=1&origin=${encodeURIComponent(origin)}&playsinline=1&controls=1&rel=0&autoplay=1`,
    encode: (m) => JSON.stringify(m), command: (func) => ({ event: 'command', func, args: [], id: 'jarvis', channel: 'widget' }), commands: { play: 'playVideo', pause: 'pauseVideo' },
    read: readYouTube, onLoad: youtubeLoaded,
  },
  tiktok: {
    platform: 'tiktok', label: 'TikTok', origin: 'https://www.tiktok.com', sandbox: SANDBOX, allow: 'autoplay; fullscreen', referrerpolicy: REFERRER,
    caps: { play: true, pause: true, signal: true }, readyTimeoutMs: 12000,
    src: (p) => `https://www.tiktok.com/player/v1/${p.id}?controls=1&autoplay=1&rel=0&description=0&music_info=0`,
    encode: (m) => m, command: (type) => ({ 'x-tiktok-player': true, type }), commands: { play: 'play', pause: 'pause' },
    read: readTikTok, onLoad: () => {},
  },
  instagram: {
    platform: 'instagram', label: 'Instagram', origin: 'https://www.instagram.com', sandbox: SANDBOX, allow: 'fullscreen', referrerpolicy: REFERRER,
    caps: { play: false, pause: false, signal: false }, readyTimeoutMs: 15000,
    src: (p) => `https://www.instagram.com/${p.variant === 'p' ? 'p' : 'reel'}/${p.id}/embed/`,
    read: none, onLoad: frameLoaded,
  },
  facebook: {
    platform: 'facebook', label: 'Facebook', origin: 'https://www.facebook.com', sandbox: SANDBOX, allow: 'fullscreen; autoplay', referrerpolicy: REFERRER,
    caps: { play: false, pause: false, signal: false }, readyTimeoutMs: 15000,
    src: (p) => `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(p.canonicalUrl)}&show_text=false&width=560`,
    read: none, onLoad: frameLoaded,
  },
};

/** The player frame for a manifest video. Rebuilds everything from the validated id; nothing from `spec.url` reaches the DOM unparsed. */
export function createEmbed({ spec, host, doc, win, origin, register, after, onEvent }) {
  const p = parseVideoUrl(spec && spec.url, { video: true });
  const ad = p && ADAPTERS[p.platform];
  if (!ad) throw new Error('createEmbed: not a platform video');
  let frame = null;
  let offs = [];
  let timeout = null;
  const st = { api: false, ready: false, last: '', stopped: false, cancel: null };
  const emit = (ev) => { if (ev.type === 'ready' || ev.type === 'loaded' || ev.type === 'error') { if (timeout) { timeout(); timeout = null; } } onEvent(ev); };
  const post = (m) => { if (frame && frame.contentWindow) frame.contentWindow.postMessage(ad.encode ? ad.encode(m) : m, ad.origin); };
  const command = (name) => { if (frame && ad.commands && st.ready) post(ad.command(ad.commands[name])); };

  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== ad.origin) return;
    for (const ev of ad.read(e.data, st)) emit(ev);
  }

  function start() {
    if (frame) return;
    Object.assign(st, { api: false, ready: false, last: '', stopped: false, cancel: null });
    frame = doc.createElement('iframe');
    frame.setAttribute('class', 'vd-frame');
    frame.setAttribute('title', `${ad.label} player`);
    frame.setAttribute('sandbox', ad.sandbox);
    frame.setAttribute('allow', ad.allow);
    frame.setAttribute('referrerpolicy', ad.referrerpolicy);
    frame.setAttribute('loading', 'eager');
    frame.setAttribute('src', ad.src(p, { origin }));
    offs = [register(win, 'message', onMessage), register(frame, 'load', () => ad.onLoad({ post, emit, after, st }))];
    timeout = after(() => emit({ type: 'timeout' }), ad.readyTimeoutMs);
    host.appendChild(frame);
  }

  /** Pause through the platform API where there is one, then always destroy the frame. */
  function stop() {
    if (!frame) return;
    command('pause');
    st.stopped = true;
    if (timeout) timeout();
    if (st.cancel) st.cancel();
    timeout = null;
    offs.forEach((off) => off());
    offs = [];
    frame.setAttribute('src', 'about:blank');
    frame.remove();
    frame = null;
  }

  return {
    platform: ad.platform, label: ad.label, caps: ad.caps, start, stop,
    play: () => command('play'), pause: () => command('pause'),
    get frame() { return frame; },
  };
}
