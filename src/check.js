// Self-check (?check=1 on the current state, ?check=flow for the whole flow): measures the settled page and reports to
// #check-result and to /upload (same origin). Panel checks live in check-float.js, shared helpers in check-wall.js, media checks in check-media.js.
import { contrastProblems, mockSignature, mockState, wallForbidden } from './check-wall.js';
import { dockProblems, floatChecks, panelPaintChecks, tabTrapProblems, visiblePanels } from './check-float.js';
import { mediaProblems } from './check-media.js';
import { NAV_LINGER_MS } from './dock.js';

const $ = (id) => document.getElementById(id);

// Range rectangles include font leading and can extend slightly beyond a line box. Ignore that margin,
// but flag a substantially clipped visible fragment. Fragments wholly outside the clip are expected from line clamping.
export function hasPartialLine(lines, clip, tolerance = 1) {
  return lines.some((line) => {
    const height = line.bottom - line.top;
    const top = Math.max(line.top, clip.top);
    const bottom = Math.min(line.bottom, clip.bottom);
    const visible = Math.max(0, bottom - top);
    return height > 0 && visible > tolerance && height - visible > Math.max(tolerance, height * 0.25);
  });
}

// Range rects also include rows that the browser suppresses after line-clamp. Group fragments by row
// before discarding those rows; one row can have several rectangles.
export function paintedClampLines(lines, limit) {
  if (!Number.isInteger(limit) || limit < 1) return lines;
  const rows = [];
  for (const line of [...lines].sort((a, b) => a.top - b.top)) {
    if (!rows.length || Math.abs(line.top - rows[rows.length - 1]) > 1) rows.push(line.top);
  }
  const last = rows[limit - 1];
  return last === undefined ? lines : lines.filter((line) => line.top <= last + 1);
}

export const shouldCheckPanelLines = (panel) => panel.visible && ['live', 'outline'].includes(panel.phase);

function partialLines(root, label) {
  const bad = [];
  for (const el of root.querySelectorAll('.clamp')) {
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    const range = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const lines = [];
    while (walker.nextNode()) { range.selectNodeContents(walker.currentNode); lines.push(...range.getClientRects()); }
    const style = getComputedStyle(el);
    const painted = paintedClampLines(lines, Number.parseInt(style.webkitLineClamp, 10));
    const bounds = { top: -Infinity, bottom: Infinity };
    for (let clip = el; clip && root.contains(clip); clip = clip.parentElement) {
      if (!/(hidden|clip)/.test(getComputedStyle(clip).overflowY)) continue;
      const rect = clip.getBoundingClientRect();
      bounds.top = Math.max(bounds.top, rect.top);
      bounds.bottom = Math.min(bounds.bottom, rect.bottom);
    }
    if (hasPartialLine(painted, bounds)) bad.push(`${label}.${el.className}`);
  }
  return bad;
}

function overflowing(win) {
  const bad = [];
  const box = win.getBoundingClientRect();
  const SKIP = ['fp-title', 'fp-meta', 'pv-meta', 'pv-crumb', 'pv-nav', 'stat', 'pv-mast', 'pv-brand', 'fp-chip'];
  for (const el of [...win.querySelectorAll('*')]) {
    if (el.namespaceURI.endsWith('svg') || (!el.clientHeight && !el.clientWidth) || getComputedStyle(el).visibility === 'hidden') continue;
    if (el.closest('.pv-sb') || el.classList.contains('vd-fill') || el.classList.contains('wg')) continue;
    const over = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    const r = el.getBoundingClientRect();
    const out = r.width > 0 && (r.right > box.right + 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.top < box.top - 1);
    const rtl = SKIP.some((c) => el.classList.contains(c));
    if ((over && !el.dataset.clamped && !rtl) || out) bad.push(`${win.dataset.panel}.${(el.className || el.tagName).toString().split(' ').slice(0, 2).join('.')}`);
  }
  return bad;
}

function pageForbidden() {
  const all = [...document.querySelectorAll('body *')];
  return { anchors: document.querySelectorAll('a').length, iframes: document.querySelectorAll('iframe,embed,object').length, inlineHandlers: document.body.querySelectorAll('[onerror],[onload],[onclick],[href],script:not([src])').length, scrollable: all.filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY)).length };
}

