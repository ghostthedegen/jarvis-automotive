// Sources window: a plain list in tile mode, source cards when expanded. URLs are never links; only the host is shown, as text.
import { h } from '../dom.js';
import { paginate } from '../model.js';
import { SourceCard } from '../sources.js';
import { clampText, pager } from './kit.js';

const doc = () => h('svg', { viewBox: '0 0 16 16', class: 'src-doc', focusable: 'false', 'aria-hidden': 'true' }, h('path', { d: 'M4 1.5h5.5L12.5 4.5v10h-8.5z M9.5 1.5v3h3 M6 8h4.5 M6 10.5h4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.1, 'stroke-linejoin': 'round' }));

export function renderSources(ctx) {
  const { report, ix } = ctx.model;
  if (!report.sources.length) return [h('div', { class: 'unavail' }, h('span', { class: 'disp big' }, 'NO SOURCES CITED'), h('span', { class: 'mono dim' }, 'THIS REPORT CITES NOTHING YET'))];
  if (ctx.mode === 'full') {
    const cols = 3;
    const rows = Math.max(1, Math.min(4, Math.floor((ctx.bodyH - 2 * ctx.pad - 34) / 88)));
    const pg = paginate(report.sources, cols * rows, ctx.page);
    ctx.pages = pg.pages;
    const grid = h('div', { class: 'slist', role: 'list' }, pg.items.map((s, i) => SourceCard(s, ix, pg.start + i + 1)));
    grid.style.setProperty('--cols', String(cols)); grid.style.setProperty('--rows', String(rows));
    return [grid, pager('sources', pg)];
  }
  const rowH = ctx.tier === 'xl' ? 34 : 16;
  const total = report.sources.length;
  const fit = Math.max(1, Math.floor((ctx.bodyH - 2 * ctx.pad - (total > 1 ? 30 : 0)) / rowH));
  const pg = paginate(report.sources, fit, ctx.page);
  ctx.pages = pg.pages;
  const rows = pg.items.map((s, i) => h('div', { class: 'src-row', role: 'group' }, doc(), h('span', { class: 'src-n mono' }, `[${pg.start + i + 1}]`),
    clampText('p', 'copy src-t', s.title, 1), clampText('p', 'mono dim src-d', s.pageAge || 'Age unknown', 1)));
  return [h('div', { class: 'src-rows' }, rows), pager('sources', pg)];
}
