// Pure wall layout: which windows exist and the grid cell of each (12 columns, up to 3 rows).
// Every window sits in its own cell, so overlap at rest is impossible. A missing window is never drawn with invented content.
export const ENTRY_ORDER = ['report', 'summary', 'findings', 'video', 'price', 'growth', 'preview', 'sources', 'recommendation'];
export const WALK_ORDER = ['report', 'summary', 'findings', 'price', 'growth', 'video', 'preview', 'sources', 'recommendation'];
const ROW1 = ['report', 'summary', 'findings'];
const ROW2 = ['video', 'price', 'growth'];
const ROW3 = ['sources', 'recommendation'];
const FR = [3.1, 2.7, 2.0];

/** Share columns [from, to] equally between ids; the remainder goes to the first ones. Returns {id: [a, b]}. */
export function splitCols(ids, from, to, weights = {}) {
  const total = to - from + 1;
  const w = ids.map((id) => weights[id] || 1);
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  const base = w.map((x) => Math.floor((total * x) / sum));
  let rest = total - base.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % ids.length, rest -= 1) base[i] += 1;
  const out = {};
  let at = from;
  ids.forEach((id, i) => { out[id] = [at, at + base[i] - 1]; at += base[i]; });
  return out;
}

/** Plan for the present window ids: { areas: {id: {c, r}}, rows: [fractions of the rows kept] }. */
export function wallPlan(present) {
  const has = (id) => present.includes(id);
  const r1 = ROW1.filter(has);
  const r2 = ROW2.filter(has);
  const r3 = ROW3.filter(has);
  const areas = {};
  if (present.length < 3 && present.length > 0) {
    const dom = has('summary') ? 'summary' : present[0];
    const cols = splitCols(present, 1, 12, { [dom]: 2 });
    present.forEach((id) => { areas[id] = { c: cols[id], r: [1, 1] }; });
    return { areas, rows: [1] };
  }
  const left = [r1, r2].filter((r) => r.length);
  const prev = has('preview');
  const region = prev ? [1, 9] : [1, 12];
  const rows = [];
  left.forEach((ids, i) => { Object.entries(splitCols(ids, region[0], region[1])).forEach(([id, c]) => { areas[id] = { c, r: [i + 1, i + 1] }; }); rows.push(FR[ROW1.includes(ids[0]) ? 0 : 1]); });
  if (prev) areas.preview = left.length ? { c: [10, 12], r: [1, Math.min(2, left.length)] } : { c: [1, 12], r: [1, 1] };
  if (prev && !left.length) rows.push(FR[0]);
  if (r3.length) {
    const n = Math.max(rows.length, 0) + 1;
    Object.entries(splitCols(r3, 1, 12)).forEach(([id, c]) => { areas[id] = { c, r: [n, n] }; });
    rows.push(FR[2]);
  }
  return { areas, rows };
}

/** Windows in entry order that are in a plan. */
export const orderOf = (plan) => ENTRY_ORDER.filter((id) => plan.areas[id]);
export const entryIndex = (id) => ENTRY_ORDER.indexOf(id);
