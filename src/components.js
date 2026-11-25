// Overlay panels: render(model, ctx) -> HTMLElement. No module state, no global reads (except h's document).
// model = { report, ix, counts, plan }; ctx = { tier, page(panelId) -> number, area }.
import { h } from './dom.js';
import { citedCount, claimText, paginate, pageSizeFor, show, sourcedPoints, texts } from './model.js';

export const setVar = (el, name, value) => { if (value !== null && value !== undefined && value !== '') el.style.setProperty(name, String(value)); };
const SUPPORT = { corroborated: ['✓', 'CORROBORATED'], single_source: ['◇', 'SINGLE SOURCE'], conflicted: ['!', 'DISAGREE'] };
const RESOLUTION = { unresolved: ['◇', 'UNRESOLVED'], preferred_primary: ['▲', 'PREFERRED PRIMARY'], preferred_newer: ['▲', 'PREFERRED NEWER'] };
const pad2 = (n) => String(n).padStart(2, '0');

/** Text that never exceeds its box: fixed lines (data-lines) or as many whole lines as fit (data-fit), titled once clamped. */
export const clampText = (tag, cls, text, lines) => h(tag, { class: `clamp ${cls}`, 'data-lines': lines || null, 'data-fit': lines ? null : '1' }, text);

/** Measure after layout: fit lines to the box, flag and title anything that is cut. */
export function fitClamps(root) {
  for (const el of root.querySelectorAll('.clamp, .p-kick, .p-foot span')) {
    if (el.dataset.fit) fitLines(el);
    const cut = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    if (cut) { el.dataset.clamped = '1'; el.setAttribute('title', el.textContent); el.setAttribute('aria-label', el.textContent); } else { delete el.dataset.clamped; el.removeAttribute('title'); el.removeAttribute('aria-label'); }
  }
}

/** Show as many whole lines as the box allows, but never more than the text needs. */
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

const chip = (cls, ...kids) => h('span', { class: `chip mono ${cls || ''}` }, ...kids);
const supportChip = (s) => { const [g, l] = SUPPORT[s] || SUPPORT.single_source; return chip(`s-${s}`, h('i', { class: 'glyph', 'aria-hidden': 'true' }, g), ` ${l}`); };

function shell(id, o, ...body) {
  return h('section', { class: `panel ${o.cls || ''}`, 'data-panel': id, role: 'region', 'aria-label': o.label },
    h('header', { class: 'p-head mono' }, h('span', { class: 'p-kick' }, o.kicker), h('span', { class: 'p-idx' }, o.idx || '')),
    h('div', { class: 'p-body' }, ...body),
    h('footer', { class: 'p-foot mono' }, h('span', null, o.foot || ''), h('span', null, o.foot2 || '')));
}

function unavailable(id, label, block) {
  return shell(id, { kicker: `${label} // UNAVAILABLE`, label: `${label} unavailable`, cls: 'is-failed' },
    h('div', { class: 'unavail' }, h('span', { class: 'disp big' }, 'UNAVAILABLE'), h('span', { class: 'mono dim' }, block && block.retryable ? 'RETRYABLE' : 'NO DATA')));
}

function pager(panel, pg) {
  if (pg.pages <= 1) return null;
  const btn = (dir, glyph, name) => h('button', { type: 'button', class: 'pgbtn', 'data-act': 'ppage', 'data-target': panel, 'data-dir': dir, 'aria-label': name }, glyph);
  const dots = Array.from({ length: Math.min(pg.pages, 8) }, (_, i) => h('i', { class: i === (pg.page - 1) % 8 ? 'dot on' : 'dot' }));
  return h('div', { class: 'pager mono' }, btn(-1, '‹', 'Previous page'), h('span', { class: 'dots', 'aria-hidden': 'true' }, dots), h('span', { class: 'dim' }, `${pg.page} / ${pg.pages}`), btn(1, '›', 'Next page'));
}

