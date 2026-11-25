// Pure model: counts (port of lib/research/counts.ts), plan of panels, walk steps, pagination.
// No DOM, no globals. Adapted from the HUD prototype: placement and HUD grid helpers are gone.
export { tierFor } from './geometry.js';

/** A count for the screen: a dash while it is unknown, never an estimate. */
export const show = (n) => (n === null || n === undefined ? '—' : String(n));
export const formatElapsed = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function deriveCounts(report) {
  const known = new Set(report.sources.map((s) => s.id));
  const byId = new Map(report.claims.map((c) => [c.id, c]));
  const cited = new Set();
  for (const c of report.claims) for (const id of c.sourceIds) cited.add(id);
  let findings = 0;
  for (const b of report.blocks) {
    if (b.kind !== 'findings' || b.status !== 'ready') continue;
    for (const f of b.findings) {
      const ok = f.claimIds.some((id) => { const c = byId.get(id); return !!c && c.kind === 'fact' && c.sourceIds.some((s) => known.has(s)); });
      if (ok) findings += 1;
    }
  }
  const counted = report.blocks.filter((b) => b.status !== 'skipped');
  return {
    sources: [...cited].filter((id) => known.has(id)).length, findings,
    blocksReady: counted.filter((b) => b.status === 'ready').length, blocksTotal: counted.length,
    claims: report.claims.length, corroborated: report.claims.filter((c) => c.support === 'corroborated').length, conflicts: report.conflicts.length,
  };
}

/** Lookup maps (Map, so ids like __proto__ are inert) plus per-source citation counts. */
export function buildIndex(report) {
  const claims = new Map(report.claims.map((c) => [c.id, c]));
  const sources = new Map(report.sources.map((s) => [s.id, s]));
  const numbers = new Map(report.numbers.map((n) => [n.id, n]));
  const cited = new Map();
  for (const c of report.claims) for (const id of new Set(c.sourceIds)) cited.set(id, (cited.get(id) || 0) + 1);
  return { claims, sources, numbers, cited };
}

export const claimText = (ix, id) => ix.claims.get(id)?.text || '';
export const texts = (ix, ids) => ids.map((id) => claimText(ix, id)).filter(Boolean);
export const citedCount = (ix, claimIds) => new Set(claimIds.flatMap((id) => (ix.claims.get(id)?.sourceIds || []).filter((s) => ix.sources.has(s)))).size;

/** A chart point is drawable only when its number exists and the number's claim cites a known source. */
export function isSourcedPoint(ix, p) {
  const n = ix.numbers.get(p.numberId);
  const c = n && ix.claims.get(n.claimId);
  return !!c && n.value === p.y && c.sourceIds.some((s) => ix.sources.has(s));
}
export const sourcedPoints = (block, ix) => (block.series[0] ? block.series[0].points : []).filter((p) => Number.isFinite(p.y) && isSourcedPoint(ix, p));

/** Which panels exist for a report, and the block behind each. Failed blocks stay (UNAVAILABLE). Charts need sourced numbers. */
export function panelBlocks(report) {
  const usable = (b) => b.status === 'ready' || b.status === 'failed';
  const of = (k) => report.blocks.filter((b) => b.kind === k && usable(b));
  const ix = buildIndex(report);
  const out = {};
  const one = (id, k, ok = () => true) => { const b = of(k).find((x) => x.status === 'failed' || ok(x)); if (b) out[id] = { block: b, failed: b.status === 'failed' }; };
  one('summary', 'summary', (b) => texts(ix, b.claimIds).length > 0);
  one('findings', 'findings', (b) => b.findings.length > 0);
  one('comparison', 'comparison', (b) => b.subjects.length > 0 && b.rows.length > 0);
  const charts = of('chart').filter((b) => b.status === 'failed' || sourcedPoints(b, ix).length > 0);
  if (charts[0]) out.chartA = { block: charts[0], failed: charts[0].status === 'failed' };
  if (charts[1]) out.chartB = { block: charts[1], failed: charts[1].status === 'failed' };
  const limits = of('limitations').find((b) => b.items && b.items.length);
  if (report.conflicts.length || limits) out.conflict = { block: limits || null, failed: false };
  one('recommendation', 'recommendation', (b) => texts(ix, b.claimIds).length > 0);
  out.digest = { block: null, failed: false };
  return out;
}

export function paginate(items, size, page) {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / Math.max(1, size)));
  const p = Math.min(pages, Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1));
  const start = (p - 1) * size;
  const end = Math.min(total, start + size);
  return { page: p, pages, total, start, end, items: items.slice(start, end) };
}

const TIER_INDEX = { xl: 0, md: 1, sm: 2 };
const SIZES = { findings: [4, 4, 4], comparison: [5, 4, 4], sources: [7, 5, 4], conflict: [1, 1, 1] };
export const pageSizeFor = (tier, panel) => (SIZES[panel] || [1, 1, 1])[TIER_INDEX[tier] ?? 2];

function bodyOf(ix, b) {
  switch (b.kind) {
    case 'summary': return texts(ix, b.claimIds);
    case 'findings': return b.findings.map((f) => [f.headline, ...texts(ix, f.claimIds.slice(0, 1))].filter(Boolean).join('. '));
    case 'recommendation': return [...texts(ix, b.claimIds), ...texts(ix, b.caveatClaimIds).map((t) => `Caveat: ${t}`)];
    case 'comparison': return b.rows.map((r) => {
      const values = r.cells.map((c, i) => (c?.text ? `${b.subjects[i] || `Subject ${i + 1}`} ${c.text}` : '')).filter(Boolean);
      return values.length ? `${r.attribute} — ${values.join(', ')}.` : '';
    }).filter(Boolean);
    case 'chart': return sourcedPoints(b, ix).map((p) => `${p.x}: ${ix.numbers.get(p.numberId)?.display ?? p.y}`);
    default: return [];
  }
}

