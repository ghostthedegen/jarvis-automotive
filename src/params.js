// URL parameter parsing (pure). Unknown values fall back and add an issue; nothing throws.
export const STATES = ['before', 'progress', 'ready', 'opening', 'panels', 'expanded', 'moved', 'minimised', 'strip-extras', 'video', 'closing', 'after'];
export const DATA_KINDS = ['default', 'long', 'sparse', 'noconflict', 'zero', 'one', 'many', 'hostile', 'failed', 'novideo', 'nopreview', 'nomarket'];
/** Panel ids accepted by ?win= (article = the report preview, chart = the first chart panel). */
export const WIN_IDS = ['summary', 'video', 'article', 'chart', 'findings', 'sources', 'recommendation', 'price', 'growth', 'conflicts'];
/** ?live=1 only: data=<platform>-<case> shows a real platform link (see the embed live fixtures) in the video panel. */
export const LIVE_DATA = ['youtube-ok', 'youtube-blocked', 'youtube-removed', 'youtube-invalid', 'youtube-reported', 'tiktok-ok', 'tiktok-removed', 'instagram-ok', 'instagram-unavailable', 'facebook-ok', 'facebook-unavailable', 'other-link'];
export const SOURCE_OVERRIDES = ['0', '1', '42', '500'];
/** Transient states have no settled picture; with freeze these are the default instants (ms). */
export const DEFAULT_T = { progress: 24000, opening: 900, closing: 70, video: 2400 };
export const DOCK_MODES = ['edge', '1', '0'];

const clip = (v) => String(v).replace(/[^\w .-]/g, '?').slice(0, 24);

function pick(v, list, def, key, issues) {
  if (v === null) return def;
  if (list.includes(v)) return v;
  issues.push(`${key}: unknown value "${clip(v)}"`);
  return def;
}

function parseT(raw, freeze, state, issues) {
  if (raw === null) return freeze && DEFAULT_T[state] !== undefined ? DEFAULT_T[state] : 'end';
  if (!freeze) { issues.push('t: ignored without freeze'); return 'end'; }
  if (raw === 'end') return 'end';
  if (/^\d{1,6}$/.test(raw)) return Number(raw);
  issues.push('t: invalid value');
  return 'end';
}

function parseInt1(raw, key, min, def, issues) {
  if (raw === null) return def;
  if (/^\d{1,6}$/.test(raw) && Number(raw) >= min) return Number(raw);
  issues.push(`${key}: invalid value`);
  return def;
}

export function parseParams(search) {
  const q = new URLSearchParams(search || '');
  const issues = [];
  const state = pick(q.get('state'), STATES, 'before', 'state', issues);
  const freeze = q.get('freeze') === '1';
  const live = q.get('live') === '1';
  const src = pick(q.get('sources'), SOURCE_OVERRIDES, null, 'sources', issues);
  return {
    state, freeze, t: parseT(q.get('t'), freeze, state, issues),
    live,
    data: pick(q.get('data'), live ? [...DATA_KINDS, ...LIVE_DATA] : DATA_KINDS, 'default', 'data', issues),
    sources: src === null ? null : Number(src),
    page: parseInt1(q.get('page'), 'page', 1, 1, issues),
    win: pick(q.get('win'), WIN_IDS, null, 'win', issues), // null: the state picks its own default
    dock: pick(q.get('dock'), DOCK_MODES, 'edge', 'dock', issues),
    motion: pick(q.get('motion'), ['reduce', 'full'], null, 'motion', issues),
    check: pick(q.get('check'), ['1', 'flow'], null, 'check', issues),
    debug: q.get('debug') === '1',
    auto: q.get('auto') === '1',
    issues,
  };
}
