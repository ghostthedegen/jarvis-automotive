// Pure layout: which pages the overlay has and which 12 x 6 grid cells each panel takes.
// areas = { panelId: { c: [first, last], r: [first, last] } }, 1-based and inclusive.
const CONTENT = ['summary', 'findings', 'comparison', 'chartA', 'chartB', 'recommendation', 'conflict'];
/** Entrance order of the panels (index drives the stagger). */
export const ENTRY_ORDER = ['summary', 'recommendation', 'findings', 'conflict', 'comparison', 'chartA', 'chartB', 'digest'];
export const entryIndex = (id) => Math.min(6, ENTRY_ORDER.indexOf(id));
export const areaSize = (a) => (a.c[1] - a.c[0] + 1) * (a.r[1] - a.r[0] + 1);

/** Stack panels in one column span; rows 1-6 are shared by weight. */
function column(ids, weights, c) {
  const w = ids.map((_, i) => weights[i] ?? 1);
  const total = w.reduce((a, b) => a + b, 0);
  const out = {};
  let acc = 0;
  ids.forEach((id, i) => {
    const start = Math.round((6 * acc) / total) + 1;
    acc += w[i];
    out[id] = { c, r: [start, Math.round((6 * acc) / total)] };
  });
  return out;
}

/** Left column c1-7 and right column c8-12; an empty side hands its width to the other. */
function twoCol(left, lw, right, rw) {
  if (!left.length && !right.length) return null;
  if (!right.length) return column(left, lw, [1, 12]);
  if (!left.length) return column(right, rw, [1, 12]);
  const edge = right.length === 1 && left.length > 1 ? 8 : 7; // a lone right panel gives the stacked left column more width
  return { ...column(left, lw, [1, edge]), ...column(right, rw, [edge + 1, 12]) };
}

function minimal(content) {
  if (content.length === 0) return [{ id: 'overview', label: 'OVERVIEW', areas: { digest: { c: [3, 10], r: [1, 6] } } }];
  const main = content[0];
  const side = content[1] || 'digest';
  return [{ id: 'overview', label: 'OVERVIEW', areas: { [main]: { c: [1, 8], r: [1, 6] }, [side]: { c: [9, 12], r: [1, 6] } } }];
}

/** pagesFor(plan, tier) -> [{ id, label, areas }]. `plan` is panelBlocks(report). */
export function pagesFor(plan, tier) {
  const has = (id) => !!plan[id];
  const content = CONTENT.filter(has);
  if (content.length < 3) return minimal(content);
  const charts = ['chartA', 'chartB'].filter(has);
  const left = has('comparison') ? ['comparison'] : charts.slice(0, 1);
  const rest = has('comparison') ? charts : charts.slice(1);
  const pages = [];
  const add = (id, label, areas) => { if (areas) pages.push({ id, label, areas }); };
  const evidence = twoCol([...left, tier === 'xl' && rest[1] ? rest[1] : 'digest'], [1, 1], rest[0] ? [rest[0]] : [], [1]);
  if (tier === 'xl') {
    add('overview', 'OVERVIEW', twoCol(['summary', 'findings'].filter(has), [1, 1], ['recommendation', 'conflict'].filter(has), [1, 2]));
    if (left.length || rest.length) add('evidence', 'EVIDENCE', evidence);
    return pages;
  }
  add('summary', 'SUMMARY', twoCol(['summary', 'findings'].filter(has), [1, 1], ['recommendation', 'conflict'].filter(has), [1, 2]));
  add('findings', 'FINDINGS', has('findings') ? { findings: { c: [1, 12], r: [1, 6] } } : null);
  if (left.length || rest.length) add('evidence', 'EVIDENCE', evidence);
  return pages;
}

export const panelIds = (pages) => pages.flatMap((p) => Object.keys(p.areas));
export const pageOf = (pages, panelId) => Math.max(0, pages.findIndex((p) => panelId in p.areas));
export const dominantOf = (areas) => Object.keys(areas).reduce((best, id) => (best === null || areaSize(areas[id]) > areaSize(areas[best]) ? id : best), null);
