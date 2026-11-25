// Text windows: executive summary, key findings, recommendation.
import { h } from '../dom.js';
import { claimText, paginate, texts } from '../model.js';
import { clampText, cite, pager, stat, unavailable } from './kit.js';

const marker = (n) => (n ? h('span', { class: 'cite' }, ` [${n}]`) : null);

export function renderSummary(ctx) {
  const { ix, windows, counts, report } = ctx.model;
  const w = windows.summary;
  if (w.failed) return [unavailable('SUMMARY', w.block.retryable)];
  const ids = w.block.claimIds.filter((id) => claimText(ix, id));
  const stats = h('div', { class: 'stats' }, stat(counts.claims, 'CLAIMS'), stat(counts.corroborated, 'CONFIRMED'), stat(counts.conflicts, 'CONFLICTS'), stat(report.sources.length, 'SOURCES'));
  if (ctx.mode === 'full') {
    const pg = paginate(ids, 2, ctx.page);
    ctx.pages = pg.pages;
    return [h('div', { class: 'sum-full' }, pg.items.map((id) => h('p', { class: 'clamp copy sum-p', 'data-fit': '1' }, claimText(ix, id), marker(cite(ctx.model, id))))), stats, pager('summary', pg)];
  }
  return [clampText('p', 'copy sum-lead', ids.map((id) => claimText(ix, id)).join(' ')), stats];
}

function findingItem(ctx, f, full) {
  const claim = ctx.model.ix.claims.get(f.claimIds[0]);
  const n = cite(ctx.model, f.claimIds[0]);
  const body = full ? [h('b', { class: 'fi-h' }, f.headline)] : [h('b', { class: 'fi-h' }, `${f.headline}: `), claim ? claim.text : '', marker(n)];
  return h('div', { class: 'fi', role: 'group' }, h('i', { class: 'fi-mark', 'aria-hidden': 'true' }),
    full ? h('div', { class: 'fi-col' }, h('p', { class: 'clamp fi-t fi-title', 'data-lines': 2 }, ...body), h('p', { class: 'clamp copy fi-c', 'data-fit': '1' }, claim ? claim.text : '', marker(n)))
      : h('div', { class: 'fi-col' }, h('p', { class: 'clamp copy fi-t', 'data-fit': '1' }, ...body)));
}

export function renderFindings(ctx) {
  const w = ctx.model.windows.findings;
  if (w.failed) return [unavailable('FINDINGS', w.block.retryable)];
  const list = w.block.findings;
  const full = ctx.mode === 'full';
  const perRow = full ? 44 : ctx.tier === 'xl' ? 52 : 46;
  const base = full ? 6 : ctx.tier === 'xl' ? 4 : 3;
  const room = Math.floor((ctx.bodyH - 2 * ctx.pad - (list.length > base ? 30 : 0)) / perRow);
  const size = Math.max(1, Math.min(base, room));
  const pg = paginate(list, size, ctx.page);
  ctx.pages = pg.pages;
  const rows = h('div', { class: 'fis' }, pg.items.map((f) => findingItem(ctx, f, full)));
  return [rows, pager(ctx.pid || 'findings', pg)];
}

export function renderRecommendation(ctx) {
  const { ix, windows, report } = ctx.model;
  const w = windows.recommendation;
  if (w.failed) return [unavailable('RECOMMENDATION', w.block.retryable)];
  const full = ctx.mode === 'full';
  const first = texts(ix, w.block.claimIds)[0] || '';
  const cut = first.indexOf(':');
  const head = cut > 8 && cut < 110 ? first.slice(0, cut) : first;
  const rest = cut > 8 && cut < 110 ? first.slice(cut + 1).trim() : '';
  const reason = rest ? rest[0].toUpperCase() + rest.slice(1) : '';
  const caveats = texts(ix, w.block.caveatClaimIds);
  const glyph = h('svg', { viewBox: '0 0 40 40', class: 'rec-glyph', focusable: 'false', 'aria-hidden': 'true' }, h('circle', { cx: 20, cy: 20, r: 17, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }), h('path', { d: 'M12 20.5l6 6 11-12.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const conflicts = full && report.conflicts.length ? h('div', { class: 'rec-conf' }, report.conflicts.slice(0, 2).map((k) => h('div', { class: 'chip amber mono' }, `! ${k.subject}`))) : null;
  const stats = h('div', { class: 'stats stats3' }, stat(report.sources.length, 'SOURCES'), stat(caveats.length, 'CAVEATS'), stat(report.conflicts.length, 'CONFLICTS'));
  return [h('div', { class: 'rec' }, glyph, h('div', { class: 'rec-col' },
    clampText('p', 'disp rec-h', head, full ? 3 : 2), reason ? clampText('p', 'copy rec-r', reason) : null,
    caveats.length ? clampText('p', 'copy rec-cav', `Caveat: ${caveats[0]}`, full ? 3 : 1) : null, full && caveats[1] ? clampText('p', 'copy rec-cav', `Caveat: ${caveats[1]}`, 2) : null, conflicts)), stats];
}
