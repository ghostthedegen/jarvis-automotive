// Floating panel chrome: a small header (glyph, title, meta, expand / minimise / close) that is also the drag handle, and a body
// the content modules fill. No resize handle, no scrollbar. The chrome has no content of its own.
import { h } from '../dom.js';

export const TITLES = { summary: 'SUMMARY', video: 'VIDEO', preview: 'ARTICLE', growth: 'MARKET GROWTH', price: 'PRICE COMPARISON', findings: 'KEY FINDINGS', sources: 'SOURCES', recommendation: 'RECOMMENDATION', conflicts: 'CONFLICTS' };
/** Short chip labels for the tab strip (long names do not fit one row on small screens). */
export const SHORT = { summary: 'SUMMARY', video: 'VIDEO', preview: 'ARTICLE', growth: 'MARKET', price: 'PRICES', findings: 'FINDINGS', sources: 'SOURCES', recommendation: 'ADVICE', conflicts: 'CONFLICTS' };

const GLYPH = {
  summary: 'M3 4h10M3 8h10M3 12h6', video: 'M5 3.5l8 4.5-8 4.5z', preview: 'M4 2h6l3 3v9H4zM6 8h5M6 11h5', growth: 'M2 12l4-4 3 2 5-6', price: 'M3 13V8M8 13V4M13 13V9',
  findings: 'M3 4h2M7 4h6M3 8h2M7 8h6M3 12h2M7 12h6', sources: 'M3 3h7v10H3zM6 6h7v8', recommendation: 'M3 8.5l3.5 3.5L13 4.5', conflicts: 'M8 2v7M8 12v2',
};
const glyph = (id) => h('svg', { viewBox: '0 0 16 16', class: 'fp-ico', focusable: 'false', 'aria-hidden': 'true' }, h('path', { d: GLYPH[id] || GLYPH.summary, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

export function createPanel(id, title, meta = '') {
  const btn = (act, name, g) => h('button', { type: 'button', class: `wb wb-${g}`, 'data-act': act, 'data-id': id, 'aria-label': `${name} ${title.toLowerCase()}` }, h('i', { class: 'wg', 'aria-hidden': 'true' }));
  const titleEl = h('h2', { class: 'fp-title', id: `fpt-${id}`, title }, title);
  const metaEl = h('span', { class: 'fp-meta mono' }, meta);
  const body = h('div', { class: 'fp-body' });
  const head = h('header', { class: 'fp-head', 'data-drag': id }, glyph(id), titleEl, metaEl, h('div', { class: 'fp-btns' }, btn('p-expand', 'Expand', 'max'), btn('p-min', 'Minimise', 'min'), btn('p-close', 'Close', 'x')));
  const el = h('article', { class: 'fp', 'data-panel': id, 'data-s': 'hidden', 'data-mode': 'tile', role: 'group', tabindex: 0, 'aria-labelledby': `fpt-${id}` }, head, body);
  return { id, el, head, body, titleEl, metaEl, setTitle(t) { titleEl.textContent = t; titleEl.setAttribute('title', t); }, setMeta(t) { metaEl.textContent = t; } };
}
