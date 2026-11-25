// The wall view: scrim, ghost frames, nine windows in their grid cells, and the bar. It builds DOM only through h() and
// never touches the mock's own markup or styles; only #mock gets inert and aria-hidden while the windows are open (both removed at dispose).
import { h, fill } from './dom.js';
import { coreGeometry, dockRect, stageRect, tierFor, wallRects } from './geometry.js';
import { ENTRY_ORDER, wallPlan } from './wall.js';
import { phaseTime, visuals } from './timeline.js';
import { restoreTarget } from './focus.js';
import { fitClamps, setVar } from './ui/kit.js';
import { createWindow, TITLES } from './ui/window.js';
import { renderBar } from './ui/bar.js';
import { createFlurry } from './ui/flurry.js';
import { renderReport } from './ui/win-report.js';
import { renderSummary, renderFindings, renderRecommendation } from './ui/win-text.js';
import { renderPrice, renderGrowth } from './ui/win-charts.js';
import { renderPreview } from './ui/win-preview.js';
import { renderSources } from './ui/win-sources.js';
import { createVideo } from './ui/win-video.js';

const DRAW = { report: renderReport, summary: renderSummary, findings: renderFindings, price: renderPrice, growth: renderGrowth, preview: renderPreview, sources: renderSources, recommendation: renderRecommendation };
const PAD = { xl: 12, md: 10, sm: 8 };

export const videoControlsInert = (scene, id) => scene.wm.wins[id] !== 'open' || (!!scene.wm.max && scene.wm.max !== id) || (!!scene.walk && scene.walk.ids[scene.walk.step] !== id) || scene.phase === 'closing';

// Apply snapshot progress directly; frozen states do not depend on transitions or events.
export function applyFrozenVisuals(root, flurry, views, scene, extra, motion) {
  const t = phaseTime(extra.state === 'closing' ? 'closing' : 'opening', extra.t === undefined ? 'end' : extra.t, motion);
  const vis = visuals(scene.phase, scene.phase === 'open' ? 0 : t, motion);
  setVar(root, '--bd', vis.bd); setVar(root, '--hd', vis.hd); setVar(flurry, '--fl', vis.fl < 0 ? 0 : vis.fl);
  flurry.hidden = vis.fl < 0;
  ENTRY_ORDER.forEach((id, i) => { const v = views.get(id); if (v) setVar(v.win.el, '--pp', vis.pn[i]); });
  root.dataset.open = scene.phase === 'closing' ? '0' : '1';
}

