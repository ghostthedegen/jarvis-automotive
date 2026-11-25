// Self-checks for the floating panels. The rules are pure functions (tested in node); the DOM reads are thin.
import { GAP, KEEP_VISIBLE, SIZES, coreZone, layoutProblems, overlaps, stripTop } from './panels.js';
import { coreVisible } from './geometry.js';
import { shown as shownIds } from './pm.js';
import { geometryProblems, inter } from './check-wall.js';

const $ = (id) => globalThis.document.getElementById(id);
const R = (r) => ({ x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });
export const SHOWN_STATES = ['appearing', 'open', 'expanded'];

/** The layout rules for measured rects: at rest the shared slot rules; moved or expanded panels stay inside, reachable and off the core. */
export function panelLayoutProblems({ w, h, tier, rects, pm, strip, obstacles = [] }) {
  const out = [];
  const ids = Object.keys(rects);
  const custom = ids.some((id) => pm.panels[id].off || pm.panels[id].s === 'expanded');
  if (!custom) out.push(...layoutProblems(rects, w, h, tier, obstacles).filter(p => !/ and .* closer than/.test(p)));
  if (!pm.expanded) for (let i = 0; i < ids.length; i++) for (const b of ids.slice(i + 1)) {
    const a = ids[i], top = pm.panels[a].z > pm.panels[b].z ? a : b, bottom = top === a ? b : a;
    if (overlaps(rects[top], { ...rects[bottom], h: SIZES[tier].tb })) out.push(`${top} covers ${bottom} header`);
  }
  for (const id of ids) {
    const r = rects[id];
    if (r.x + r.w < KEEP_VISIBLE || r.x > w - KEEP_VISIBLE || r.y < -0.5 || r.y > stripTop(h) - KEEP_VISIBLE + 0.5) out.push(`${id} is not reachable inside the viewport`);
    if (custom && r.y + r.h > stripTop(h) - GAP + 0.5 && pm.panels[id].s === 'expanded') out.push(`${id} (expanded) is not above the strip`);
    if (strip && !pm.panels[id].off && inter(r, strip)) out.push(`${id} overlaps the tab strip`);
  }
  const z = coreZone(w, h);
  if (pm.expanded && rects[pm.expanded] && rects[pm.expanded].y < z.bottom + GAP - 0.5) out.push('the expanded panel is over the core or its caption');
  if (custom && ids.some(id => overlaps(rects[id], z, GAP))) out.push('a panel is over the core or its caption');
  const vis = coreVisible(w, h, ids.map((id) => rects[id]));
  if (vis.all < 1) out.push(`the core is ${Math.round(vis.all * 100)}% visible (must be 100%)`);
  return out;
}

/** In every chart: value labels stay inside the svg and, in line charts, touch no point marker and cross no line segment. */
export function chartLabelProblems() {
  const out = [];
  for (const svg of document.querySelectorAll('#fp-layer .fp[data-s="open"] .csvg, #fp-layer .fp[data-s="expanded"] .csvg')) {
    const vb = svg.viewBox.baseVal;
    const dots = [...svg.querySelectorAll('.dot-pt')].map((c) => [Number(c.getAttribute('cx')), Number(c.getAttribute('cy')), Number(c.getAttribute('r'))]);
    const line = svg.querySelector('polyline.line');
    const pts = line ? line.getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number)) : [];
    for (const t of svg.querySelectorAll('text.val')) {
      const b = t.getBBox();
      if (b.x < -0.5 || b.y < -0.5 || b.x + b.width > vb.width + 0.5 || b.y + b.height > vb.height + 0.5) out.push(`chart label "${t.textContent}" leaves the svg`);
      for (const [cx, cy, r] of dots) {
        const dx = Math.max(b.x - cx, 0, cx - (b.x + b.width));
        const dy = Math.max(b.y - cy, 0, cy - (b.y + b.height));
        if (Math.hypot(dx, dy) < r) out.push(`chart label "${t.textContent}" touches a point marker`);
      }
      for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k <= 24; k++) {
        const x = pts[i][0] + ((pts[i + 1][0] - pts[i][0]) * k) / 24;
        const y = pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * k) / 24;
        if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) { out.push(`chart label "${t.textContent}" crosses the line`); k = 99; i = pts.length; }
      }
    }
  }
  return out;
}

export const visiblePanels = () => [...document.querySelectorAll('#fp-layer .fp')].filter((e) => SHOWN_STATES.includes(e.dataset.s));

const samples = (r) => {
  const pts = [];
  for (const fx of [0.15, 0.5, 0.85]) for (const fy of [0.2, 0.5, 0.8]) pts.push([r.x + r.w * fx, r.y + r.h * fy]);
  return pts;
};

