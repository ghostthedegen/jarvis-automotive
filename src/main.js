// Bootstrap: params -> dataset -> model -> controller -> views. Key handling, the one delegated click handler and panel dragging.
import { LIVE_DATA as LIVE_NAMES, parseParams } from './params.js';
import { normalise } from './normalise.js';
import { makeReport } from './fixtures.js';
import { deriveCounts, tierFor, windowSet } from './model.js';
import { panelSet } from './pm.js';
import { avoidCore, clampRect, nudge, offsetOf } from './panels.js';
import { createController } from './fcontroller.js';
import { createStage } from './float-stage.js';
import { createCards } from './mock-cards.js';
import { renderMock } from './mock.js';
import { createDock } from './dock.js';
import { trapTab } from './focus.js';
import { runCheck } from './check.js';

const doc = document;
const root = doc.documentElement;
const $ = (id) => doc.getElementById(id);
const params = parseParams(location.search);
const motion = params.motion || (globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'full');
root.dataset.motion = motion;
if (params.freeze) root.classList.add('no-anim');
let tier = tierFor(innerWidth);
root.dataset.tier = tier;

const raw = makeReport(LIVE_NAMES.includes(params.data) ? 'default' : params.data, params.sources === null ? {} : { sources: params.sources });
if (params.live && LIVE_NAMES.includes(params.data)) raw.media.video = (await import('./embed/live-fixtures.js')).LIVE_VIDEOS[params.data]; // the live links load only with ?live=1
const { report, issues } = normalise(raw);
const set = windowSet(report);
const model = { report, ix: set.ix, plan: set.plan, windows: set.windows, counts: deriveCounts(report), num: new Map(report.sources.map((s, i) => [s.id, i + 1])) };
const ps = panelSet(set.windows, set.plan);
renderMock($('mock-base'), { dock: params.dock });
const cards = createCards($('mock-cards'), report);
const clock = { now: () => performance.now(), setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: (id) => globalThis.clearTimeout(id) };
let c = null;
const register = (target, type, fn, o) => c.register(target, type, fn, o);
const stage = createStage({ root: $('ro-root'), mock: $('mock'), model, motion, register, order: ps.all, first: ps.first, after: (fn, ms) => c.after(fn, ms), expandVideo: () => c.scene.pm.expanded === 'video' || c.expand('video') });
const view = {
  render(scene, extra) { cards.render(scene.cards, { fading: !!scene.cardFading, t: extra.researchT }); stage.render(scene, extra); },
  tick: ({ t }) => cards.render('progress', { t }),
  dispose: () => stage.dispose(),
};
c = createController({ view, clock, motion, first: ps.first, ids: ps.all, auto: params.auto, pick: stage.pick });
const dock = params.dock === 'edge' ? createDock({ el: $('mock-base').querySelector('.m-dock'), clock, register, isTrapped: () => stage.mounted }) : null;

const focusChip = (id) => { const el = $('fp-strip') && $('fp-strip').querySelector(`[data-id="${id}"]`); if (el) el.focus({ preventScroll: true }); };
function act(el, e) {
  const d = el.dataset;
  const table = {
    present: () => c.present(), 'not-now': () => c.dismissCard(), 'dismiss-card': () => c.dismissCard(), cancel: () => c.cancelResearch(),
    'close-all': () => c.closeAll(),
    chip: () => { if (c.openPanel(d.id)) stage.focusPanel(d.id); },
    'p-min': () => { if (c.minimise(d.id)) focusChip(d.id); },
    'p-close': () => { if (c.closePanel(d.id)) focusChip(d.id); },
    'p-expand': () => { if (c.toggleExpand(d.id)) stage.focusPanel(d.id); },
    'win-page': () => stage.setPage(d.id, Number(d.dir)),
  };
  if (table[d.act]) table[d.act]();
  else if (d.act && d.act.startsWith('vd-') && stage.video) stage.video.act(d.act, e);
}

/** A click: a button does its act; the body of a panel expands it; a click outside the panels collapses the expanded one. */
function onClick(e) {
  const t = e.target;
  const el = t.closest && t.closest('[data-act]');
  if (el && !el.disabled) { act(el, e); return; }
  if (c.state !== 'panels') return;
  const panel = t.closest && t.closest('.fp');
  if (panel && t.closest('.fp-body')) { if (c.expand(panel.dataset.panel)) stage.focusPanel(panel.dataset.panel); return; }
  if (!panel && !(t.closest && t.closest('#fp-strip')) && c.scene.pm.expanded) c.collapse();
}
c.register(doc, 'click', onClick);

const STEP = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** Alt+Arrow moves the focused panel by 24px (Shift: 96px). */
function keyMove(e) {
  const panel = e.target.closest && e.target.closest('.fp');
  if (!panel || c.state !== 'panels' || !STEP[e.key]) return false;
  const id = panel.dataset.panel;
  const p = c.scene.pm.panels[id];
  if (p.s !== 'open') return false;
  const n = e.shiftKey ? 96 : 24;
  c.move(id, nudge(stage.baseRect(c.scene.pm, id), p.off, STEP[e.key][0] * n, STEP[e.key][1] * n, innerWidth, innerHeight));
  stage.focusPanel(id);
  return true;
}