export function createStage({ root, mock, model, motion, register, walkTexts }) {
  const doc = globalThis.document;
  const ids = ENTRY_ORDER.filter((id) => model.windows[id]);
  const plan = wallPlan(ids);
  const views = new Map();
  const pages = {};
  let mounted = false;
  let els = null;
  let invoker = null;
  let focused = false;
  let last = { scene: null, extra: {} };
  let video = null;

  const vp = () => ({ w: globalThis.innerWidth, h: globalThis.innerHeight });
  const title = (id) => {
    if (id === 'preview') return `REPORT PREVIEW – ${model.windows.preview.preview.publisher.toUpperCase()}`;
    if (id === 'video') return `VIDEO – ${model.windows.video.video.title.toUpperCase()}`;
    return TITLES[id];
  };

  function mount() {
    invoker = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    const { w, h: hh } = vp();
    const core = coreGeometry(w, hh);
    els = { scrim: h('div', { id: 'rw-scrim', 'data-decor': '1', 'aria-hidden': 'true' }), flurry: createFlurry(core, stageRect(w, hh, tierFor(w))), stage: h('div', { id: 'rw-stage' }), bar: h('div', { id: 'rw-bar', role: 'group', 'aria-label': 'Presentation controls' }) };
    fill(root, els.scrim, els.flurry, els.stage, els.bar);
    root.hidden = false;
    root.dataset.motion = motion;
    root.dataset.open = '0';
    mock.setAttribute('inert', '');
    mock.setAttribute('aria-hidden', 'true');
    mounted = true;
    focused = false;
  }

  function scrimClip() {
    const { w, h: hh } = vp();
    const d = dockRect(hh);
    const x = d.x - 8; const y = d.y - 8; const dw = d.w + 16; const dh = d.h + 16;
    els.scrim.style.setProperty('clip-path', `path(evenodd, "M0 0H${w}V${hh}H0Z M${x} ${y}h${dw}v${dh}h-${dw}Z")`);
  }

  function ctxFor(id, scene, rect, tier) {
    const wmx = scene.wm.max === id;
    const t = WALLTB[tier];
    return { model, tier, mode: wmx ? 'full' : 'tile', page: pages[id] || 1, rect, pad: PAD[tier], bodyW: rect.w - 2, bodyH: rect.h - t - 2, register };
  }

  function ensure(id) {
    if (views.has(id)) return views.get(id);
    const win = createWindow(id, title(id));
    const v = { win, key: '', video: null };
    if (id === 'video') { video = createVideo(model, register); v.video = video; }
    views.set(id, v);
    const late = root.dataset.open === '1' && !root.classList.contains('no-anim') && !doc.documentElement.classList.contains('no-anim');
    if (late) win.el.dataset.enter = '1';
    els.stage.appendChild(win.el);
    if (late) { void win.el.offsetWidth; delete win.el.dataset.enter; }
    return v;
  }

  function fillBody(id, v, ctx) {
    const key = `${ctx.tier}|${ctx.mode}|${ctx.page}|${Math.round(ctx.rect.w)}x${Math.round(ctx.rect.h)}`;
    if (key === v.key) return;
    v.key = key;
    v.pages = 1;
    v.win.el.dataset.mode = ctx.mode;
    if (id === 'video') { fill(v.win.body, v.video.el); return; }
    fill(v.win.body, DRAW[id](ctx));
    v.pages = ctx.pages || 1;
    fitClamps(v.win.body);
  }

  function place(id, v, rect, core) {
    const st = v.win.el.style;
    st.setProperty('left', `${rect.x}px`); st.setProperty('top', `${rect.y}px`); st.setProperty('width', `${rect.w}px`); st.setProperty('height', `${rect.h}px`);
    setVar(v.win.el, '--dx', `${Math.round((core.cx - (rect.x + rect.w / 2)) * 0.35)}px`);
    setVar(v.win.el, '--dy', `${Math.round((core.cy - (rect.y + rect.h / 2)) * 0.35)}px`);
    setVar(v.win.el, '--i', ENTRY_ORDER.indexOf(id));
  }

  function applyState(id, v, scene, rect) {
    const s = scene.wm.wins[id];
    const el = v.win.el;
    const maxed = scene.wm.max === id;
    const walking = !!scene.walk;
    const focusId = walking ? scene.walk.ids[scene.walk.step] : null;
    el.dataset.s = s;
    el.toggleAttribute('data-max', maxed);
    el.toggleAttribute('data-focus', walking && focusId === id);
    if (walking && focusId !== id) el.dataset.dim = 'walk';
    else if (scene.wm.max && !maxed) el.dataset.dim = 'max';
    else delete el.dataset.dim;
    const out = s !== 'open' || (!!scene.wm.max && !maxed);
    el.toggleAttribute('inert', out);
    el.toggleAttribute('aria-hidden', s !== 'open');
    if (v.video && videoControlsInert(scene, id)) v.video.pause();
    if (s === 'closed' && !v.closing) {
      v.closing = true;
      const drop = () => { if (el.dataset.s !== 'closed' || !views.has(id)) return; if (v.video) v.video.dispose(); if (id === 'video') video = null; el.remove(); views.delete(id); };
      el.addEventListener('transitionend', drop, { once: false });
      if (root.classList.contains('no-anim')) drop(); // no transition runs, so no transitionend would come
    }
    if (s !== 'closed') v.closing = false;
    const chip = els.bar.querySelector(`.chip-min[data-id="${id}"]`);
    if (s === 'min' && chip) {
      const c = chip.getBoundingClientRect();
      setVar(el, '--mx', `${Math.round(c.left + c.width / 2 - (rect.x + rect.w / 2))}px`);
      setVar(el, '--my', `${Math.round(c.top + c.height / 2 - (rect.y + rect.h / 2))}px`);
    }
  }

  function applyVisuals(scene, extra) {
    const frozen = !!extra.frozen;
    const phase = scene.phase;
    if (frozen) {
      applyFrozenVisuals(root, els.flurry, views, scene, extra, motion);
      return;
    }
    els.flurry.hidden = !scene.flurry;
    if (phase === 'closing') root.dataset.open = '0';
    else if (root.dataset.open !== '1') { void root.offsetWidth; root.dataset.open = '1'; }
    if (scene.flurry) setVar(els.flurry, '--fl', root.dataset.open === '1' ? 1 : 0);
  }

  function render(scene, extra = {}) {
    last = { scene, extra };
    if (scene.phase === 'closed') { if (mounted) teardown(); return; }
    if (!mounted) mount();
    const { w, h: hh } = vp();
    const tier = tierFor(w);
    const core = coreGeometry(w, hh);
    const rects = wallRects(plan, w, hh, tier);
    const s = stageRect(w, hh, tier);
    for (const id of ids) {
      const closed = scene.wm.wins[id] === 'closed';
      if (closed && !views.has(id)) continue;
      const v = ensure(id);
      const rect = scene.wm.max === id ? s : rects[id];
      if (extra.page > 1 && !(id in pages)) pages[id] = extra.page;
      place(id, v, rect, core);
      if (!closed) fillBody(id, v, ctxFor(id, scene, rect, tier));
      applyState(id, v, scene, rect);
    }
    scrimClip();
    applyVisuals(scene, extra);
    fill(els.bar, renderBar(model, scene, walkTexts));
    fitClamps(els.bar);
    if (scene.video && video && !videoControlsInert(scene, 'video')) video.freeze(scene.video.t, scene.video.playing);
    if (scene.phase === 'open' && !focused && !extra.frozen) { focused = true; const first = views.get(ids[0]); if (first) first.win.titleEl.focus({ preventScroll: true }); }
  }

  function teardown() {
    for (const v of views.values()) if (v.video) v.video.dispose();
    views.clear();
    video = null;
    fill(root);
    root.hidden = true;
    delete root.dataset.open;
    mock.removeAttribute('inert');
    mock.removeAttribute('aria-hidden');
    const back = restoreTarget(invoker, mock.querySelector('button'));
    if (back) back.focus({ preventScroll: true });
    mounted = false;
    els = null;
  }

  return {
    render, ids, plan,
    get mounted() { return mounted; },
    get video() { return video; },
    dispose: teardown,
    /** Re-layout after a viewport change: same scene, new rects (contents are rebuilt only where their key changed). */
    relayout() { if (mounted) render(last.scene, { ...last.extra }); },
    setPage(id, dir) {
      if (!mounted) return;
      const v = views.get(id);
      if (!v) return;
      pages[id] = Math.min(v.pages || 1, Math.max(1, (pages[id] || 1) + dir));
      v.key = '';
      render(last.scene, { ...last.extra, page: 0 });
    },
    pageOf: (id) => pages[id] || 1,
    els: () => els,
    views: () => views,
  };
}

const WALLTB = { xl: 32, md: 28, sm: 26 };
