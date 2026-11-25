// The research-results overlay: one frame above the dimmed mock. Builds the header, pages, drawer,
// walk narration and footer; reads a scene from the controller. All text reaches the DOM through h().
import { h, fill } from './dom.js';
import { sourcePageSize } from './geometry.js';
import { PANEL_RENDERERS, clampText, fitClamps, setVar } from './components.js';
import { SourcesDrawer } from './sources.js';
import { entryIndex, pageOf, pagesFor } from './layout.js';
import { formatStamp, panelPageCount } from './model.js';
import { phaseTime, visuals } from './timeline.js';
import { restoreTarget } from './focus.js';

const ICONS = {
  play: ['path', { d: 'M4.5 3l8 5-8 5z', fill: 'currentColor' }],
  list: ['path', { d: 'M2.5 4h11M2.5 8h11M2.5 12h7', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3 }],
  pin: ['path', { d: 'M6 2h4l-.6 4.2 2.1 2.3H4.5l2.1-2.3zM8 8.5V14', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 }],
  pinned: ['path', { d: 'M6 2h4l-.6 4.2 2.1 2.3H4.5l2.1-2.3zM8 8.5V14', fill: 'currentColor', stroke: 'currentColor', 'stroke-width': 1.2 }],
  close: ['path', { d: 'M3.5 3.5l9 9M12.5 3.5l-9 9', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 }],
};
const icon = (name) => h('svg', { viewBox: '0 0 16 16', class: 'ico', focusable: 'false', 'aria-hidden': 'true' }, h(...ICONS[name]));
const btn = (act, label, ic, extra = {}) => h('button', { type: 'button', class: 'obtn', 'data-act': act, ...extra }, ic ? icon(ic) : null, h('span', { class: 'lbl' }, label));
const pg = (act, glyph, name, extra = {}) => h('button', { type: 'button', class: 'pgbtn', 'data-act': act, 'aria-label': name, ...extra }, glyph);

const focusKey = (el) => (el && el.dataset && el.dataset.act ? [el.dataset.act, el.dataset.target, el.dataset.dir, el.dataset.to].join('|') : '');
function keepFocus(root, fn) {
  const key = focusKey(globalThis.document.activeElement);
  fn();
  if (!key) return;
  const next = [...root.querySelectorAll('[data-act]')].find((el) => focusKey(el) === key && !el.disabled);
  if (next && next !== globalThis.document.activeElement) next.focus();
}

