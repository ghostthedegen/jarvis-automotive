// Cue tables and visual progress for the floating panels. A cue is { id, at (ms from the start of the transition), patch?, action?, next?, effect? }.
// `action` is a panel-state action (src/pm.js). The research card cues (progress, ready) are the unchanged ones of timeline.js.
import { initial, reduce as pmReduce } from './pm.js';
import { slotsFor } from './panels.js';
import { CARD_FADE_MS, RESEARCH_DISPLAY_MS, RESEARCH_SPEED } from './timeline.js';

export const PANEL_DUR = 250; // each panel: fade, 8px rise, 0.96 -> 1 scale, cubic-bezier(.2,.7,.2,1), no overshoot
export const RISE_PX = 8;
export const SCALE_FROM = 0.96;
export const EASE_OUT = [0.2, 0.7, 0.2, 1]; // the same curve as --e-out in tokens.css
// Panel n starts n * stagger ms after the presentation begins. Closing and minimising are an opacity-only fade (CLOSE_FADE_MS in float.css).
const OPEN = { full: { start: 0, stagger: 120, dur: PANEL_DUR, strip: 200, hold: 120 }, reduce: { start: 0, stagger: 120, dur: 120, strip: 120, hold: 60 } };
const CLOSE = { full: { stagger: 0, dur: 140, strip: 140, tail: 40 }, reduce: { stagger: 0, dur: 90, strip: 90, tail: 20 } };
export const openTable = (motion) => OPEN[motion === 'reduce' ? 'reduce' : 'full'];
export const closeTable = (motion) => CLOSE[motion === 'reduce' ? 'reduce' : 'full'];

const clamp01 = (x) => Math.min(1, Math.max(0, x));
/** The CSS cubic-bezier(x1, y1, x2, y2) timing function, solved by bisection (monotone for these control points). */
export function bezier(x, [x1, y1, x2, y2] = EASE_OUT) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const at = (u, a, b) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  const x0 = clamp01(x);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (at(mid, x1, x2) < x0) lo = mid; else hi = mid; }
  return at((lo + hi) / 2, y1, y2);
}
const ease = (x) => bezier(x);
const r3 = (n) => Math.round(n * 1000) / 1000;

/** When panel i (0-based) starts to appear, and when the strip does. */
export const panelStart = (motion, i) => { const o = openTable(motion); return o.start + o.stagger * i; };
export const openEnd = (motion, n) => { const o = openTable(motion); return panelStart(motion, Math.max(0, n - 1)) + o.dur + o.strip + o.hold; };
export const closeEnd = (motion, n) => { const c = closeTable(motion); return c.stagger * Math.max(0, n - 1) + c.dur + c.tail; };

/** Visual progress 0..1 of the first n panels and the strip at time t of a phase. Frozen snapshots use it; live runs use CSS transitions. */
export function visuals(phase, t, motion, n) {
  const none = { pn: Array(n).fill(0), strip: 0 };
  if (phase === 'closed') return none;
  if (phase === 'open') return { pn: Array(n).fill(1), strip: 1 };
  const idx = Array.from({ length: n }, (_, i) => i);
  if (phase === 'opening') {
    const o = openTable(motion);
    const progress = motion === 'reduce' ? clamp01 : ease;
    return { pn: idx.map((i) => r3(progress((t - panelStart(motion, i)) / o.dur))), strip: r3(progress((t - panelStart(motion, Math.max(0, n - 1)) - o.dur) / o.strip)) };
  }
  const c = closeTable(motion);
  const progress = motion === 'reduce' ? clamp01 : ease;
  return { pn: idx.map((i) => r3(1 - progress((t - c.stagger * i) / c.dur))), strip: r3(1 - progress(t / c.strip)) };
}

export const freshScene = (ids = []) => ({ cards: 'none', phase: 'closed', cardFading: false, pm: initial(ids), video: null });

export function reduce(scene, cue) {
  if (cue.effect === 'dispose') return freshScene(Object.keys(scene.pm.panels));
  let next = cue.patch ? { ...scene, ...cue.patch } : scene;
  if (cue.action) next = { ...next, pm: pmReduce(next.pm, cue.action) };
  return next;
}