function onKey(e) {
  if (e.ctrlKey || e.metaKey) return;
  if (e.altKey) { if (keyMove(e)) e.preventDefault(); return; }
  const k = e.key;
  const onBtn = e.target.closest && e.target.closest('button');
  if (k === 'Tab' && stage.mounted) { trapTab(e, $('ro-root')); return; }
  if (k === 'Escape') { if (c.escape()) e.preventDefault(); return; }
  if (c.state === 'before' && k === 'Enter') { c.start(); return; }
  if (c.state === 'ready' && !onBtn && (k === 'Enter' || k === 'y' || k === 'Y')) { c.present(); return; }
  if (c.state !== 'panels') return;
  const onScrub = e.target.classList && e.target.classList.contains('vd-scrub');
  if (onScrub && (k === 'ArrowLeft' || k === 'ArrowRight') && stage.video) { e.preventDefault(); stage.video.step(k === 'ArrowRight' ? 500 : -500); return; }
  const own = e.target.classList && e.target.classList.contains('fp') ? e.target : null;
  if (own && k === 'Enter') { e.preventDefault(); c.toggleExpand(own.dataset.panel); stage.focusPanel(own.dataset.panel); return; }
  const win = e.target.closest && e.target.closest('.fp');
  if (win && (k === 'PageDown' || k === 'PageUp')) { e.preventDefault(); stage.setPage(win.dataset.panel, k === 'PageDown' ? 1 : -1); }
}
c.register(doc, 'keydown', onKey);

// Dragging: the header is the handle (pointer capture); the panel follows the pointer inside the clamp and the state changes once, on release.
let drag = null;
function dragStart(e) {
  const head = e.target.closest && e.target.closest('.fp-head');
  if (!head || e.button !== 0 || e.target.closest('button') || c.state !== 'panels') return;
  const id = head.dataset.drag;
  const p = c.scene.pm.panels[id];
  if (!p || p.s !== 'open') return;
  const pm = c.scene.pm;
  drag = { id, head, x: e.clientX, y: e.clientY, rect: stage.rectOf(pm, id), base: stage.baseRect(pm, id), last: null };
  drag.last = drag.rect;
  try { head.setPointerCapture(e.pointerId); } catch { /* capture is a convenience */ }
  const el = stage.panelEl(id);
  if (el) el.dataset.dragging = '1';
  c.front(id);
}
function dragMove(e) {
  if (!drag) return;
  drag.last = clampRect({ ...drag.rect, x: drag.rect.x + e.clientX - drag.x, y: drag.rect.y + e.clientY - drag.y }, innerWidth, innerHeight);
  stage.previewRect(drag.id, drag.last);
}
function dragEnd() {
  if (!drag) return;
  const d = drag;
  drag = null;
  const el = stage.panelEl(d.id);
  if (el) delete el.dataset.dragging;
  c.move(d.id, offsetOf(d.base, avoidCore(d.last, innerWidth, innerHeight)));
}
c.register(doc, 'pointerdown', dragStart);
c.register(doc, 'pointermove', dragMove);
c.register(doc, 'pointerup', dragEnd);
c.register(doc, 'pointercancel', dragEnd);

let lastKey = null;
let settle = null;
let flowRan = false;
// ?check=flow runs the whole flow once, after the viewport has stopped changing (a headless first layout can differ).
function scheduleFlow() {
  if (flowRan) return;
  if (settle !== null) globalThis.clearTimeout(settle);
  settle = globalThis.setTimeout(() => { flowRan = true; settle = null; runChecks(); }, 500);
}
const wait = (ms) => new Promise((r) => { globalThis.setTimeout(r, ms); });
const runChecks = () => runCheck({ wait, params, controller: c, stage, model, issues, ps, tier: () => tier, dock });
function onSize() {
  tier = tierFor(innerWidth);
  root.dataset.tier = tier;
  stage.relayout();
  const key = `${innerWidth}x${innerHeight}`;
  if (params.check === 'flow' && lastKey) scheduleFlow();
  if (params.check === '1' && lastKey && lastKey !== key) { lastKey = key; runChecks(); }
}
const ro = new ResizeObserver(onSize);
c.register({ addEventListener: () => ro.observe($('mock')), removeEventListener: () => ro.disconnect() }, 'resize', onSize);

const winId = params.win === 'article' ? 'preview' : params.win === 'chart' ? ps.chart : params.win;
c.go(params.state, { freeze: params.freeze, t: params.t, page: params.page, win: winId });
if (params.auto && params.state === 'before' && !params.freeze) c.start();
if (params.debug) { const d = $('debug'); d.hidden = false; c.watch((s) => { d.textContent = `state ${s} timers ${c.stats().activeTimers}`; }); }

globalThis.__ro = { controller: c, stage, report, model, ps, issues, params, motion, dock };
if (params.check) {
  doc.fonts.ready.then(() => {
    stage.relayout();
    lastKey = `${innerWidth}x${innerHeight}`;
    if (params.check === 'flow') scheduleFlow(); else runChecks();
  });
}
