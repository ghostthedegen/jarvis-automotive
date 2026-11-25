// Shared bits for the window contents: text that never shows a partial line, small glyphs, a pager.
import { h } from '../dom.js';

export const setVar = (el, name, value) => { if (value !== null && value !== undefined && value !== '') el.style.setProperty(name, String(value)); };

/** Text that never exceeds its box: fixed lines (data-lines) or as many whole lines as fit (data-fit). */
export const clampText = (tag, cls, text, lines) => h(tag, { class: `clamp ${cls}`, 'data-lines': lines || null, 'data-fit': lines ? null : '1' }, text);

/** Measure after layout: fit lines to the box, flag and title anything that is cut. */
export function fitClamps(root) {
  for (const el of root.querySelectorAll('.clamp')) {
    if (el.dataset.fit) fitLines(el);
    const cut = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    if (cut) { el.dataset.clamped = '1'; el.setAttribute('title', el.textContent); el.setAttribute('aria-label', el.textContent); } else { delete el.dataset.clamped; el.removeAttribute('title'); el.removeAttribute('aria-label'); }
  }
}

function fitLines(el) {
  const st = el.style;
  for (const p of ['height', 'flex']) st.removeProperty(p);
  st.setProperty('max-height', 'none');
  st.setProperty('--lines', '999');
  const lh = parseFloat(globalThis.getComputedStyle(el).lineHeight) || 16;
  const avail = el.getBoundingClientRect().height;
  st.setProperty('flex', 'none');
  const natural = el.getBoundingClientRect().height;
  const lines = Math.max(1, Math.min(Math.floor(avail / lh + 0.02), Math.round(natural / lh)));
  st.removeProperty('max-height');
  st.setProperty('--lines', String(lines));
  st.setProperty('height', `${lines * lh}px`);
}

/** Pager footer: ‹ dots n / N ›. Null when there is only one page. act: the data-act of the buttons; id: the window it belongs to. */
export function pager(id, pg, act = 'win-page') {
  if (pg.pages <= 1) return null;
  const btn = (dir, glyph, name, off) => h('button', { type: 'button', class: 'pgbtn', 'data-act': act, 'data-id': id, 'data-dir': dir, 'aria-label': name, disabled: off }, glyph);
  const dots = Array.from({ length: Math.min(pg.pages, 6) }, (_, i) => h('i', { class: i === (pg.page - 1) % 6 ? 'dot on' : 'dot' }));
  return h('div', { class: 'pager mono' }, btn(-1, '‹', 'Previous page', pg.page === 1), h('span', { class: 'dots', 'aria-hidden': 'true' }, dots), h('span', { class: 'dim' }, `${pg.page} / ${pg.pages}`), btn(1, '›', 'Next page', pg.page === pg.pages));
}

export const unavailable = (label, retryable) => h('div', { class: 'unavail' }, h('span', { class: 'disp big' }, 'UNAVAILABLE'), h('span', { class: 'mono dim' }, retryable ? `${label} · RETRYABLE` : `${label} · NO DATA`));

/** Source number (1-based position in the report's source list) of the first known source of a claim. */
export function cite(model, claimId) {
  const c = model.ix.claims.get(claimId);
  const id = c && c.sourceIds.find((s) => model.num.has(s));
  return id ? model.num.get(id) : null;
}

export const stat = (v, l) => h('div', { class: 'stat' }, h('span', { class: 'disp v' }, String(v)), h('span', { class: 'mono l dim' }, l));