export function SummaryPanel(m) {
  const { ix, plan, counts, report } = m;
  const b = plan.summary.block;
  if (plan.summary.failed) return unavailable('summary', 'SUMMARY', b);
  const [lead, ...rest] = b.claimIds.filter((id) => claimText(ix, id));
  const ids = b.claimIds.filter((id) => claimText(ix, id));
  const sup = rest.slice(0, 3).map((id) => h('div', { class: 'sup' }, chip('src', `${citedCount(ix, [id])} SRC`), clampText('p', 'copy sup-t', claimText(ix, id), 2)));
  const stat = (v, l) => h('div', { class: 'stat' }, h('span', { class: 'disp v' }, show(v)), h('span', { class: 'mono l dim' }, l));
  const all = ids.every((id) => ix.claims.get(id).support === 'corroborated');
  return shell('summary', { kicker: `SUMMARY // ${ids.length} ${ids.length === 1 ? 'CLAIM' : 'CLAIMS'}`, idx: 'P01', label: 'Executive summary', cls: 'hero',
    foot: `SOURCES ${citedCount(ix, ids)}`, foot2: all ? '✓ CORROBORATED' : '◇ MIXED SUPPORT' },
  clampText('p', 'disp lead', claimText(ix, lead), 3), sup.length ? h('div', { class: 'sups' }, sup) : null,
  h('div', { class: 'stats' }, stat(counts.claims, 'CLAIMS'), stat(counts.corroborated, 'CORROBORATED'), stat(counts.conflicts, 'CONFLICTS'), stat(report.sources.length, 'SOURCES')));
}

export function FindingsPanel(m, ctx) {
  const { ix, plan, report } = m;
  const b = plan.findings.block;
  if (plan.findings.failed) return unavailable('findings', 'FINDINGS', b);
  const size = ctx.area === 'small' && ctx.tier !== 'xl' ? 2 : pageSizeFor(ctx.tier, 'findings');
  const pg = paginate(b.findings, size, ctx.page('findings'));
  const cards = pg.items.map((f, i) => {
    const claim = ix.claims.get(f.claimIds[0]);
    return h('article', { class: 'fcard', 'data-support': claim ? claim.support : 'single_source' },
      h('div', { class: 'fmeta mono' }, h('span', { class: 'fidx' }, pad2(pg.start + i + 1)), chip('src', `${citedCount(ix, f.claimIds)} SRC`), supportChip(claim ? claim.support : 'single_source')),
      clampText('h3', 'disp fhead', f.headline, 1), clampText('p', 'copy fclaim', claim ? claim.text : ''));
  });
  const grid = h('div', { class: size > 3 && ctx.area !== 'small' ? 'fgrid roomy' : 'fgrid' }, cards);
  setVar(grid, '--cols', size <= 3 ? size : 2);
  setVar(grid, '--rows', size <= 3 ? 1 : Math.ceil(size / 2));
  return shell('findings', { kicker: `KEY FINDINGS // ${b.findings.length}`, idx: 'P02', label: b.title || 'Key findings', foot: `${report.claims.length} CLAIMS` }, grid, pager('findings', pg));
}

/** Drop leading words every subject shares ("Helio-Cell 7 S" -> "S"), so narrow columns stay distinguishable. */
export function splitSubjects(subjects) {
  const words = subjects.map((s) => s.split(' '));
  let n = 0;
  while (subjects.length > 1 && words.every((w) => w.length > n + 1 && w[n] === words[0][n])) n += 1;
  return { prefix: words[0] ? words[0].slice(0, n).join(' ') : '', short: words.map((w) => w.slice(n).join(' ')) };
}

export function ComparisonPanel(m, ctx) {
  const { plan, ix } = m;
  const b = plan.comparison.block;
  if (plan.comparison.failed) return unavailable('comparison', 'COMPARISON', b);
  const size = pageSizeFor(ctx.tier, 'comparison');
  const pg = paginate(b.rows, size, ctx.page('comparison'));
  const { prefix, short } = splitSubjects(b.subjects);
  const head = h('tr', { class: 'cmp-row cmp-head mono', role: 'row' }, h('th', { class: 'cmp-a', role: 'columnheader' }, 'ATTRIBUTE'), short.map((s) => h('th', { role: 'columnheader' }, clampText('span', 'cmp-h', s, 1))));
  const rows = pg.items.map((r) => h('tr', { class: 'cmp-row', role: 'row' }, h('th', { class: 'cmp-a mono dim', role: 'rowheader' }, clampText('span', 'cmp-al', r.attribute, 2)),
    r.cells.map((c) => {
      if (!c) return h('td', { class: 'cmp-c nodata mono', role: 'cell' }, 'NO DATA');
      const sup = ix.claims.get(c.claimId)?.support;
      const mark = sup === 'conflicted' ? h('i', { class: 'tick warn', title: 'Sources disagree' }, '!') : sup === 'corroborated' ? h('i', { class: 'tick ok', title: 'Corroborated' }, '✓') : null;
      return h('td', { class: sup === 'conflicted' ? 'cmp-c conflicted' : 'cmp-c', role: 'cell' }, mark, clampText('span', 'copy cmp-t', c.text, 3));
    })));
  const tbody = h('tbody', { class: 'cmp-rows', role: 'rowgroup' }, rows);
  const table = h('table', { class: 'cmp', role: 'table' }, h('thead', { role: 'rowgroup' }, head), tbody);
  setVar(table, '--cols', b.subjects.length);
  setVar(tbody, '--rows', size);
  return shell('comparison', { kicker: prefix ? `COMPARE // ${prefix}` : `COMPARE // ${b.subjects.length} x ${b.rows.length}`, idx: 'P03', label: b.title || 'Comparison', foot: `${b.rows.length} ATTRIBUTES`, foot2: '✓ CORROBORATED  ! DISAGREE' },
  table, pager('comparison', pg));
}

