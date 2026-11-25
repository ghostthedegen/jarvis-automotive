// Window chrome: title bar with minimise / maximise / close, and a body the content modules fill. No resize handles, no scrollbars.
import { h } from '../dom.js';

export const TITLES = { report: 'REPORT', summary: 'EXECUTIVE SUMMARY', findings: 'KEY FINDINGS', video: 'VIDEO', price: 'PRICE COMPARISON', growth: 'MARKET GROWTH', preview: 'REPORT PREVIEW', sources: 'SOURCES', recommendation: 'RECOMMENDATION' };

export function createWindow(id, title) {
  const btn = (act, name, glyph) => h('button', { type: 'button', class: `wb wb-${glyph}`, 'data-act': act, 'data-id': id, 'aria-label': `${name} ${title.toLowerCase()}` }, h('i', { class: 'wg', 'aria-hidden': 'true' }));
  const titleEl = h('h2', { class: 'rw-title', id: `rwt-${id}`, tabindex: -1, 'data-stop': '1', title }, title);
  const body = h('div', { class: 'rw-body' });
  const el = h('article', { class: 'rw', 'data-win': id, 'data-s': 'open', role: 'group', 'aria-labelledby': `rwt-${id}` },
    h('header', { class: 'rw-tb' }, titleEl, h('div', { class: 'rw-btns' }, btn('win-min', 'Minimise', 'min'), btn('win-max', 'Maximise', 'max'), btn('win-close', 'Close', 'x'))), body);
  return { id, el, body, titleEl, setTitle(t) { titleEl.textContent = t; } };
}