/** The checks that apply to any state of any page. */
async function evaluate({ params, controller, stage, tier, issues }) {
  const doc = document.documentElement;
  const state = controller.state;
  const scene = controller.scene;
  const settled = stage.mounted && scene.phase === 'open' && state === 'panels';
  const failures = [];
  const detail = {};
  const pageScroll = { scrollW: doc.scrollWidth, scrollH: doc.scrollHeight, scrollX, scrollY, overflow: doc.scrollWidth > innerWidth || doc.scrollHeight > innerHeight || scrollX !== 0 || scrollY !== 0 };
  if (pageScroll.overflow) failures.push('page overflows the viewport');
  const mock = mockState();
  detail.mock = { ...mock, signature: await mockSignature() };
  if (mock.inert || mock.ariaHidden !== null || mock.styleAttr) failures.push('the mock carries attributes it must not have (the panels never touch it)');
  if (!['progress', 'ready', 'opening'].includes(state) && mock.cards) failures.push('mock cards are present');
  const f = pageForbidden();
  for (const [k, v] of Object.entries(f)) if ((Array.isArray(v) ? v.length : v) !== 0) failures.push(`forbidden: ${k}`);
  const probe = globalThis.__probe;
  if (probe && probe.intervals) failures.push('an interval timer was started');
  if (probe && probe.frames) failures.push('an animation-frame loop was used');
  if (params.freeze && (controller.stats().activeTimers !== 0 || probe?.live.size)) failures.push('timers running in a frozen snapshot');
  const media = mediaProblems();
  detail.media = { resources: media.resources, remote: media.remote };
  failures.push(...media.problems);
  failures.push(...dockProblems(params.dock));
  if (stage.mounted && scene.phase === 'open') failures.push(...panelPaintChecks(scene));
  if (settled) panelsSettled({ tier, stage, scene, failures, detail });
  return { pageScroll, forbidden: f, detail, failures, timers: { ...controller.stats(), intervals: probe ? probe.intervals : null, live: probe ? probe.live.size : null }, settled };
}

function panelsSettled({ tier, stage, scene, failures, detail }) {
  const w = floatChecks({ tier: tier(), stage, scene });
  detail.panels = w.detail;
  failures.push(...w.problems);
  for (const e of visiblePanels()) {
    failures.push(...overflowing(e).map((x) => `overflow: ${x}`));
    failures.push(...partialLines(e, e.dataset.panel).map((x) => `partial line: ${x}`));
  }
  const fb = wallForbidden();
  detail.forbidden = fb;
  for (const [k, v] of Object.entries(fb)) if ((Array.isArray(v) ? v.length : v) !== 0) failures.push(`forbidden in panels: ${k}`);
  failures.push(...contrastProblems());
  for (const e of document.querySelectorAll('#ro-root .clamp[data-clamped]')) if (!e.getAttribute('title') || !e.getAttribute('aria-label')) failures.push('clamped text has no title');
  const dim = document.querySelectorAll('#fp-layer .fp[data-dim]');
  if (scene.pm.expanded && dim.length !== visiblePanels().length - 1) failures.push('expanded: the other panels are not dimmed');
  if (!scene.pm.expanded && dim.length) failures.push('panels are dimmed with nothing expanded');
}

const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const q = (id) => document.querySelector(`#fp-layer .fp[data-panel="${id}"]`);
const chip = (id) => document.querySelector(`#fp-strip .fp-chip[data-id="${id}"]`);
const press = (el, init) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

