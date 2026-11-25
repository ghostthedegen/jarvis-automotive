// The floating-panel view: the panels over the untouched JARVIS screen, and the small tab strip. It builds DOM only through h() and
// never touches the mock's markup or styles. No scrim, no grid. Panel state comes from the scene (src/pm.js), geometry from src/panels.js.
import { h, fill } from './dom.js';
import { SIZES, avoidCore, expandedRect, freeSlot, placed, slotRect, tierFor } from './panels.js';
import { RISE_PX, SCALE_FROM, openTable, phaseTime, visuals } from './ftimeline.js';
import { shown as shownIds } from './pm.js';
import { restoreTarget } from './focus.js';
import { fitClamps } from './ui/kit.js';
import { TITLES, createPanel } from './ui/panel.js';
import { createVideo } from './ui/win-video.js';
import { drawPanel, metaOf } from './ui/fp-content.js';
import { conflictItems } from './ui/win-conflicts.js';
import { renderStrip } from './strip.js';

const PAD = { xl: 12, md: 10, sm: 8 };
const Z0 = 1010;
const HIDDEN = ['hidden', 'min', 'closed'];

export function createStage({ root, mock, model, motion, register, order, first, after, expandVideo }) {
  const doc = globalThis.document;
  const ids = order.slice();
  const views = new Map();
  const pages = {};
  let mounted = false;
  let els = null;
  let invoker = null;
  let focused = false;
  let unlisten = null;
  let video = null;
  let last = { scene: null, extra: {} };
  let lastSize = null;

  const vp = () => ({ w: globalThis.innerWidth, h: globalThis.innerHeight });
  const counts = () => ({ findings: (model.windows.findings && model.windows.findings.block.findings || []).length, sources: model.report.sources.length, conflicts: conflictItems(model).length });
  const noAnim = () => doc.documentElement.classList.contains('no-anim');

  function mount() {
    invoker = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    els = { layer: h('div', { id: 'fp-layer' }), strip: h('div', { id: 'fp-strip', role: 'group', 'aria-label': 'Research panel tabs' }) };
    fill(root, els.layer, els.strip);
    root.hidden = false;
    root.dataset.motion = motion;
    root.dataset.open = '0';
    const o = openTable(motion);
    root.style.setProperty('--strip-delay', `${o.start + o.stagger * Math.max(0, first.length - 1) + o.dur}ms`);
    unlisten = register(root, 'transitionend', (e) => {
      const el = e.target;
      if (el && el.classList && el.classList.contains('fp') && /^(width|height)$/.test(e.propertyName)) refit(el.dataset.panel);
    });
    mounted = true;
    focused = false;
  }

  const obstacles = () => [...mock.querySelectorAll('.m-answer, .m-actions, .m-actions > *')].map(el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const base = (p, w, h, tier) => slotRect(p.slot || 'ul', w, h, tier, obstacles());
  const rectFor = (p, w, h, tier, id) => (p.s === 'expanded' ? expandedRect(base(p, w, h, tier), w, h, tier, obstacles(), id) : avoidCore(placed(base(p, w, h, tier), p.off, w, h), w, h));

  function refit(id) { const v = views.get(id); if (v && v.el.dataset.s !== 'closed') fitClamps(v.panel.body); }

  function ensure(id, appear = false) {
    if (views.has(id)) return views.get(id);
    const panel = createPanel(id, TITLES[id], metaOf(id, model));
    const v = { panel, el: panel.el, key: '', pages: 1, video: null };
    if (id === 'video') {
      video = createVideo(model, register, { after, expandVideo, win: globalThis, doc, open: (...a) => globalThis.open(...a) });
      v.video = video;
      fill(panel.body, video.el);
      panel.setMeta(video.unavailable ? 'UNAVAILABLE' : video.metaText || '');
    }
    if (!appear) panel.el.dataset.s = 'open'; // created already settled (deep link): its first computed style is the settled one, so nothing animates
    views.set(id, v);
    els.layer.appendChild(panel.el);
    if (appear && !noAnim()) void panel.el.offsetWidth; // commit the hidden start state before the first paint so the appear transition has a start; a deep link to a settled state skips it and paints settled
    return v;
  }

  function fillBody(id, v, mode, rect, tier) {
    const t = SIZES[tier].tb;
    const ctx = { model, tier, mode, page: pages[id] || 1, pad: PAD[tier], bodyW: rect.w - 2, bodyH: rect.h - t - 2, register };
    const key = `${tier}|${mode}|${ctx.page}|${rect.w}|${rect.h}`;
    v.panel.el.dataset.mode = mode;
    if (id === 'video' || key === v.key) return;
    v.key = key;
    fill(v.panel.body, drawPanel(id, ctx));
    v.pages = ctx.pages || 1;
    fitClamps(v.panel.body);
  }

  function place(el, rect) {
    const st = el.style;
    st.setProperty('left', `${rect.x}px`); st.setProperty('top', `${rect.y}px`); st.setProperty('width', `${rect.w}px`); st.setProperty('height', `${rect.h}px`);
  }

  function applyState(id, v, p, scene, rank) {
    const el = v.el;
    const off = HIDDEN.includes(p.s);
    el.dataset.s = p.s;
    el.toggleAttribute('inert', off);
    el.setAttribute('aria-hidden', off ? 'true' : 'false');
    el.toggleAttribute('data-dim', !!scene.pm.expanded && scene.pm.expanded !== id && !off);
    el.style.setProperty('z-index', String(Z0 + rank));
    if (v.video && (off || scene.phase === 'closing' || (v.video.embedded && p.s !== 'expanded'))) v.video.stop();
  }

  function frozenVisuals(scene, extra, n) {
    const open = scene.phase === 'open';
    const vis = visuals(scene.phase, open ? 0 : phaseTime(extra.state === 'closing' ? 'closing' : 'opening', extra.t === undefined ? 'end' : extra.t, motion, n), motion, n);
    views.forEach((v, id) => {
      const st = v.el.style;
      const i = Math.min(Math.max(0, first.indexOf(id)), n - 1);
      if (open) { st.removeProperty('opacity'); st.removeProperty('transform'); return; }
      const p = vis.pn[i];
      if (scene.phase === 'closing' || motion === 'reduce') { st.setProperty('opacity', String(p)); st.removeProperty('transform'); return; } // opacity only
      st.setProperty('opacity', String(p));
      st.setProperty('transform', `translateY(${Math.round((1 - p) * RISE_PX * 100) / 100}px) scale(${Math.round((SCALE_FROM + (1 - SCALE_FROM) * p) * 1000) / 1000})`);
    });
    els.strip.style.setProperty('opacity', String(vis.strip));
    root.dataset.open = scene.phase === 'closing' ? '0' : '1';
  }

  function liveVisuals(scene) {
    els.strip.style.removeProperty('opacity');
    if (scene.phase === 'closing') { root.dataset.open = '0'; root.dataset.closing = '1'; }
    else if (root.dataset.open !== '1') { void root.offsetWidth; root.dataset.open = '1'; }
  }

  function keepFocus(fn) {
    const a = doc.activeElement;
    const key = a && a.dataset && a.dataset.act ? `${a.dataset.act}|${a.dataset.id}|${a.dataset.dir}` : '';
    fn();
    if (!key) return;
    const next = [...els.strip.querySelectorAll('[data-act]')].find((e) => `${e.dataset.act}|${e.dataset.id}|${e.dataset.dir}` === key && !e.disabled);
    if (next && next !== doc.activeElement) next.focus({ preventScroll: true });
  }

  function render(scene, extra = {}) {
    last = { scene, extra };
    if (scene.phase === 'closed') { if (mounted) teardown(); return; }
    if (!mounted) mount();
    const { w, h: hh } = vp();
    const tier = tierFor(w);
    const size = `${w}x${hh}`;
    root.toggleAttribute('data-still', lastSize !== null && lastSize !== size); // a viewport change re-lays out at once, it never animates
    lastSize = size;
    const rank = new Map([...shownIds(scene.pm)].sort((a, b) => scene.pm.panels[a].z - scene.pm.panels[b].z).map((id, i) => [id, i]));
    for (const id of ids) {
      const p = scene.pm.panels[id];
      if (!p || (p.s === 'hidden' && !views.has(id))) continue;
      const v = ensure(id, p.s === 'appearing');
      if (extra.page > 1 && !(id in pages)) pages[id] = extra.page;
      const rect = rectFor(p, w, hh, tier, id);
      const mode = p.s === 'expanded' ? 'full' : 'tile';
      place(v.el, rect);
      if (p.s !== 'closed') fillBody(id, v, mode, rect, tier);
      applyState(id, v, p, scene, rank.get(id) || 0);
      if (v.video && v.video.fit) v.video.fit();
    }
    keepFocus(() => fill(els.strip, renderStrip({ pm: scene.pm, order: ids, counts: counts(), tier })));
    if (extra.frozen) frozenVisuals(scene, extra, Math.max(1, first.length)); else liveVisuals(scene);
    const vp0 = views.get('video');
    if (scene.video && vp0 && vp0.video && scene.pm.panels.video.s !== 'min') vp0.video.freeze(scene.video.t, scene.video.playing);
    if (scene.phase === 'open' && !focused && !extra.frozen) { focused = true; const f = views.get(first[0]); if (f) f.el.focus({ preventScroll: true }); }
  }

  function teardown() {
    if (unlisten) { unlisten(); unlisten = null; }
    for (const v of views.values()) if (v.video) v.video.dispose();
    views.clear();
    video = null;
    fill(root);
    root.hidden = true;
    delete root.dataset.open;
    delete root.dataset.closing;
    root.removeAttribute('style');
    root.removeAttribute('data-still');
    lastSize = null;
    const back = restoreTarget(invoker, mock.querySelector('.m-answer button'));
    if (back) back.focus({ preventScroll: true });
    mounted = false;
    els = null;
  }

  return {
    render, ids, first,
    get mounted() { return mounted; },
    get video() { return video; },
    dispose: teardown,
    relayout() { if (mounted) render(last.scene, { ...last.extra }); },
    setPage(id, dir) {
      if (!mounted) return;
      const v = views.get(id);
      if (!v) return;
      pages[id] = Math.min(v.pages || 1, Math.max(1, (pages[id] || 1) + dir));
      v.key = '';
      render(last.scene, { ...last.extra, page: 0 });
      refit(id);
    },
    /** The slot an extra panel opens in: the first free one, else a cascade step. */
    pick(pm, id) {
      const { w, h: hh } = vp();
      const tier = tierFor(w);
      const rects = shownIds(pm).filter((x) => x !== id).map((x) => rectFor(pm.panels[x], w, hh, tier, x));
      return freeSlot(rects, w, hh, tier, obstacles());
    },
    baseRect(pm, id) { const { w, h: hh } = vp(); return base(pm.panels[id], w, hh, tierFor(w)); },
    rectOf(pm, id) { const { w, h: hh } = vp(); return rectFor(pm.panels[id], w, hh, tierFor(w), id); },
    /** During a drag: move the element directly (no state change, no transition). */
    previewRect(id, rect) { const v = views.get(id); if (v) place(v.el, rect); },
    panelEl: (id) => (views.get(id) ? views.get(id).el : null),
    els: () => els,
    views: () => views,
    last: () => last,
    focusPanel(id) { const v = views.get(id); if (v) v.el.focus({ preventScroll: true }); },
  };
}