const fmtY = (y) => (Math.abs(y) >= 1000 ? y.toLocaleString('en-GB') : String(Math.round(y * 100) / 100));

function barSvg(pts) {
  const max = Math.max(...pts.map((p) => p.y), 0);
  const hi = pts.findIndex((p) => p.y === max);
  const w = 100 / pts.length;
  const rects = pts.map((p, i) => {
    const hh = max > 0 ? (Math.max(0, p.y) / max) * 92 : 0;
    return h('rect', { class: i === hi ? 'bar hi' : 'bar', x: i * w + w * 0.2, y: 100 - hh, width: w * 0.6, height: hh });
  });
  return h('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'csvg', focusable: 'false' }, rects, h('line', { class: 'base', x1: 0, x2: 100, y1: 99.5, y2: 99.5 }));
}

function lineSvg(pts) {
  const ys = pts.map((p) => p.y);
  const lo = Math.min(...ys);
  const span = Math.max(...ys) - lo || 1;
  const xy = pts.map((p, i) => [pts.length === 1 ? 50 : (i / (pts.length - 1)) * 100, 92 - ((p.y - lo) / span) * 80]);
  return { xy, svg: h('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'csvg', focusable: 'false' },
    h('line', { class: 'base', x1: 0, x2: 100, y1: 99.5, y2: 99.5 }), h('polyline', { class: 'line', fill: 'none', points: xy.map(([x, y]) => `${x},${y}`).join(' ') })) };
}

/** A chart is drawn only from points whose number is cited by a claim with a known source. */
export function ChartPanel(id, m) {
  const { plan, ix } = m;
  const b = plan[id].block;
  if (plan[id].failed) return unavailable(id, 'CHART', b);
  const pts = sourcedPoints(b, ix);
  const val = (p) => ix.numbers.get(p.numberId)?.display || `${fmtY(p.y)}${b.unit && b.unit !== 'GBP' ? ` ${b.unit}` : ''}`;
  const src = new Set(pts.flatMap((p) => ix.claims.get(ix.numbers.get(p.numberId).claimId).sourceIds.filter((s) => ix.sources.has(s)))).size;
  const o = { kicker: `${b.chartKind === 'line' ? 'TREND' : 'FIGURE'} // ${(b.unit || 'VALUE').toUpperCase()}`, idx: id === 'chartA' ? 'P05' : 'P06', label: b.title || 'Chart',
    foot: `${pts.length} SOURCED ${pts.length === 1 ? 'POINT' : 'POINTS'}`, foot2: `SOURCES ${src}` };
  const aria = `${b.title}: ${pts.map((p) => `${p.x} ${val(p)}`).join(', ')}`;
  const cols = (cls, f) => { const row = h('div', { class: `crow mono ${cls}` }, pts.map((p) => clampText('span', 'cl', f(p), 1))); setVar(row, '--n', pts.length); return row; };
  const title = clampText('p', 'disp ctitle', b.title, 1);
  if (b.chartKind === 'line') {
    const { xy, svg } = lineSvg(pts);
    const dot = h('i', { class: 'enddot', 'aria-hidden': 'true' });
    setVar(dot, '--dx', xy[xy.length - 1][0]); setVar(dot, '--dy', xy[xy.length - 1][1]);
    const cap = h('div', { class: 'lcap mono' }, h('span', null, `${pts[0].x} ${val(pts[0])}`), h('span', { class: 'hi' }, `${pts[pts.length - 1].x} ${val(pts[pts.length - 1])}`));
    return shell(id, o, title, h('div', { class: 'chart line-chart', role: 'img', 'aria-label': aria }, h('div', { class: 'plot' }, svg, dot), cap));
  }
  return shell(id, o, title, h('div', { class: 'chart bar-chart', role: 'img', 'aria-label': aria }, cols('vals', val), h('div', { class: 'plot' }, barSvg(pts)), cols('xs dim', (p) => p.x)));
}

export function ConflictPanel(m, ctx) {
  const { report, ix, plan } = m;
  const items = report.conflicts;
  const pg = paginate(items, 1, ctx.page('conflict'));
  const k = pg.items[0];
  const lim = plan.conflict.block ? plan.conflict.block.items.map((i) => i.text).filter(Boolean) : [];
  const note = (label, t, cls = '') => (t ? h('div', { class: `cnote ${cls}` }, h('span', { class: 'mono cv-l' }, label), clampText('p', 'copy cn-t', t, 2)) : null);
  const side = (t, i) => h('div', { class: 'cval' }, h('span', { class: 'mono cv-l' }, `POSITION ${i ? 'B' : 'A'}`), clampText('p', 'copy cv-t', t || 'NO DATA'));
  const body = k ? [h('div', { class: 'chead' }, clampText('h3', 'disp c-sub', k.subject, 1), chip('res', h('i', { class: 'glyph', 'aria-hidden': 'true' }, RESOLUTION[k.resolution][0]), ` ${RESOLUTION[k.resolution][1]}`)),
    h('div', { class: 'cpair' }, side(texts(ix, k.claimIds.slice(0, 1))[0], 0), side(texts(ix, k.claimIds.slice(1, 2))[0], 1)), note('STILL UNKNOWN', k.note), note('LIMIT', lim[0], 'lim'), pager('conflict', pg)]
    : [h('div', { class: 'chead' }, h('span', { class: 'disp c-sub' }, 'NO CONFLICTS')), note('LIMIT', lim[0], 'lim')];
  return shell('conflict', { kicker: `CONFLICTS & UNCERTAINTY // ${items.length}`, idx: 'P04', label: 'Conflicts and uncertainty', cls: 'amber', foot: k ? 'AMBER = SOURCES DISAGREE' : 'NO SOURCE DISAGREEMENT', foot2: lim.length ? `${lim.length} LIMIT` : '' }, ...body);
}

export function RecommendationPanel(m) {
  const { ix, plan } = m;
  const b = plan.recommendation.block;
  if (plan.recommendation.failed) return unavailable('recommendation', 'RECOMMENDATION', b);
  const caveats = texts(ix, b.caveatClaimIds).slice(0, 2);
  const cav = caveats.length ? h('div', { class: 'cavs' }, h('span', { class: 'mono cv-l' }, 'CAVEATS'), caveats.map((t) => clampText('p', 'copy cav', t, 2))) : null;
  return shell('recommendation', { kicker: 'RECOMMENDATION', idx: 'P05', label: b.title || 'Recommendation', cls: 'rec', foot: `SOURCES ${citedCount(ix, b.claimIds)}`, foot2: caveats.length ? `${caveats.length} CAVEAT` : '' },
    clampText('p', 'disp rec-t', texts(ix, b.claimIds)[0] || ''), cav);
}

const TIERS = [['primary', '◆ PRIMARY'], ['authoritative', '▲ AUTHORITATIVE'], ['secondary', '● SECONDARY'], ['unclassified', '○ UNCLASSIFIED']];

export function DigestPanel(m) {
  const { report } = m;
  const n = report.sources.length;
  const tier = (key, label) => h('div', { class: 'dg-t' }, h('span', { class: 'disp dg-n' }, String(report.sources.filter((s) => s.tier === key).length)), h('span', { class: 'mono dg-l dim' }, label));
  return shell('digest', { kicker: 'SOURCES DIGEST', idx: 'P07', label: 'Sources digest', foot: n ? 'OPEN THE DRAWER FOR EACH SOURCE' : 'NOTHING TO OPEN', foot2: '' },
    h('div', { class: 'dg-top' }, h('span', { class: 'disp f-fig' }, show(n)), clampText('span', 'mono dg-note dim', n ? 'SOURCES BEHIND THE REPORT' : '0 SOURCES · NOTHING CITED', 1)),
    h('div', { class: 'dg-tiers' }, TIERS.map(([k, l]) => tier(k, l))),
    h('button', { type: 'button', class: 'obtn', 'data-act': 'drawer', disabled: n === 0 }, 'OPEN SOURCES'));
}

export const PANEL_RENDERERS = {
  summary: SummaryPanel, findings: FindingsPanel, comparison: ComparisonPanel, chartA: (m, c) => ChartPanel('chartA', m, c), chartB: (m, c) => ChartPanel('chartB', m, c),
  conflict: ConflictPanel, recommendation: RecommendationPanel, digest: DigestPanel,
};