async function dragOps(env, fails, notes) {
  const { controller: c, wait, ps } = env;
  const id = ps.first[0];
  const head = q(id).querySelector('.fp-head');
  const r = head.getBoundingClientRect();
  const pt = { bubbles: true, cancelable: true, pointerId: 7, button: 0, buttons: 1 };
  head.dispatchEvent(new PointerEvent('pointerdown', { ...pt, clientX: r.left + 40, clientY: r.top + 10 }));
  document.dispatchEvent(new PointerEvent('pointermove', { ...pt, clientX: r.left + 70, clientY: r.top + 50 }));
  document.dispatchEvent(new PointerEvent('pointerup', { ...pt, clientX: r.left + 70, clientY: r.top + 50 }));
  await wait(100);
  const off = c.scene.pm.panels[id].off;
  notes.drag = { off, expanded: c.scene.pm.expanded };
  if (!off || off.dx !== 30 || off.dy !== 40) fails.push(`drag did not move the panel by the pointer delta: ${JSON.stringify(off)}`);
  if (c.scene.pm.expanded) fails.push('dragging expanded the panel');
  q(id).focus();
  press(q(id), { key: 'ArrowRight', altKey: true });
  press(q(id), { key: 'ArrowDown', altKey: true, shiftKey: true });
  const k = c.scene.pm.panels[id].off;
  notes.keyMove = k;
  if (!k || k.dx !== 54 || k.dy !== 136) fails.push(`Alt+Arrow did not move the panel by 24 / 96: ${JSON.stringify(k)}`);
}

async function panelOps(env, fails, notes) {
  const { controller: c, wait, ps } = env;
  const vid = ps.first.includes('video') ? 'video' : ps.first[ps.first.length - 1];
  c.minimise(vid);
  await wait(350);
  notes.minimise = !!q(vid) && q(vid).dataset.s === 'min' && q(vid).hasAttribute('inert') && !!chip(vid) && chip(vid).dataset.state === 'dim';
  if (!notes.minimise) fails.push('minimise did not hide the panel and dim its chip');
  chip(vid).click();
  await wait(350);
  if (q(vid).dataset.s !== 'open') fails.push('the strip chip did not restore the panel');
  q(ps.first[0]).querySelector('.fp-body').click();
  await wait(450);
  const ex = await evaluate({ ...env });
  fails.push(...ex.failures.map((x) => `[expanded] ${x}`));
  key('Escape');
  notes.escCollapses = !c.scene.pm.expanded && c.state === 'panels';
  if (!notes.escCollapses) fails.push('Esc did not collapse the expanded panel first');
  await wait(450);
  press(q(ps.first[0]), { key: 'Enter' });
  await wait(400);
  document.querySelector('.m-caption').click();
  if (c.scene.pm.expanded) fails.push('a click outside did not collapse the expanded panel');
  await wait(450);
  const extra = ps.extras[0];
  if (extra) {
    chip(extra).click();
    await wait(450);
    const ev = await evaluate({ ...env });
    fails.push(...ev.failures.map((x) => `[extra ${extra}] ${x}`));
    q(extra).querySelector('[data-act="p-close"]').click();
    await wait(350);
    notes.extraClose = q(extra).dataset.s === 'closed' && chip(extra).dataset.state === 'off';
    if (!notes.extraClose) fails.push('closing an extra did not outline its chip');
  }
  await dragOps(env, fails, notes);
  const v = env.stage.video;
  notes.videoControls = v ? v.stats() : null;
}

/** After the close: the pointer at an edge brings the dock out; it goes again after the linger and leaves no timer. */
async function dockOps(env, fails, notes) {
  if (env.params.dock !== 'edge') return;
  document.documentElement.classList.add('no-anim'); // the flow measures end states; virtual time does not advance CSS transitions
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 2, clientY: Math.round(innerHeight / 2) }));
  fails.push(...dockProblems('edge', true).map((x) => `[dock] ${x}`));
  const dock = document.querySelector('.m-dock[data-edge]');
  if (dock.contains(document.activeElement)) document.activeElement.blur();
  // Synthetic pointer events cannot move the real pointer. Do not report an expiry
  // failure when the browser is actually holding the dock open with hover.
  if (dock.matches(':hover')) {
    notes.dock = { revealed: true, hiddenAfterLinger: null, expirySkipped: 'real pointer is over the dock' };
    return;
  }
  await env.wait(NAV_LINGER_MS + 400);
  if (dock.matches(':hover, :focus-within')) {
    notes.dock = { revealed: true, hiddenAfterLinger: null, expirySkipped: 'dock became hovered or focused' };
    return;
  }
  const gone = dockProblems('edge', false);
  fails.push(...gone.map((x) => `[dock] ${x}`));
  notes.dock = { revealed: true, hiddenAfterLinger: gone.length === 0 };
  const probe = globalThis.__probe;
  if (probe.live.size || env.controller.stats().activeTimers) fails.push('[dock] a timer is left after the dock went away');
}

