// Report preview: our own drawing of an article page from report.previews[0]. It looks like a page but is not a webpage:
// no links, no iframe, no remote content. The scroll indicator is decoration (aria-hidden); the content is paginated instead.
import { h } from '../dom.js';
import { clampText, pager } from './kit.js';
import { heroImage } from './win-report.js';

const chev = () => h('svg', { viewBox: '0 0 10 10', class: 'pv-chev', focusable: 'false', 'aria-hidden': 'true' }, h('path', { d: 'M2 3.5l3 3 3-3', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round' }));
const search = () => h('svg', { viewBox: '0 0 16 16', class: 'pv-search', focusable: 'false', 'aria-hidden': 'true' }, h('circle', { cx: 7, cy: 7, r: 4.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }), h('path', { d: 'M10.5 10.5L14 14', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));

export const previewPages = (p) => (p.paragraphs.length > 1 ? 2 : 1);

function masthead(p) {
  return [h('div', { class: 'pv-mast' }, h('span', { class: 'pv-brand' }, p.publisher || 'Publisher'),
    h('span', { class: 'pv-nav' }, p.nav.map((n) => h('span', { class: 'pv-ni' }, n, chev()))), search()), h('i', { class: 'pv-rule' })];
}

export function renderPreview(ctx) {
  const p = ctx.model.windows.preview.preview;
  const pages = previewPages(p);
  const pg = { page: Math.min(pages, Math.max(1, ctx.page)), pages };
  ctx.pages = pages;
  const crumb = h('p', { class: 'pv-crumb mono' }, p.breadcrumb.map((b, i) => [i ? h('span', { class: 'pv-sep' }, '/') : null, h('span', { class: i === 0 ? 'pv-c0' : '' }, b)]));
  const page1 = [crumb, clampText('h3', 'pv-title', p.title, 3), h('p', { class: 'pv-meta mono' }, `${p.date} · ${p.pages} ${p.pages === 1 ? 'page' : 'pages'}`),
    h('div', { class: 'pv-hero' }, heroImage(p.heroId, p.heroAlt)), h('h4', { class: 'pv-h' }, p.excerptHeading), clampText('p', ctx.mode === 'full' ? 'pv-ex pv-hl' : 'pv-ex', p.paragraphs[0] || '')];
  const page2 = [h('h4', { class: 'pv-h' }, `${p.excerptHeading} (continued)`), ...p.paragraphs.slice(1).map((t) => clampText('p', 'pv-ex', t))];
  return [h('div', { class: 'pv' }, h('div', { class: 'pv-page' }, masthead(p), h('div', { class: 'pv-col' }, pg.page === 1 ? page1 : page2))), pager('preview', pg)];
}
