// Overlay-specific self-checks (the new ones). Pure helpers are exported for the unit tests; the DOM reads are thin.
import { MARGINS, coreGeometry, overlayRect } from './geometry.js';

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
/** A translucent colour [r,g,b,a] over an opaque one. */
export const over = (top, base) => top.slice(0, 3).map((v, i) => v * top[3] + base[i] * (1 - top[3]));
export const WORST_BACKDROP = over([4, 12, 24, 0.92], [255, 255, 255]);
const hexRgb = (hex) => { const n = parseInt(hex.trim().slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };

/** Margins and viewport containment of the overlay rect against the pure geometry. */
export function rectProblems(r, w, h, tier) {
  const want = overlayRect(w, h, tier);
  const m = MARGINS[tier];
  const out = [];
  for (const k of ['x', 'y', 'w', 'h']) if (Math.abs(r[k] - want[k]) > 1) out.push(`rect.${k} ${r[k]} != ${want[k]}`);
  if (r.x < m.side - 1 || w - (r.x + r.w) < m.side - 1 || h - (r.y + r.h) < m.bottom - 1 || r.y < m.top - 1) out.push('margin below the tier minimum');
  if (r.x < 0 || r.y < 0 || r.x + r.w > w || r.y + r.h > h) out.push('outside the viewport');
  return out;
}

const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
const rgba = (s) => { const m = /rgba?\(([^)]+)\)/.exec(s); return m ? m[1].split(',').map(Number) : [0, 0, 0, 1]; };

/** A signature of the mock screen: markup, rounded rects and the computed paint state of every descendant. */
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

function frameSamples(r) {
  const xs = [r.x + 3, r.x + r.w / 2, r.x + r.w - 3];
  const ys = [r.y + 3, r.y + r.h / 2, r.y + r.h - 3];
  const pts = [[xs[0], ys[0]], [xs[2], ys[0]], [xs[0], ys[2]], [xs[2], ys[2]], [xs[1], ys[0]], [xs[1], ys[2]], [xs[0], ys[1]], [xs[2], ys[1]]];
  for (let i = 1; i <= 5; i++) pts.push([r.x + (r.w * i) / 6, r.y + (r.h * ((i * 2) % 5 + 1)) / 7]);
  return pts;
}

/** Placement, backdrop strips, hit testing and stacking for a settled overlay. */
export function placement(tier) {
  const frame = $('ro-frame');
  const root = $('ro-root');
  const out = { problems: [] };
  const r = rect(frame);
  out.rect = r;
  out.problems.push(...rectProblems(r, innerWidth, innerHeight, tier));
  const strips = [[r.x / 2, innerHeight / 2], [innerWidth - r.x / 2, innerHeight / 2], [innerWidth / 2, r.y / 2], [innerWidth / 2, (r.y + r.h + innerHeight) / 2]];
  const minStrip = Math.min(r.x, innerWidth - r.x - r.w, r.y, innerHeight - r.y - r.h);
  out.minStrip = Math.round(minStrip);
  if (minStrip < 27.5) out.problems.push(`visible strip ${Math.round(minStrip)}px < 28px`);
  strips.forEach(([x, y], i) => { const e = document.elementFromPoint(x, y); if (!e || e.id !== 'ro-backdrop') out.problems.push(`strip ${i} is not the backdrop`); });
  const bd = getComputedStyle($('ro-backdrop'));
  const alpha = rgba(bd.backgroundColor)[3];
  out.backdrop = { filter: bd.backdropFilter, alpha, opacity: bd.opacity };
  if (!/blur/.test(bd.backdropFilter) || alpha < 0.4 || alpha > 0.7 || Number(bd.opacity) < 0.99) out.problems.push('backdrop is not a settled dim plus blur');
  const miss = frameSamples(r).filter(([x, y]) => { const e = document.elementFromPoint(x, y); return !e || !e.closest('#ro-root'); });
  if (miss.length) out.problems.push(`${miss.length} sample points inside the frame hit the mock`);
  const mockZ = Math.max(0, ...[...$('mock').querySelectorAll('*')].map((e) => Number.parseInt(getComputedStyle(e).zIndex, 10) || 0));
  out.mockMaxZ = mockZ;
  if (Number.parseInt(getComputedStyle(frame).zIndex, 10) <= mockZ || Number.parseInt(getComputedStyle($('ro-backdrop')).zIndex, 10) <= mockZ) out.problems.push('overlay z-index is not above the mock');
  if ($('mock').contains(root) || !($('mock').compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING)) out.problems.push('#ro-root must follow #mock and not live inside it');
  const ans = $('mock-base').querySelector('.m-answer');
  if (ans) {
    const a = ans.getBoundingClientRect();
    out.answerOverlap = Math.round(Math.max(0, Math.min(a.right, r.x + r.w) - Math.max(a.left, r.x)) * Math.max(0, Math.min(a.bottom, r.y + r.h) - Math.max(a.top, r.y)));
    if ((Number.parseInt(getComputedStyle(ans).zIndex, 10) || 0) >= 1000) out.problems.push('answer card z-index >= 1000');
  }
  const g = coreGeometry(innerWidth, innerHeight);
  const cap = $('mock-base').querySelector('.m-caption').getBoundingClientRect();
  out.core = { coreBottom: Math.round(g.coreBottom), captionBottom: Math.round(cap.bottom), frameTop: Math.round(r.y) };
  if (r.y < cap.bottom + 4 - 0.5) out.problems.push('overlay top is above the caption bottom + 4px');
  return out;
}