/** One stop per panel that is ready, in reading order; the text is the report's own, verbatim. `present` lists panel ids on screen. */
export function walkSteps(report, present) {
  const ix = buildIndex(report);
  const plan = panelBlocks(report);
  const out = [];
  const add = (panelId, blockId, text) => { if (text) out.push({ panelId, blockId, text }); };
  const ready = (id) => present.includes(id) && plan[id] && !plan[id].failed;
  for (const id of ['summary', 'findings', 'comparison', 'chartA', 'chartB', 'recommendation']) {
    if (!ready(id)) continue;
    const b = plan[id].block;
    const body = bodyOf(ix, b).filter(Boolean);
    if (body.length) add(id, b.id, `${b.title}. ${body.join(' ')}`);
  }
  if (ready('conflict')) {
    const c = report.conflicts.map((k) => `${k.subject}: ${k.note}`).join(' ');
    const lim = plan.conflict.block ? plan.conflict.block.items.map((i) => i.text).join(' ') : '';
    add('conflict', 'conflicts', `Conflicts and uncertainty. ${[c, lim].filter(Boolean).join(' ')}`);
  }
  return out;
}

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** "10:04 · 24 NOV 2026" from an ISO stamp (read as written, no time zone maths); a dash when it is unreadable. */
export function formatStamp(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso || ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return '—';
  return `${m[4]}:${m[5]} · ${m[3]} ${MON[+m[2] - 1]} ${m[1]}`;
}

/** How many pages a paged panel has (findings, comparison rows, conflicts). */
export function panelPageCount(report, plan, tier, panel, area = 'large') {
  const size = panel === 'findings' && area === 'small' && tier !== 'xl' ? 2 : pageSizeFor(tier, panel);
  const total = { findings: plan.findings?.block?.findings?.length, comparison: plan.comparison?.block?.rows?.length, conflict: report.conflicts.length }[panel] || 0;
  return Math.max(1, Math.ceil(total / size));
}

// ---- multi-window model: which windows exist and what each narrates ----
const CURRENCY = { GBP: '£', USD: '$', EUR: '€' };
/** A value with its unit: a currency code becomes a leading symbol ("GBP bn" -> £4.1 bn); any other unit follows the number. */
export function formatUnit(value, unit) {
  const parts = String(unit || '').trim().split(/\s+/).filter(Boolean);
  const at = parts.findIndex((t) => Object.prototype.hasOwnProperty.call(CURRENCY, t));
  if (at < 0) return `${value}${parts.length ? ` ${parts.join(' ')}` : ''}`;
  const rest = parts.filter((_, i) => i !== at).join(' ');
  return `${CURRENCY[parts[at]]}${value}${rest ? ` ${rest}` : ''}`;
}
export const marketLabel = (ix, p) => { const n = ix.numbers.get(p.numberId); return formatUnit(n.value, n.unit); };
export const marketPoints = (report, ix) => (report.market ? report.market.points.filter((p) => isSourcedPoint(ix, p)) : []);

/** Window ids that exist for this report, with the data each needs. A window whose data is missing is omitted, never invented. */
export function windowSet(report) {
  const ix = buildIndex(report);
  const plan = panelBlocks(report);
  const w = { report: { ix } };
  if (plan.summary) w.summary = plan.summary;
  if (plan.findings) w.findings = plan.findings;
  if (report.media && report.media.video) w.video = { video: report.media.video };
  const bar = report.blocks.filter((b) => b.kind === 'chart' && (b.status === 'failed' || (b.status === 'ready' && b.chartKind === 'bar' && sourcedPoints(b, ix).length > 0)))[0];
  if (bar) w.price = { block: bar, failed: bar.status === 'failed' };
  if (marketPoints(report, ix).length >= 2) w.growth = { points: marketPoints(report, ix) };
  if (report.previews && report.previews[0]) w.preview = { preview: report.previews[0] };
  w.sources = {};
  if (plan.recommendation) w.recommendation = plan.recommendation;
  return { ix, plan, windows: w };
}

const join = (arr) => arr.filter(Boolean).join(' ');
/** The words the walkthrough reads for a window; always the report's own text. */
export function walkText(id, report, set) {
  const { ix, windows: w } = set;
  const b = w[id] && w[id].block;
  switch (id) {
    case 'report': return join([report.title + '.', report.topic]);
    case 'summary': return join([b && b.title + '.', ...texts(ix, b.claimIds)]);
    case 'findings': return join([b.title + '.', ...b.findings.map((f) => `${f.headline}.`)]);
    case 'price': return join([b.title + '.', ...sourcedPoints(b, ix).map((p) => `${p.x} ${ix.numbers.get(p.numberId)?.display ?? p.y}.`)]);
    case 'growth': return join([report.market.title + '.', ...w.growth.points.map((p) => `${p.x} ${marketLabel(ix, p)}.`)]);
    case 'video': return join([w.video.video.title + '.', ...w.video.video.captions.map((c) => c.text)]);
    case 'preview': return join([w.preview.preview.title + '.', w.preview.preview.paragraphs[0]]);
    case 'sources': return `${report.sources.length} sources are listed for this report.`;
    case 'recommendation': return join([b.title + '.', ...texts(ix, b.claimIds), ...texts(ix, b.caveatClaimIds)]);
    default: return '';
  }
}