export function transition(name, { motion = 'full', first = [], ids = first, auto = false } = {}) {
  const o = openTable(motion);
  const slots = slotsFor(first.length);
  const t = {
    progress: () => [{ id: 'card', at: 0, patch: { cards: 'progress' } }, { id: 'done', at: RESEARCH_DISPLAY_MS / RESEARCH_SPEED, next: 'ready' }],
    ready: () => [{ id: 'card', at: 0, patch: { cards: 'ready' } }, ...(auto ? [{ id: 'auto-present', at: 1500, next: 'opening' }] : [])],
    opening: () => [
      { id: 'open', at: 0, patch: { phase: 'opening', cardFading: true } },
      { id: 'card-off', at: CARD_FADE_MS, patch: { cards: 'none', cardFading: false } },
      ...first.flatMap((id, i) => [{ id: `show-${id}`, at: panelStart(motion, i), action: { type: 'show', id, slot: slots[i] } }, { id: `settle-${id}`, at: panelStart(motion, i) + o.dur, action: { type: 'settle', id } }]),
      { id: 'settled', at: openEnd(motion, first.length), patch: { phase: 'open' }, next: 'panels' },
    ],
    closing: () => [{ id: 'close', at: 0, patch: { phase: 'closing' } }, { id: 'dispose', at: closeEnd(motion, ids.length), effect: 'dispose', next: 'after' }],
  }[name];
  return t ? t().sort((a, b) => a.at - b.at) : []; // overlapping panels interleave show and settle cues; Array sort is stable
}

const fold = (scene, cues, t) => cues.filter((cue) => cue.at <= t).reduce(reduce, scene);
const run = (scene, ...actions) => actions.reduce((s, a) => ({ ...s, pm: pmReduce(s.pm, a) }), scene);
export const MOVED_OFFSET = { dx: 0, dy: 24 };

/** Open one extra panel instantly: show, settle. `pick` chooses its slot from the panel state. */
function withPanel(scene, id, pick) {
  const p = scene.pm.panels[id];
  if (!p || p.s === 'open' || p.s === 'expanded') return scene;
  return run(scene, { type: 'show', id, slot: pick ? pick(scene.pm, id) : 'ml' }, { type: 'settle', id });
}

/**
 * The scene at time t (ms, or 'end') inside `state`. Frozen snapshots and live jumps both use it.
 * opts: motion, first (ids that open first), ids (all panels), win (panel id for expanded / moved / minimised / strip-extras), pick(pm, id) -> slot.
 */
export function sceneAt(state, t = 'end', opts = {}) {
  const limit = t === 'end' ? Infinity : t;
  const first = opts.first || [];
  const ids = opts.ids || first;
  const base = freshScene(ids);
  const settled = () => {
    const s = fold({ ...base, cards: 'ready' }, transition('opening', opts), Infinity);
    return { ...s, phase: 'open' };
  };
  const win = (def) => (opts.win && ids.includes(opts.win) ? opts.win : first.includes(def) ? def : first[0]);
  switch (state) {
    case 'progress': return fold(base, transition('progress', opts), 0);
    case 'ready': return fold(base, transition('ready', opts), 0);
    case 'opening': return fold({ ...base, cards: 'ready' }, transition('opening', opts), limit);
    case 'panels': return settled();
    case 'expanded': { const w = win('summary'); return run(withPanel(settled(), w, opts.pick), { type: 'expand', id: w }); }
    case 'moved': { const w = win('summary'); return run(settled(), { type: 'move', id: w, off: MOVED_OFFSET }); }
    case 'minimised': { const w = win('video'); return run(settled(), { type: 'minimise', id: w }); }
    case 'strip-extras': { const w = opts.win && ids.includes(opts.win) && !first.includes(opts.win) ? opts.win : ids.find((id) => !first.includes(id)); return w ? withPanel(settled(), w, opts.pick) : settled(); }
    case 'video': return { ...settled(), video: { playing: true, t: limit === Infinity ? 0 : limit } };
    case 'closing': return fold(settled(), transition('closing', opts), limit);
    default: return base;
  }
}

/** Time inside the phase for visuals(): t of the state, or its end. */
export function phaseTime(state, t, motion, n) {
  if (t !== 'end') return t;
  return state === 'closing' ? closeEnd(motion, n) : openEnd(motion, n);
}
