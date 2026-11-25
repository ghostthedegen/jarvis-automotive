// Pure cue tables and visual progress for every transition. A cue is { id, at (ms from the transition start), patch?, next?, effect? }.
// A scene is plain data; the view renders it and CSS transitions do the easing. The same numbers drive the frozen snapshots (visuals()).
import { initial, reduce as wmReduce } from './wm.js';

export const RESEARCH_DISPLAY_MS = 60000; // the progress card's own clock (what the card shows)
export const RESEARCH_SPEED = 6; // display ms per real ms during a live run
export const WALK_DWELL_MS = 4200;
export const CARD_FADE_MS = 140;
export const SLOTS = 9;
export const ENTRY_START = 260;
export const ENTRY_STAGGER = 130;

// [start, duration] pairs in ms from the start of the transition, per motion mode.
const OPEN = {
  full: { bd: [0, 300], fl: [0, 380], pn: (i) => [ENTRY_START + ENTRY_STAGGER * i, 380], hd: [1500, 200], flurryEnd: 420, end: 1700 },
  reduce: { bd: [0, 120], fl: [0, 0], pn: (i) => [60 + 40 * i, 120], hd: [440, 120], flurryEnd: 0, end: 620 },
};
const CLOSE = {
  full: { hd: [0, 150], pn: (i) => [(SLOTS - 1 - i) * 50, 220], bd: [200, 260], end: 760 },
  reduce: { hd: [0, 100], pn: (i) => [(SLOTS - 1 - i) * 20, 120], bd: [120, 120], end: 300 },
};
export const openTable = (motion) => OPEN[motion === 'reduce' ? 'reduce' : 'full'];
export const closeTable = (motion) => CLOSE[motion === 'reduce' ? 'reduce' : 'full'];

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => 1 - (1 - clamp01(x)) ** 3;
const easeIo = (x) => { const v = clamp01(x); return v < 0.5 ? 4 * v ** 3 : 1 - (-2 * v + 2) ** 3 / 2; };
const at = (t, [start, dur]) => (dur === 0 ? (t >= start ? 1 : 0) : ease((t - start) / dur));
const atIo = (t, [start, dur]) => (dur === 0 ? (t >= start ? 1 : 0) : easeIo((t - start) / dur));
const r3 = (n) => Math.round(n * 1000) / 1000;

/** Visual progress 0..1 of the scrim (bd), the bar (hd), the ghost frames (fl) and each window slot (pn) at time t of a phase. */
export function visuals(phase, t, motion = 'full') {
  const none = { bd: 0, hd: 0, fl: 0, pn: Array(SLOTS).fill(0) };
  if (phase === 'closed') return none;
  if (phase === 'open') return { bd: 1, hd: 1, fl: -1, pn: Array(SLOTS).fill(1) };
  const slots = Array.from({ length: SLOTS }, (_, i) => i);
  if (phase === 'opening') {
    const o = openTable(motion);
    return { bd: r3(at(t, o.bd)), hd: r3(at(t, o.hd)), fl: t < o.flurryEnd ? r3(at(t, o.fl)) : -1, pn: slots.map((i) => r3(at(t, o.pn(i)))) };
  }
  const c = closeTable(motion);
  return { bd: r3(1 - atIo(t, c.bd)), hd: r3(1 - atIo(t, c.hd)), fl: -1, pn: slots.map((i) => r3(1 - atIo(t, c.pn(i)))) };
}

const STAGES = [[0, 'planning'], [12000, 'searching'], [33000, 'reading'], [45000, 'cross-checking'], [54000, 'building']];
export const STAGE_LABELS = ['planning', 'searching', 'reading', 'cross-checking', 'building'];
export const stageAt = (t) => STAGES.filter(([a]) => t >= a).pop()[1];
const FRACTIONS = [[3000, 0, 0, 0], [12000, 0, 0.14, 0], [33000, 0.15, 0.4, 0.2], [45000, 0.46, 0.69, 0.6], [54000, 0.77, 0.9, 0.85], [RESEARCH_DISPLAY_MS, 1, 1, 1]];

