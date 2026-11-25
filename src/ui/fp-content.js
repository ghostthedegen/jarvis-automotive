// What each floating panel shows: a short preview (mode 'tile') or the larger detail view (mode 'full').
// Summary, article and the video wrapper are new; the other panels reuse the window renderers of the earlier wall.
import { h } from '../dom.js';
import { claimText } from '../model.js';
import { clampText, cite, unavailable } from './kit.js';
import { renderSummary, renderFindings, renderRecommendation } from './win-text.js';
import { renderPrice, renderGrowth } from './win-charts.js';
import { renderPreview } from './win-preview.js';
import { renderSources } from './win-sources.js';
import { renderConflicts, conflictItems } from './win-conflicts.js';
import { heroImage } from './win-report.js';

const chip = (n) => (n ? h('span', { class: 'cchip mono' }, `[${n}]`) : null);

function summaryPreview(ctx) {
  const { windows } = ctx.model;
  const sum = windows.summary && !windows.summary.failed ? windows.summary.block.claimIds.map((id) => claimText(ctx.model.ix, id)).filter(Boolean) : [];
  const fin = windows.findings && !windows.findings.failed ? windows.findings.block.findings.slice(0, 2) : [];
  if (!sum.length && !fin.length) return [unavailable('SUMMARY', !!(windows.summary && windows.summary.block.retryable))];
  const rows = fin.map((f) => h('div', { class: 'fp-find' }, h('i', { class: 'fi-mark', 'aria-hidden': 'true' }),
    h('p', { class: 'clamp copy fp-ft', 'data-lines': 1 }, f.headline), chip(cite(ctx.model, f.claimIds[0]))));
  return [sum.length ? clampText('p', 'copy fp-lead', sum.join(' '), fin.length ? 2 : null) : null, rows.length ? h('div', { class: 'fp-finds' }, rows) : null];
}

/** Expanded summary: the summary text on the left; all key findings and the recommendation excerpt on the right. */
function summaryDetail(ctx) {
  const { windows, ix } = ctx.model;
  const rec = windows.recommendation && !windows.recommendation.failed ? claimText(ix, windows.recommendation.block.claimIds[0]) : '';
  const lc = { ...ctx, mode: 'full' };
  const left = windows.summary && !windows.summary.failed ? renderSummary(lc) : [unavailable('SUMMARY', false)];
  const sub = { ...ctx, mode: 'full', pid: 'summary', bodyW: Math.round(ctx.bodyW / 2), bodyH: ctx.bodyH - (rec ? 64 : 0) };
  const right = windows.findings && !windows.findings.failed ? renderFindings(sub) : [];
  ctx.pages = Math.max(lc.pages || 1, sub.pages || 1);
  return [h('div', { class: 'fp-split' }, h('div', { class: 'fp-col' }, left), h('div', { class: 'fp-col' }, right, rec ? h('div', { class: 'fp-rec' }, h('span', { class: 'mono dim' }, 'RECOMMENDATION'), clampText('p', 'copy', rec, 2)) : null))];
}

/** The compact article card: publisher, headline, date, hero thumbnail, two-line excerpt. Structured data only. */
function articlePreview(ctx) {
  const p = ctx.model.windows.preview.preview;
  return [h('div', { class: 'pv pv-mini' }, h('div', { class: 'pv-page' },
    h('div', { class: 'pv-mast' }, h('span', { class: 'pv-brand' }, p.publisher || 'Publisher'), h('span', { class: 'pv-meta mono' }, `${p.date} · ${p.pages} ${p.pages === 1 ? 'page' : 'pages'}`)),
    h('i', { class: 'pv-rule' }), clampText('h3', 'pv-title', p.title, 1), h('div', { class: 'pv-hero' }, heroImage(p.heroId, p.heroAlt)), clampText('p', 'pv-ex', p.paragraphs[0] || '', 1)))];
}

const TILE = { summary: summaryPreview, preview: articlePreview, findings: renderFindings, sources: renderSources, recommendation: renderRecommendation, conflicts: renderConflicts, price: renderPrice, growth: renderGrowth };
const FULL = { summary: summaryDetail, preview: renderPreview, findings: renderFindings, sources: renderSources, recommendation: renderRecommendation, conflicts: renderConflicts, price: renderPrice, growth: renderGrowth };

/** Nodes for panel `id` in ctx.mode ('tile' | 'full'). The video panel is not drawn here: it keeps its element across modes. */
export function drawPanel(id, ctx) {
  const c = { ...ctx, axis: ctx.mode === 'full' };
  const nodes = (ctx.mode === 'full' ? FULL : TILE)[id](c);
  ctx.pages = c.pages || 1;
  return nodes;
}

/** The meta text on the right of the header. */
export function metaOf(id, model) {
  const n = (v) => String(v);
  switch (id) {
    case 'summary': return `${n(model.report.sources.length)} SOURCES`;
    case 'preview': return model.windows.preview.preview.date;
    case 'findings': return `${(model.windows.findings.block.findings || []).length} FINDINGS`;
    case 'sources': return `${model.report.sources.length} SOURCES`;
    case 'conflicts': return `${conflictItems(model).length} NOTES`;
    default: return '';
  }
}
