// Video panel body for a platform link: a text card (never a remote poster), JARVIS's own buttons and status line, and - only after the
// owner clicks PLAY or LOAD PLAYER - one isolated player frame (src/embed/adapters.js). Our controls and text sit OUTSIDE the player
// rectangle, never over it (YouTube required minimum functionality). OPEN ORIGINAL is on every card in every state.
import { h } from '../dom.js';
import { clampText, fitClamps } from './kit.js';
import { ADAPTERS, createEmbed } from '../embed/adapters.js';
import { ERROR_TEXT, init, statusText, step } from '../embed/vstate.js';
import { openOriginal } from '../embed/open.js';

const LABELS = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook' };
const glyph = () => h('svg', { viewBox: '0 0 24 24', class: 'vd-i vd-gl', focusable: 'false', 'aria-hidden': 'true' },
  h('rect', { x: 3, y: 5, width: 18, height: 14, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }), h('path', { d: 'M10 9.5l5 2.5-5 2.5z', fill: 'currentColor' }));

const textBtn = (act, label, extra = {}) => h('button', { type: 'button', class: 'vd-t mono', 'data-act': act, ...extra }, label);

export function createEmbedVideo(model, register, deps = {}) {
  const meta = model.windows.video.video;
  const embedKind = meta.kind === 'embed';
  const label = embedKind ? LABELS[meta.platform] : meta.host || 'Link';
  const { after = () => () => {}, expandVideo = () => true, win = globalThis, doc = globalThis.document, open = globalThis.open } = deps;
  let st = init(meta.platform, meta.availability);
  let emb = null;
  let pending = null;

  const src = model.ix.sources.get(meta.sourceId);
  const n = meta.sourceId && model.num.get(meta.sourceId);
  const name = clampText('p', 'copy vd-ct', meta.title || 'Untitled video');
  const by = clampText('p', 'mono dim vd-by', [meta.creator ? `BY ${meta.creator}` : '', src ? `SOURCE ${n ? `[${n}] ` : ''}· ${src.host}` : ''].filter(Boolean).join(' · ') || label.toUpperCase(), 1);
  const head = h('p', { class: 'mono vd-kick' }, embedKind ? `${label.toUpperCase()} VIDEO` : `SOURCE · ${label}`);
  const note = clampText('p', 'mono dim vd-note', '', 1);
  const card = h('div', { class: 'vd-card' }, h('div', { class: 'vd-ch' }, glyph(), head), name, by, note);
  const stage = h('div', { class: 'vd-stage vd-em-stage' }, card);
  const playerMeta = h('p', { class: 'vd-player-meta mono dim' }, [meta.title || 'Untitled video', meta.creator ? `BY ${meta.creator}` : ''].filter(Boolean).join(' · '));
  const primary = textBtn('vd-load', 'PLAY');
  const openBtn = meta.url ? textBtn('vd-open', 'OPEN ORIGINAL', { 'aria-label': `Open the original ${label} page in a new tab` }) : null;
  const max = h('button', { type: 'button', class: 'vd-b', 'data-act': 'p-expand', 'data-id': 'video', 'aria-label': 'Expand or collapse the video panel' }, h('i', { class: 'wg wg-big', 'aria-hidden': 'true' }));
  const status = h('p', { class: 'clamp mono dim vd-st', 'data-lines': 1, role: 'status', 'aria-live': 'polite' });
  const root = h('div', { class: 'vd vd-embed', 'data-platform': meta.platform, 'data-vs': st.status }, playerMeta, stage, h('div', { class: 'vd-bar' }, primary, openBtn, max), status);

  function primaryFor() {
    const signal = embedKind && ADAPTERS[meta.platform].caps.signal;
    if (!embedKind || (st.status === 'error' && st.kind === 'reported')) return null;
    return { idle: [signal ? 'PLAY' : 'LOAD PLAYER', 'vd-load'], loading: ['LOADING', 'vd-load', true], ready: ['PLAY', 'vd-play'], paused: ['PLAY', 'vd-play'], ended: ['REPLAY', 'vd-play'],
      playing: ['PAUSE', 'vd-pause'], loaded: ['CLOSE PLAYER', 'vd-stop'], error: ['TRY AGAIN', 'vd-retry'] }[st.status];
  }

  function cardText() {
    if (!embedKind) return meta.plain ? 'TEXT ONLY · NO LINK FOR THIS HOST' : 'OPENS THE ORIGINAL PAGE IN A NEW TAB';
    if (st.status === 'error') return ERROR_TEXT[st.kind] || ERROR_TEXT.unknown;
    return ADAPTERS[meta.platform].caps.signal ? `PLAY LOADS THE PLAYER FROM ${label.toUpperCase()}` : 'LOAD PLAYER, THEN PRESS PLAY INSIDE THE PLAYER';
  }

  /** Whole lines only: re-fit the card text once it is in the page (a detached node has no size). */
  const fit = () => {
    if (root.isConnected) {
      fitClamps(root);
      if (emb && emb.frame) { const r = emb.frame.getBoundingClientRect(); if (r.width < 200 || r.height < 200) dispatch({ type: 'stop' }); }
    }
  };

  function paint() {
    root.dataset.vs = st.status;
    const showCard = !embedKind || st.status === 'idle' || st.status === 'error';
    card.hidden = !showCard;
    playerMeta.hidden = showCard;
    head.textContent = st.status === 'error' ? 'THIS VIDEO CANNOT BE PLAYED HERE' : embedKind ? `${label.toUpperCase()} VIDEO` : `SOURCE · ${label}`;
    note.textContent = cardText();
    status.textContent = embedKind ? statusText(st, label) : `${label.toUpperCase()} · ORIGINAL PAGE ONLY`;
    const p = primaryFor();
    primary.hidden = !p;
    if (p) { primary.textContent = p[0]; primary.setAttribute('data-act', p[1]); primary.disabled = !!p[2]; primary.setAttribute('aria-label', p[0] === 'LOAD PLAYER' ? 'Load the player, then press play inside it' : p[0]); }
    fit();
  }

  function destroy() { if (pending) { pending(); pending = null; } if (emb) { emb.stop(); emb = null; } }
  function dispatch(ev) {
    st = step(st, ev);
    if (st.status === 'error' || st.status === 'idle') destroy();
    paint();
  }

  function load() {
    if (!embedKind || st.status !== 'idle') return;
    if (!expandVideo()) return;
    dispatch({ type: 'load' });
    pending = after(() => {
      pending = null;
      const r = stage.getBoundingClientRect();
      if (r.width < 202 || r.height < 202) { dispatch({ type: 'too-small' }); return; }
      emb = createEmbed({ spec: meta, host: stage, doc, win, origin: win.location ? win.location.origin : '', register, after, onEvent: dispatch });
      emb.start();
    }, 300);
  }
  const acts = {
    'vd-load': load,
    'vd-play': () => { if (emb) { dispatch({ type: 'play-request' }); emb.play(); } },
    'vd-pause': () => { if (emb) emb.pause(); },
    'vd-stop': () => dispatch({ type: 'stop' }),
    'vd-retry': () => { dispatch({ type: 'stop' }); load(); },
    'vd-open': () => { openOriginal(meta.url, { open }); },
  };
  paint();
  const none = () => {};
  return {
    el: root, video: null, scrub: null, fit, embedded: embedKind, metaText: embedKind ? label.toUpperCase() : 'LINK',
    act: (name) => { if (acts[name]) acts[name](); },
    step: none, freeze: none,
    /** Close, minimise, hide, close-all: ask the player to pause where it can, then always destroy the frame. */
    stop: () => { if (st.status !== 'idle' || emb) dispatch({ type: 'stop' }); },
    pause: () => { if (st.status !== 'idle' || emb) dispatch({ type: 'stop' }); },
    stats: () => ({ controls: false, autoplay: false, muted: true, preload: null, embed: { platform: meta.platform, status: st.status, frame: !!(emb && emb.frame) } }),
    dispose() { destroy(); },
  };
}