/** Deterministic counters for the progress card (found, cited, blocks); null = not known yet (a dash). */
export function researchAt(t, total = { blocks: 13, sources: 42 }) {
  if (t < FRACTIONS[0][0]) return { found: null, cited: null, blocks: null };
  let i = 0;
  while (i < FRACTIONS.length - 2 && t >= FRACTIONS[i + 1][0]) i += 1;
  const [t0, ...a] = FRACTIONS[i];
  const [t1, ...b] = FRACTIONS[i + 1];
  const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const v = (k) => a[k] + (b[k] - a[k]) * f;
  return { found: Math.floor(v(0) * Math.max(total.sources, 0)), cited: Math.floor(v(1) * Math.max(total.sources, 0) * 0.9), blocks: Math.floor(v(2) * total.blocks) };
}

export const freshScene = (ids = []) => ({ cards: 'none', phase: 'closed', cardFading: false, flurry: false, wm: initial(ids), walk: null, video: null });

export function reduce(scene, cue) {
  if (cue.effect === 'dispose') return freshScene(Object.keys(scene.wm.wins));
  return cue.patch ? { ...scene, ...cue.patch } : scene;
}

export function transition(name, { motion = 'full', auto = false } = {}) {
  const o = openTable(motion);
  const c = closeTable(motion);
  const t = {
    progress: () => [{ id: 'card', at: 0, patch: { cards: 'progress' } }, { id: 'done', at: RESEARCH_DISPLAY_MS / RESEARCH_SPEED, next: 'ready' }],
    ready: () => [{ id: 'card', at: 0, patch: { cards: 'ready' } }, ...(auto ? [{ id: 'auto-present', at: 1500, next: 'opening' }] : [])],
    opening: () => [
      { id: 'open', at: 0, patch: { phase: 'opening', cardFading: true, flurry: o.flurryEnd > 0 } },
      { id: 'card-off', at: CARD_FADE_MS, patch: { cards: 'none', cardFading: false } },
      ...(o.flurryEnd > 0 ? [{ id: 'flurry-off', at: o.flurryEnd, patch: { flurry: false } }] : []),
      { id: 'settled', at: o.end, patch: { phase: 'open', flurry: false }, next: 'windows' },
    ],
    windows: () => (auto ? [{ id: 'auto-walk', at: 800, next: 'walk' }] : []),
    closing: () => [{ id: 'close', at: 0, patch: { phase: 'closing', walk: null, flurry: false } }, { id: 'dispose', at: c.end, effect: 'dispose', next: 'after' }],
  }[name];
  return t ? t() : [];
}

const fold = (scene, cues, t) => cues.filter((cue) => cue.at <= t).reduce(reduce, scene);
const wmDo = (scene, action) => ({ ...scene, wm: wmReduce(scene.wm, action) });

/** The scene at time t (ms, or 'end') inside `state`. Frozen snapshots and the live jump both use this. opts: motion, ids, walkIds, step, win, t. */
export function sceneAt(state, t = 'end', opts = {}) {
  const limit = t === 'end' ? Infinity : t;
  const ids = opts.ids || [];
  const base = freshScene(ids);
  const open = { ...base, phase: 'open' };
  switch (state) {
    case 'progress': return fold(base, transition('progress', opts), 0);
    case 'ready': return fold(base, transition('ready', opts), 0);
    case 'opening': return fold({ ...base, cards: 'ready' }, transition('opening', opts), limit);
    case 'windows': return open;
    case 'sources': return wmDo(open, { type: 'maximise', id: 'sources' });
    case 'max': return wmDo(open, { type: 'maximise', id: ids.includes(opts.win) ? opts.win : ids[0] });
    case 'walk': { const w = opts.walkIds || ids; return { ...open, walk: { step: Math.min(Math.max(0, (opts.step || 1) - 1), Math.max(0, w.length - 1)), paused: false, ids: w } }; }
    case 'video': return { ...open, video: { playing: true, t: limit === Infinity ? 0 : limit } };
    case 'closing': return fold(open, transition('closing', opts), limit);
    default: return base;
  }
}

/** Time inside the phase for visuals(): t of the state, or its end. */
export function phaseTime(state, t, motion) {
  if (t !== 'end') return t;
  return state === 'closing' ? closeTable(motion).end : openTable(motion).end;
}