/** Strip, hit tests, stacking and the dock, on a settled panels state. */
function domProblems(wins, actual, scene, strip) {
  const out = [];
  const stripEl = $('fp-strip');
  if (Number(getComputedStyle(stripEl).opacity) < 0.98) out.push('the tab strip is not fully visible');
  for (const chip of stripEl.querySelectorAll('.fp-chip')) {
    const r = chip.getBoundingClientRect();
    if (chip.scrollWidth > chip.clientWidth + 1) out.push(`strip chip ${chip.dataset.id || 'close'} text is cut`);
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!t || !t.closest('#fp-strip')) out.push(`strip chip ${chip.dataset.id || 'close'} is covered`);
  }
  if (strip.x < 0 || strip.x + strip.w > innerWidth) out.push('the tab strip leaves the viewport');
  for (const e of wins) {
    if (e.hasAttribute('inert') || (scene.pm.expanded && e.dataset.panel !== scene.pm.expanded)) continue;
    const miss = samples(actual[e.dataset.panel]).filter(([x, y]) => { const t = document.elementFromPoint(x, y); const hit = t && t.closest('.fp'); return hit !== e && !(hit && hit.dataset.panel !== e.dataset.panel && Number(getComputedStyle(hit).zIndex) > Number(getComputedStyle(e).zIndex)); });
    if (miss.length) out.push(`${e.dataset.panel}: ${miss.length} sample points do not hit the panel`);
  }
  const mockZ = Math.max(0, ...[...$('mock').querySelectorAll('*')].map((e) => Number.parseInt(getComputedStyle(e).zIndex, 10) || 0));
  const minZ = Math.min(...wins.map((e) => Number.parseInt(getComputedStyle(e).zIndex, 10) || 0));
  if (wins.length && minZ <= mockZ) out.push('panels are not above the mock');
  if ($('mock').contains($('ro-root')) || !($('mock').compareDocumentPosition($('ro-root')) & Node.DOCUMENT_POSITION_FOLLOWING)) out.push('#ro-root must follow #mock and not live inside it');
  return out;
}

/** Every panel is really painted: an opaque backing, a title, content with a box, no generated layers, no stray children. */
export function panelPaintChecks(scene) {
  const out = [];
  for (const win of visiblePanels()) {
    const id = win.dataset.panel;
    const wr = R(win.getBoundingClientRect());
    const style = getComputedStyle(win);
    const alpha = style.backgroundColor.match(/rgba?\([^)]*?[,/]\s*([\d.]+)\s*\)$/);
    if (style.backgroundColor === 'transparent' || (style.backgroundColor.startsWith('rgba') && (!alpha || Number(alpha[1]) < 0.98))) out.push(`${id}: panel backing is translucent`);
    const want = win.hasAttribute('data-dim') ? 0.55 : 1;
    if (Math.abs(Number(style.opacity) - want) > 0.05) out.push(`${id}: panel opacity ${style.opacity}, expected ${want}`);
    for (const [kind, el] of [['title', win.querySelector('.fp-title')], ['content', [...win.querySelector('.fp-body').children].find((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0; })]]) {
      if (!el) { out.push(`${id}: missing ${kind}`); continue; }
      const r = R(el.getBoundingClientRect());
      if (!inter(r, wr)) out.push(`${id}: ${kind} has no visible bounds inside the panel`);
      for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.visibility !== 'visible') out.push(`${id}: ${kind} is hidden`); if (n === win) break; }
    }
    for (const pseudo of ['::before', '::after']) { const c = getComputedStyle(win, pseudo).content; if (c && c !== 'none' && c !== 'normal') out.push(`${id}: generated layer may cover content`); }
    for (const child of win.children) if (!child.classList.contains('fp-head') && !child.classList.contains('fp-body')) out.push(`${id}: unexpected layer in the panel`);
  }
  return out;
}

/** In edge mode the dock is hidden, inert and out of the accessibility tree until revealed. */
export function dockProblems(mode, expectShown = false) {
  const el = document.querySelector('.m-dock');
  const out = [];
  if (mode === '0') return el ? ['the dock is present with dock=0'] : out;
  if (!el) return ['the dock is missing'];
  if (mode === '1') return out;
  const hidden = getComputedStyle(el).visibility === 'hidden';
  if (expectShown) { if (el.hasAttribute('inert') || el.dataset.shown !== '1' || hidden) out.push('the dock did not come out'); return out; }
  if (!el.hasAttribute('inert') || el.getAttribute('aria-hidden') !== 'true' || el.dataset.shown !== '0' || !hidden) out.push('the dock is not hidden and inert by default');
  return out;
}

export function floatChecks({ tier, stage, scene }) {
  const w = innerWidth;
  const h = innerHeight;
  const pm = scene.pm;
  const problems = [];
  const wins = visiblePanels();
  const actual = Object.fromEntries(wins.map((e) => [e.dataset.panel, R(e.getBoundingClientRect())]));
  const want = Object.fromEntries(shownIds(pm).map((id) => [id, stage.rectOf(pm, id)]));
  for (const id of Object.keys(want)) if (!actual[id]) problems.push(`${id}: panel is not on the screen`);
  problems.push(...geometryProblems(actual, want));
  const strip = R($('fp-strip').getBoundingClientRect());
  const obstacles = [...document.querySelectorAll('#mock .m-answer, #mock .m-actions')].map(e => R(e.getBoundingClientRect()));
  problems.push(...panelLayoutProblems({ w, h, tier, rects: actual, pm, strip, obstacles }));
  if (document.querySelector('#fp-layer .pv-sb, #fp-layer .pv-thumb')) problems.push('article preview has a scrollbar-like decoration');
  problems.push(...domProblems(wins, actual, scene, strip));
  problems.push(...chartLabelProblems());
  return { problems, detail: { rects: actual, want, strip, core: coreZone(w, h), visibility: coreVisible(w, h, Object.values(actual)) } };
}

/** Tab 60 times from the first open panel: focus must never leave #ro-root, and the dock must stay hidden. */
export function tabTrapProblems() {
  const out = [];
  const first = document.querySelector('#fp-layer .fp[data-s="open"], #fp-layer .fp[data-s="expanded"]');
  if (first) first.focus();
  for (let i = 0; i < 60; i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: i % 7 === 6, bubbles: true, cancelable: true }));
    if (!document.activeElement || !document.activeElement.closest('#ro-root')) { out.push(`tab ${i} left the panels`); break; }
  }
  const dock = document.querySelector('.m-dock[data-edge]');
  if (dock && dock.dataset.shown === '1') out.push('Tab revealed the dock while the panels trap focus');
  return out;
}
