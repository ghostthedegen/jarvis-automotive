// Wall-specific self-checks. Pure helpers are exported for the unit tests; the DOM reads are thin.
import { coreGeometry, coreVisible, dockRect, stageRect, wallRects } from './geometry.js';

const $ = (id) => globalThis.document.getElementById(id);
const FNV = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(16).padStart(8, '0'); };
export const hashText = async (text) => {
  try {
    const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return `fnv-${FNV(text)}`; }
};

const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export const over = (top, base) => top.slice(0, 3).map((v, i) => v * top[3] + base[i] * (1 - top[3]));
export const WORST_BACKDROP = over([8, 20, 36, 0.94], [255, 255, 255]);
const hexRgb = (hex) => { const n = parseInt(hex.trim().slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };

export const inter = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0.5 && h > 0.5 ? w * h : 0;
};
const R = (r) => ({ x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });

/** Measured rects against the pure wallRects: every window within 1px, nothing missing. */
export function geometryProblems(actual, want) {
  const out = [];
  for (const [id, a] of Object.entries(actual)) {
    const w = want[id];
    if (!w) { out.push(`${id}: no planned rect`); continue; }
    for (const k of ['x', 'y', 'w', 'h']) if (Math.abs(a[k] - w[k]) > 1) out.push(`${id}.${k} ${a[k]} != ${Math.round(w[k] * 10) / 10}`);
  }
  return out;
}

export function overlapProblems(rects) {
  const ids = Object.keys(rects);
  const out = [];
  ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => { if (inter(rects[a], rects[b])) out.push(`windows overlap: ${a} / ${b}`); }));
  return out;
}

/** Stage, dock, core and bar rules in one pure function. */
export function layoutProblems({ w, h, tier, rects, bar }) {
  const out = [];
  const s = stageRect(w, h, tier);
  const dock = dockRect(h);
  const c = coreGeometry(w, h);
  if (s.x < dock.x + dock.w + 12 - 0.5) out.push('stage is closer than 12px to the dock');
  if (s.y < c.cy + 4 - 0.5) out.push('stage top is above the core centre line + 4px');
  const grown = { x: dock.x - 8, y: dock.y - 8, w: dock.w + 16, h: dock.h + 16 };
  const all = { ...rects, bar };
  for (const [id, r] of Object.entries(all)) {
    if (r.x < -0.5 || r.y < -0.5 || r.x + r.w > w + 0.5 || r.y + r.h > h + 0.5) out.push(`${id} leaves the viewport`);
    if (inter(r, grown)) out.push(`${id} covers the dock`);
  }
  const low = Math.max(...Object.values(rects).map((r) => r.y + r.h));
  if (bar.y < low + 4 - 0.5) out.push('bar is closer than 4px to the windows');
  const vis = coreVisible(w, h, Object.values(all));
  if (vis.all < 0.5) out.push(`core is ${Math.round(vis.all * 100)}% visible (< 50%)`);
  if (vis.upper < 1) out.push('the upper half of the core is covered');
  return out;
}

export async function mockSignature() {
  const base = $('mock-base');
  const parts = [base.outerHTML];
  for (const el of base.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    parts.push([Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), cs.opacity, cs.transform, cs.filter, cs.visibility, cs.backdropFilter].join(','));
  }
  return hashText(parts.join('\n'));
}

export function mockState() {
  const m = $('mock');
  return { inert: m.hasAttribute('inert'), ariaHidden: m.getAttribute('aria-hidden'), styleAttr: m.hasAttribute('style'), cards: $('mock-cards').children.length, scroll: [scrollX, scrollY] };
}

export const visibleWindows = () => [...document.querySelectorAll('#rw-stage .rw')].filter((e) => e.dataset.s === 'open');

/** Check the measured paint chain and visible bounds independently of DOM access. */
export function paintProblems({ id, kind, chain, rect, windowRect, hit, expectedOpacity = 1 }) {
  const out = [];
  if (!chain.length || chain.some((s) => s.visibility !== 'visible' || !Number.isFinite(Number(s.opacity)) || Number(s.opacity) < expectedOpacity - 0.05)) out.push(`${id}: ${kind} has hidden or transparent ancestors`);
  if (!rect || rect.w <= 0 || rect.h <= 0 || !inter(rect, windowRect)) out.push(`${id}: ${kind} has no visible bounds inside window`);
  if (kind === 'title' && hit === false) out.push(`${id}: title is covered`);
  return out;
}