export function createOverlay({ root, mock, model, steps, getTier, motion }) {
  const { report, ix, counts, plan } = model;
  const doc = globalThis.document;
  let els = null;
  let pageIdx = 0;
  let drawerPage = 1;
  let invoker = null;
  let last = { drawer: false, tier: null };
  let lastCall = null;
  const panelPages = {};
  const ctx = () => ({ tier: getTier(), page: (id) => panelPages[id] || 1 });
  const pages = () => pagesFor(plan, getTier());

  const header = () => {
    const stamp = formatStamp(report.finishedAt);
    return h('header', { class: 'ro-head' },
      h('div', { class: 'ro-titles' },
        h('p', { class: 'clamp mono ro-meta', 'data-lines': 1 }, h('span', { class: 'ro-kick' }, 'RESEARCH REPORT // COMPLETE'), ` · COMPLETED ${stamp} · ${report.sources.length} ${report.sources.length === 1 ? 'SOURCE' : 'SOURCES'} · ${counts.blocksReady} BLOCKS`),
        h('h1', { id: 'ro-title', class: 'clamp disp ro-title', 'data-lines': 1, tabindex: -1 }, report.title)),
      h('nav', { class: 'ro-tabs mono', 'aria-label': 'Report pages' }),
      h('div', { class: 'ro-actions' }, btn('walk', 'WALK', 'play', { 'aria-label': 'Walk through the report', disabled: steps.length === 0 }),
        btn('drawer', `SOURCES ${report.sources.length}`, 'list', { 'aria-label': `Open the ${report.sources.length} sources`, disabled: report.sources.length === 0 }),
        btn('pin', 'PIN', 'pin', { 'aria-pressed': 'false', 'aria-label': 'Pin the report open' }), btn('close', 'CLOSE', 'close', { 'aria-label': 'Close the report' })));
  };

  function mount() {
    invoker = doc.activeElement === doc.body ? null : doc.activeElement;
    els = { backdrop: h('div', { id: 'ro-backdrop', 'data-act': 'backdrop', 'aria-hidden': 'true' }), head: header(), body: h('div', { class: 'ro-body' }), drawer: h('aside', { id: 'ro-drawer', 'aria-label': 'Sources' }), foot: h('footer', { class: 'ro-foot mono' }) };
    els.frame = h('div', { id: 'ro-frame', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ro-title' }, els.head, els.body, els.drawer, els.foot);
    fill(root, els.backdrop, els.frame);
    root.hidden = false;
    root.dataset.open = '0';
    root.dataset.motion = motion;
    mock.setAttribute('inert', '');
    mock.setAttribute('aria-hidden', 'true');
    last = { drawer: false, tier: null };
    void els.frame.offsetWidth;
  }

  function dispose() {
    const target = restoreTarget(invoker, mock.querySelector('.m-answer button'));
    root.replaceChildren();
    for (const a of ['data-open', 'data-phase', 'data-drawer', 'data-walk', 'data-frozen', 'data-motion']) root.removeAttribute(a);
    root.removeAttribute('style');
    root.hidden = true;
    mock.removeAttribute('inert');
    mock.removeAttribute('aria-hidden');
    els = null;
    if (target) target.focus();
  }

  function renderPage(scene, vis, animate) {
    const list = pages();
    pageIdx = Math.min(pageIdx, list.length - 1);
    const page = list[pageIdx];
    const nodes = Object.entries(page.areas).map(([id, a]) => {
      const el = PANEL_RENDERERS[id](model, { ...ctx(), area: a.r[1] - a.r[0] < 5 ? 'small' : 'large' });
      el.dataset.drawerHidden = a.c[1] > 7 ? '1' : '0';
      setVar(el, '--c', `${a.c[0]} / ${a.c[1] + 1}`);
      setVar(el, '--r', `${a.r[0]} / ${a.r[1] + 1}`);
      setVar(el, '--i', entryIndex(id));
      if (vis) setVar(el, '--pn', vis.pn[entryIndex(id)]);
      return el;
    });
    const groups = new Map();
    Object.values(page.areas).forEach((a, i) => {
      const key = a.c.join('-');
      if (!groups.has(key)) groups.set(key, { c: a.c, nodes: [] });
      groups.get(key).nodes.push(nodes[i]);
    });
    const columns = [...groups.values()].map(({ c, nodes: children }) => {
      const col = h('div', { class: 'ro-column' }, children);
      setVar(col, '--c', `${c[0]} / ${c[1] + 1}`);
      return col;
    });
    const grid = h('div', { class: animate ? 'ro-page swap' : 'ro-page', 'data-page': page.id }, columns);
    fill(els.body, grid);
    els.head.querySelector('.ro-tabs').replaceChildren(...list.map((p, i) => h('button', { type: 'button', class: i === pageIdx ? 'tab on' : 'tab', 'data-act': 'page', 'data-to': i, 'aria-current': i === pageIdx ? 'page' : null }, p.label)));
  }

  function footer(scene) {
    const list = pages();
    if (scene.walk) {
      const i = scene.walk.step;
      const st = steps[i];
      return [h('span', { class: 'f-step' }, `STEP ${i + 1}/${steps.length}`), clampText('p', 'copy f-narr', st ? st.text : '', 2),
        h('div', { class: 'f-ctl' }, pg('walk-prev', '‹', 'Previous step', { disabled: i === 0 }), pg('walk-pause', scene.walk.paused ? '▶' : '‖', scene.walk.paused ? 'Resume' : 'Pause'), pg('walk-next', '›', 'Next step'))];
    }
    const chips = [plan.conflict ? null : h('span', { class: 'chip mono' }, 'NO CONFLICTS'), scene.pinned ? h('span', { class: 'chip mono on' }, icon('pinned'), ' PINNED') : null];
    return [h('div', { class: 'f-left' }, chips),
      h('div', { class: 'f-mid' }, pg('page-prev', '‹', 'Previous page', { disabled: pageIdx === 0 }), h('span', { class: 'dim' }, `${list[Math.min(pageIdx, list.length - 1)].label} · ${pageIdx + 1} / ${list.length}`), pg('page-next', '›', 'Next page', { disabled: pageIdx >= list.length - 1 })),
      h('span', { class: 'f-hint dim' }, scene.pinned ? 'PINNED · USE CLOSE' : 'ESC TO CLOSE')];
  }

  function renderDrawer() {
    const size = sourcePageSize(getTier(), globalThis.innerHeight);
    const d = SourcesDrawer(report, ix, { size, page: drawerPage });
    drawerPage = d.page;
    fill(els.drawer, d.nodes);
  }

  function syncVars(scene, extra) {
    const f = !!extra.frozen;
    root.dataset.frozen = f ? '1' : '0';
    if (!f) return null;
    const vis = visuals(scene.phase, phaseTime(extra.state, extra.t, motion), motion);
    root.style.setProperty('--bd', vis.bd);
    root.style.setProperty('--fr', vis.fr);
    root.style.setProperty('--hd', vis.hd);
    return vis;
  }

  function render(scene, extra = {}) {
    lastCall = [scene, extra];
    if (scene.phase === 'closed') { if (els) dispose(); return; }
    const fresh = !els;
    if (fresh) mount();
    const vis = syncVars(scene, extra);
    const list = pages();
    const stepPanel = scene.walk && steps[scene.walk.step] ? pageOf(list, steps[scene.walk.step].panelId) : -1;
    const moved = (stepPanel >= 0 && stepPanel !== pageIdx);
    if (moved) pageIdx = stepPanel;
    if (fresh && extra.page) pageIdx = Math.min(list.length - 1, Math.max(0, extra.page - 1));
    const rebuild = fresh || moved || last.tier !== getTier();
    keepFocus(root, () => {
      if (rebuild) { renderPage(scene, vis, !fresh && moved); renderDrawer(); }
      fill(els.foot, footer(scene));
    });
    root.dataset.phase = scene.phase;
    root.dataset.open = scene.phase === 'closing' ? '0' : '1';
    root.dataset.walk = scene.walk ? '1' : '0';
    root.dataset.drawer = scene.drawer ? '1' : '0';
    root.dataset.pinned = scene.pinned ? '1' : '0';
    els.frame.toggleAttribute('data-pinned', !!scene.pinned);
    els.body.toggleAttribute('inert', !!scene.drawer);
    els.drawer.toggleAttribute('inert', !scene.drawer);
    els.drawer.setAttribute('aria-hidden', scene.drawer ? 'false' : 'true');
    const pin = els.head.querySelector('[data-act="pin"]');
    pin.setAttribute('aria-pressed', scene.pinned ? 'true' : 'false');
    fill(pin, icon(scene.pinned ? 'pinned' : 'pin'), h('span', { class: 'lbl' }, scene.pinned ? 'PINNED' : 'PIN'));
    const focusPanel = scene.walk && steps[scene.walk.step] ? steps[scene.walk.step].panelId : '';
    for (const p of els.body.querySelectorAll('.panel')) p.toggleAttribute('data-focus', p.dataset.panel === focusPanel);
    els.head.querySelector('[data-act="walk"]').setAttribute('aria-pressed', scene.walk ? 'true' : 'false');
    afterRender(scene, fresh);
    last = { drawer: scene.drawer, tier: getTier() };
    fitClamps(els.frame);
  }

  function afterRender(scene, fresh) {
    if (scene.drawer && !last.drawer) els.drawer.querySelector('#ro-dh').focus();
    else if (!scene.drawer && last.drawer && !fresh) els.head.querySelector('[data-act="drawer"]').focus();
    else if (scene.phase === 'open' && !els.frame.contains(doc.activeElement)) els.frame.querySelector('#ro-title').focus();
  }

  return {
    render,
    dispose: () => { if (els) dispose(); },
    get mounted() { return !!els; },
    get pageIndex() { return pageIdx; },
    pageCount: () => pages().length,
    setPage(i, scene) { pageIdx = Math.max(0, Math.min(pages().length - 1, i)); keepFocus(root, () => { renderPage(scene, null, true); fill(els.foot, footer(scene)); }); fitClamps(els.frame); },
    changePanelPage(id, dir, scene) {
      const a = pages()[pageIdx].areas[id];
      const area = a && a.r[1] - a.r[0] < 5 ? 'small' : 'large';
      const max = panelPageCount(report, plan, getTier(), id, area);
      panelPages[id] = Math.min(max, Math.max(1, (panelPages[id] || 1) + dir));
      keepFocus(root, () => renderPage(scene, null, false));
      fitClamps(els.frame);
    },
    setDrawerPage(n) { drawerPage = n; keepFocus(root, renderDrawer); fitClamps(els.frame); },
    drawerPageCount: () => Math.max(1, Math.ceil(report.sources.length / sourcePageSize(getTier(), globalThis.innerHeight))),
    get drawerPageNow() { return drawerPage; },
    relayout() { if (els && lastCall) { last.tier = null; render(lastCall[0], { ...lastCall[1], page: 0 }); } },
    refit() { if (els) fitClamps(els.frame); },
  };
}