/** The whole flow: signature before, open, checks, panel operations, close, signature after, timers, dock. */
export async function flowCheck(env) {
  const { controller: c, wait, stage } = env;
  const mark = (x) => { document.documentElement.dataset.flow = `${x}:${c.state}`; };
  mark('start');
  const before = await mockSignature();
  c.go('ready');
  c.present();
  mark('present');
  while (c.state !== 'panels') await wait(50);
  mark('open');
  await wait(300);
  $('ro-root').classList.add('no-anim'); // the flow measures end states; virtual time does not advance CSS transitions
  const open = await mockSignature();
  const base = await evaluate({ ...env });
  const fails = [...base.failures, ...tabTrapProblems()];
  const notes = {};
  mark('ops');
  await panelOps(env, fails, notes);
  mark('opsdone');
  const video = stage.video && stage.video.video;
  c.closeAll();
  c.closeAll();
  while (c.state !== 'after') await wait(50);
  await wait(500);
  const after = await mockSignature();
  const ms = mockState();
  notes.signatures = { before, open, after, equal: before === open && open === after };
  if (!notes.signatures.equal) fails.push('mock signature changed between before, open and after');
  if (ms.inert || ms.ariaHidden !== null || ms.styleAttr || ms.cards) fails.push('mock is not clean after close');
  if (!document.activeElement || !$('mock').contains(document.activeElement)) fails.push('focus did not return into the mock');
  if (video && (video.hasAttribute('src') || !video.paused)) fails.push(`video not released after close: src=${video.currentSrc ? 'set' : 'empty'} paused=${video.paused} attr=${video.getAttribute('src')}`);
  const probe = globalThis.__probe;
  notes.timers = { intervals: probe.intervals, frames: probe.frames, live: probe.live.size, controller: c.stats().activeTimers };
  if (probe.intervals || probe.frames || probe.live.size || c.stats().activeTimers) fails.push('timers left after close');
  if (stage.mounted || !$('ro-root').hidden || $('ro-root').children.length) fails.push('panels still mounted after close');
  mark('dock');
  await dockOps(env, fails, notes);
  return { ...base, failures: fails, flow: notes };
}

export async function runCheck(env) {
  let res;
  try { res = env.params.check === 'flow' ? await flowCheck(env) : await evaluate(env); } catch (e) {
    res = { failures: [`exception: ${String(e && e.stack ? e.stack : e).slice(0, 400)}`], detail: {}, timers: null };
  }
  const result = { schema: 4, url: location.pathname + location.search, state: env.controller.state, data: env.params.data, motion: document.documentElement.dataset.motion, freeze: env.params.freeze, dock: env.params.dock,
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, tier: env.tier() }, ...res, issues: [...env.issues, ...env.params.issues], pass: res.failures.length === 0 };
  const pre = $('check-result');
  pre.textContent = JSON.stringify(result);
  pre.dataset.pass = String(result.pass);
  document.title = `check:${result.pass}`;
  const sfx = `${env.params.motion === 'reduce' ? '-reduce' : ''}${env.params.sources === null ? '' : `-src${env.params.sources}`}${env.params.page > 1 ? `-p${env.params.page}` : ''}${env.params.check === 'flow' ? '-flow' : ''}${env.params.win ? `-${env.params.win}` : ''}${env.params.dock === 'edge' ? '' : `-dock${env.params.dock}`}`;
  const name = `fpcheck-${env.params.state}-${innerWidth}x${innerHeight}-dpr${devicePixelRatio}-${env.params.data}${sfx}.json`;
  try { await fetch(`/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body: pre.textContent }); } catch { pre.dataset.upload = 'failed'; }
  return result;
}