/** The window's own opaque background is painted behind its descendants. */
export function windowPaintChecks() {
  const problems = [];
  for (const win of visibleWindows()) {
    const id = win.dataset.win;
    const wr = R(win.getBoundingClientRect());
    const title = win.querySelector('.rw-title');
    const body = win.querySelector('.rw-body');
    const content = body && [...body.children].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    const expectedOpacity = win.dataset.dim === 'walk' ? .45 : win.dataset.dim === 'max' ? .25 : 1;
    for (const [kind, el] of [['title', title], ['content', content]]) {
      if (!el) { problems.push(`${id}: missing ${kind}`); continue; }
      const chain = [];
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        chain.push({ opacity: style.opacity, visibility: style.visibility });
        if (node === win) break;
      }
      const rect = R(el.getBoundingClientRect());
      // Maximised windows intentionally cover the inert background windows.
      const point = kind === 'title' && !win.inert ? document.elementFromPoint(rect.x + rect.w / 2, rect.y + rect.h / 2) : null;
      problems.push(...paintProblems({ id, kind, chain, rect, windowRect: wr, expectedOpacity, hit: kind === 'title' && !win.inert ? !!point && (point === el || el.contains(point)) : undefined }));
    }
    const style = getComputedStyle(win);
    const alpha = style.backgroundColor.match(/rgba?\([^)]*?[,/]\s*([\d.]+)\s*\)$/);
    if (style.backgroundColor === 'transparent' || (style.backgroundColor.startsWith('rgba') && (!alpha || Number(alpha[1]) < .98))) problems.push(`${id}: window backing is translucent`);
    if (Number(style.opacity) < .98) problems.push(`${id}: window backing is dimmed`);
    // The window background paints below its children. Reject generated window overlays.
    for (const pseudo of ['::before', '::after']) {
      const content = getComputedStyle(win, pseudo).content;
      if (content && content !== 'none' && content !== 'normal') problems.push(`${id}: generated layer may cover content`);
    }
    for (const child of win.children) if (child !== body && !child.classList.contains('rw-tb')) problems.push(`${id}: unexpected layer above window backing`);
  }
  return problems;
}

const samples = (r) => {
  const pts = [];
  for (const fx of [0.15, 0.5, 0.85]) for (const fy of [0.2, 0.5, 0.8]) pts.push([r.x + r.w * fx, r.y + r.h * fy]);
  pts.push([r.x + 6, r.y + 6], [r.x + r.w - 6, r.y + 6], [r.x + 6, r.y + r.h - 6], [r.x + r.w - 6, r.y + r.h - 6]);
  return pts;
};