/** Contrast of the two text colours over the worst-case backdrop (frame fill over white). */
export function contrastProblems() {
  const cs = getComputedStyle(document.documentElement);
  const out = [];
  for (const n of ['text', 'dim']) { const c = contrast(hexRgb(cs.getPropertyValue(`--${n}`)), WORST_BACKDROP); if (c < 4.5) out.push(`--${n} ${c.toFixed(2)}:1 on the worst-case backdrop`); }
  return out;
}

/** Overlay-only forbidden patterns, measured on computed style. */
export function overlayForbidden() {
  const root = $('ro-root');
  const all = [...root.querySelectorAll('*')];
  const bad = { anchors: root.querySelectorAll('a,iframe,object,embed,form,input,img').length, listMarkers: 0, scrollable: 0, resize: 0, serif: [], browserButtons: 0, tiny: 0, rawUrls: 0 };
  const SERIF = /(^|,)\s*"?(serif|georgia|times new roman|times|cambria)"?\s*(,|$)/i;
  for (const el of all) {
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
  bad.rawUrls = /https?:\/\//.test($('ro-frame').textContent) ? 1 : 0;
  return bad;
}

/** Visible intersecting panels must be completely inside the drawer. */
export function drawerCoverageProblems(drawer, panels) {
  return panels.filter(({ rect: p, hidden }) => {
    if (hidden) return false;
    const overlap = Math.min(p.x + p.w, drawer.x + drawer.w) - Math.max(p.x, drawer.x) > 0.5 &&
      Math.min(p.y + p.h, drawer.y + drawer.h) - Math.max(p.y, drawer.y) > 0.5;
    const covered = p.x >= drawer.x - 0.5 && p.y >= drawer.y - 0.5 &&
      p.x + p.w <= drawer.x + drawer.w + 0.5 && p.y + p.h <= drawer.y + drawer.h + 0.5;
    return overlap && !covered;
  }).map(({ id }) => `drawer: partially covers visible panel ${id}`);
}

/** Fraction of the content box below its last content element, excluding the footer. */
export function excessSpaceProblem(id, top, bottom, lastBottom) {
  const height = bottom - top;
  return height > 0 && (bottom - lastBottom) / height > 0.3 + 0.001 ? `excess empty space: ${id}` : null;
}

/** Summary prominence combines reading order, edge treatment, type and width. */
export function summaryDominanceProblems(summary, panels) {
  const out = [];
  if (!summary.first || !summary.topLeft) out.push('reading order');
  if (!summary.accent) out.push('accent edge');
  if (panels.some((p) => p.width > summary.width + 1)) out.push('width');
  if (panels.some((p) => p.fontSize > summary.fontSize + 0.1)) out.push('text size');
  return out;
}

/** Walk and drawer rules for their states. */
export function stateProblems(state) {
  const out = [];
  const frame = rect($('ro-frame'));
  if (state === 'walk') {
    const panels = [...document.querySelectorAll('#ro-frame .panel')];
    const focus = panels.filter((p) => p.hasAttribute('data-focus'));
    if (focus.length !== 1) out.push('walk: expected exactly one highlighted panel');
    if (panels.some((p) => !p.hasAttribute('data-focus') && Math.abs(Number(getComputedStyle(p).opacity) - 0.38) > 0.03)) out.push('walk: other panels are not dimmed to 38%');
    const n = document.querySelector('#ro-frame .f-narr');
    const f = n && n.getBoundingClientRect();
    if (!f || f.left < frame.x || f.right > frame.x + frame.w || f.bottom > frame.y + frame.h || !/^STEP \d+\/\d+$/.test(document.querySelector('#ro-frame .f-step').textContent)) out.push('walk: narration or step label is not inside the overlay footer');
  }
  if (state === 'drawer') {
    const d = rect($('ro-drawer'));
    out.push(...drawerCoverageProblems(d, [...document.querySelectorAll('#ro-frame .panel')].map((p) => ({ id: p.dataset.panel, rect: rect(p), hidden: getComputedStyle(p).visibility === 'hidden' || Number(getComputedStyle(p).opacity) === 0 }))));
    const head = document.querySelector('#ro-frame .ro-head').getBoundingClientRect();
    const foot = document.querySelector('#ro-frame .ro-foot').getBoundingClientRect();
    if (d.x < frame.x || d.x + d.w > frame.x + frame.w + 1 || d.y < head.bottom - 1 || d.y + d.h > foot.top + 1) out.push('drawer: not docked between header and footer inside the frame');
    if (!document.querySelector('.ro-body').hasAttribute('inert') || document.querySelector('.ro-head').closest('[inert]') || document.querySelector('.ro-foot').closest('[inert]')) out.push('drawer: body must be inert while header and footer stay live');
    if (Number(getComputedStyle(document.querySelector('.ro-body')).opacity) > 0.45) out.push('drawer: body is not dimmed');
    const page = document.querySelector('.ro-page').getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(document.querySelector('.ro-page')).columnGap) || 0;
    const boundary = page.left + (page.width - 11 * gap) * 7 / 12 + 7 * gap;
    if (Math.abs(d.x - boundary) > 1) out.push('drawer: left edge is not on column 8');
    const leftPanels = [...document.querySelectorAll('.panel[data-drawer-hidden="0"]')];
    if (leftPanels.some((p) => getComputedStyle(p).visibility === 'hidden')) out.push('drawer: left panel is hidden');
  }
  return out;
}

/** Tab 40 times from the title: focus must never leave the overlay. */
export function tabTrapProblems() {
  const out = [];
  document.getElementById('ro-title').focus();
  for (let i = 0; i < 40; i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: i % 7 === 6, bubbles: true, cancelable: true }));
    if (!document.activeElement || !document.activeElement.closest('#ro-root')) { out.push(`tab ${i} left the overlay`); break; }
  }
  return out;
}