/** Everything that applies to a settled wall: geometry, overlap, dock, core, bar, hit tests, stacking. */
export function wallChecks({ tier, stage, scene }) {
  const problems = [];
  const w = innerWidth;
  const h = innerHeight;
  const maxId = scene.wm.max;
  const wins = visibleWindows();
  const actual = Object.fromEntries(wins.map((e) => [e.dataset.win, R(e.getBoundingClientRect())]));
  const want = wallRects(stage.plan, w, h, tier);
  if (maxId) want[maxId] = stageRect(w, h, tier);
  const counted = maxId ? { [maxId]: actual[maxId] } : actual;
  problems.push(...geometryProblems(counted, want));
  if (!maxId) problems.push(...overlapProblems(actual));
  const bar = R($('rw-bar').getBoundingClientRect());
  problems.push(...layoutProblems({ w, h, tier, rects: maxId ? counted : actual, bar }));
  for (const e of wins) {
    const style = getComputedStyle(e);
    const alpha = style.backgroundColor.match(/rgba?\([^)]*?[,/]\s*([\d.]+)\s*\)$/);
    if (style.backgroundColor === 'transparent' || (style.backgroundColor.startsWith('rgba') && (!alpha || Number(alpha[1]) < .98))) problems.push(`${e.dataset.win}: window backing is translucent`);
    if (scene.phase === 'open' && Number(style.opacity) < .98) problems.push(`${e.dataset.win}: window backing is dimmed`);
    if (e.hasAttribute('inert')) continue;
    const r = actual[e.dataset.win];
    const miss = samples(r).filter(([x, y]) => { const t = document.elementFromPoint(x, y); return !t || t.closest('.rw') !== e; });
    if (miss.length) problems.push(`${e.dataset.win}: ${miss.length} sample points do not hit the window`);
  }
  const mockZ = Math.max(0, ...[...$('mock').querySelectorAll('*')].map((e) => Number.parseInt(getComputedStyle(e).zIndex, 10) || 0));
  const minZ = Math.min(...wins.map((e) => Number.parseInt(getComputedStyle(e).zIndex, 10) || 0));
  if (wins.length && minZ <= mockZ) problems.push('windows are not above the mock');
  if ($('mock').contains($('ro-root')) || !($('mock').compareDocumentPosition($('ro-root')) & Node.DOCUMENT_POSITION_FOLLOWING)) problems.push('#ro-root must follow #mock and not live inside it');
  const dockEls = [...document.querySelectorAll('.m-dk')];
  for (const d of dockEls) {
    const r = d.getBoundingClientRect();
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (t && t.closest('.rw, #rw-bar')) problems.push('a window or the bar sits over a dock item');
  }
  return { problems, detail: { rects: actual, want, bar, mockMaxZ: mockZ, minWindowZ: minZ, dock: dockRect(h), core: coreGeometry(w, h), visibility: coreVisible(w, h, [...Object.values(actual), bar]) } };
}

export function contrastProblems() {
  const cs = getComputedStyle(document.documentElement);
  const out = [];
  for (const n of ['text', 'dim']) { const c = contrast(hexRgb(cs.getPropertyValue(`--${n}`)), WORST_BACKDROP); if (c < 4.5) out.push(`--${n} ${c.toFixed(2)}:1 on the worst-case backdrop`); }
  if (contrast([16, 32, 46], [244, 247, 250]) < 7) out.push('preview text contrast < 7:1');
  return out;
}

/** Forbidden patterns inside the wall, measured on computed style. */
export function wallForbidden() {
  const root = $('ro-root');
  const bad = { anchors: root.querySelectorAll('a,iframe,object,embed,form,input,select,[href]').length, listMarkers: 0, scrollable: 0, resize: 0, serif: [], browserButtons: 0, tiny: 0, rawUrls: 0, controlsAttr: root.querySelectorAll('[controls],[autoplay]').length };
  const SERIF = /(^|,)\s*"?(serif|georgia|times new roman|times|cambria)"?\s*(,|$)/i;
  for (const el of root.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'LI' || (cs.display === 'list-item' && cs.listStyleType !== 'none')) bad.listMarkers += 1;
    if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) bad.scrollable += 1;
    if (cs.resize && cs.resize !== 'none') bad.resize += 1;
    if (el.tagName === 'BUTTON' && cs.appearance !== 'none') bad.browserButtons += 1;
    if (el.namespaceURI.endsWith('svg') || !cs.fontFamily) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (!own || cs.visibility === 'hidden') continue;
    if (SERIF.test(cs.fontFamily)) bad.serif.push(cs.fontFamily);
    if (parseFloat(cs.fontSize) < 9.5) bad.tiny += 1;
  }
  bad.rawUrls = /https?:\/\//.test(root.textContent) ? 1 : 0;
  return bad;
}

/** Tab 60 times from the first window title: focus must never leave #ro-root. */
export function tabTrapProblems() {
  const out = [];
  const first = document.querySelector('#rw-stage .rw[data-s="open"] .rw-title');
  if (first) first.focus();
  for (let i = 0; i < 60; i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: i % 7 === 6, bubbles: true, cancelable: true }));
    if (!document.activeElement || !document.activeElement.closest('#ro-root')) { out.push(`tab ${i} left the wall`); break; }
  }
  return out;
}
