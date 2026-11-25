// The single sanitise-and-normalise module. Output is plain data; the UI only ever
// inserts it as Text nodes, so nothing here needs HTML escaping.
import { assetId } from './assets.js';
import { parseVideoUrl } from './embed/parse.js';

const STRIP = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFC]/g;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const BAD_IDS = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString']);
export const BLOCKED_URL = '[BLOCKED URL]';
export const LIMITS = { sources: 5000, claims: 2000, blocks: 40, refs: 40, sourceRefs: 600, rows: 30, points: 40, series: 4, subjects: 6, findings: 20 };
const TIERS = ['primary', 'authoritative', 'secondary', 'unclassified'];
const SUPPORT = ['corroborated', 'single_source', 'conflicted'];
const CLAIM_KIND = ['fact', 'inference'];
const STATUS = ['pending', 'ready', 'failed', 'skipped'];
const RESOLUTION = ['unresolved', 'preferred_primary', 'preferred_newer'];
const KINDS = ['summary', 'findings', 'comparison', 'numbers', 'chart', 'media', 'proscons', 'recommendation', 'limitations', 'notes'];

const arr = (x, max) => (Array.isArray(x) ? x.slice(0, max) : []);
const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const oneOf = (v, list, def) => (list.includes(v) ? v : def);
export const idOk = (id) => typeof id === 'string' && ID_RE.test(id) && !BAD_IDS.has(id);

export function cleanText(s, max = 200) {
  const raw = typeof s === 'string' ? s : typeof s === 'number' && Number.isFinite(s) ? String(s) : '';
  const v = raw.replace(/\s+/g, ' ').replace(STRIP, '').trim();
  const cps = Array.from(v);
  if (cps.length > max) return { text: cps.slice(0, max - 1).join('').trimEnd() + '…', truncated: true };
  return { text: v, truncated: false };
}

/** A URL as display text only: http(s) passes, everything else is a placeholder. */
export function safeUrlText(u) {
  try {
    const p = new URL(String(u));
    if (p.protocol === 'http:' || p.protocol === 'https:') return cleanText(p.href, 300).text;
  } catch { /* fall through */ }
  return BLOCKED_URL;
}

function hostOf(u, fallback) {
  try {
    const p = new URL(String(u));
    if ((p.protocol === 'http:' || p.protocol === 'https:') && p.hostname) return cleanText(p.hostname, 60).text;
  } catch { /* fall through */ }
  return fallback || 'unknown';
}

export function normalise(raw) {
  const issues = [];
  let truncated = 0;
  const T = (s, max) => { const r = cleanText(s, max); if (r.truncated) truncated += 1; return r.text; };
  const ids = (list, max = LIMITS.refs) => arr(list, max).filter(idOk);
  const root = obj(raw);
  const summaryIds = new Set();
  for (const b of arr(root.blocks, LIMITS.blocks)) if (obj(b).kind === 'summary') ids(obj(b).claimIds).forEach((i) => summaryIds.add(i));

  const mkId = (id, i, seen, prefix) => {
    let out = idOk(id) && !seen.has(id) ? id : `${prefix}-${i}`;
    while (seen.has(out)) out += '_';
    seen.add(out);
    return out;
  };

  const seenS = new Set();
  const sources = arr(root.sources, LIMITS.sources).map((s0, i) => {
    const s = obj(s0);
    const fallbackHost = T(s.host, 40);
    return {
      id: mkId(s.id, i, seenS, 'x'), url: safeUrlText(s.url), title: T(s.title, 240) || 'Untitled source', publisher: T(s.publisher, 80),
      host: hostOf(s.url, fallbackHost), accessedAt: T(s.accessedAt, 40), pageAge: s.pageAge == null ? null : T(s.pageAge, 40),
      tier: oneOf(s.tier, TIERS, 'unclassified'),
    };
  });
  const seenC = new Set();
  const claims = arr(root.claims, LIMITS.claims).map((c0, i) => {
    const c = obj(c0);
    const id = mkId(c.id, i, seenC, 'x');
    return {
      id, text: T(c.text, summaryIds.has(c.id) ? 600 : 400), kind: oneOf(c.kind, CLAIM_KIND, 'fact'), sourceIds: ids(c.sourceIds, LIMITS.sourceRefs),
      basisClaimIds: ids(c.basisClaimIds), support: oneOf(c.support, SUPPORT, 'single_source'),
      asOf: c.asOf == null ? null : T(c.asOf, 24), quote: c.quote == null ? null : T(c.quote, 200),
    };
  });
  const conflicts = arr(root.conflicts, 40).map((c0, i) => {
    const c = obj(c0);
    return { id: mkId(c.id, i, new Set(), 'x'), subject: T(c.subject, 120), claimIds: ids(c.claimIds), note: T(c.note, 300),
      resolution: oneOf(c.resolution, RESOLUTION, 'unresolved'), preferredClaimId: idOk(c.preferredClaimId) ? c.preferredClaimId : null };
  });
  const numbers = [];
  arr(root.numbers, 200).forEach((n0, i) => {
    const n = obj(n0);
    if (typeof n.value !== 'number' || !Number.isFinite(n.value)) { issues.push(`numbers[${i}]: non-finite value dropped`); return; }
    numbers.push({ id: mkId(n.id, i, new Set(numbers.map((x) => x.id)), 'x'), label: T(n.label, 60), subject: n.subject == null ? null : T(n.subject, 60),
      value: n.value, unit: T(n.unit, 16), display: T(n.display, 24) || String(n.value), claimId: idOk(n.claimId) ? n.claimId : '', asOf: n.asOf == null ? null : T(n.asOf, 24) });
  });
  const blocks = [];
  arr(root.blocks, LIMITS.blocks).forEach((b0, i) => {
    const b = obj(b0);
    if (!KINDS.includes(b.kind)) { issues.push(`blocks[${i}]: unknown kind dropped`); return; }
    const base = { id: mkId(b.id, i, new Set(blocks.map((x) => x.id)), 'b'), kind: b.kind, title: T(b.title, 80), status: oneOf(b.status, STATUS, 'skipped'),
      error: typeof b.error === 'string' ? T(b.error, 40) : null, retryable: b.retryable === true, skipReason: b.skipReason == null ? null : T(b.skipReason, 120) };
    blocks.push({ ...base, ...kindFields(b, ids, T, issues) });
  });
  if (truncated) issues.push(`${truncated} strings truncated`);
  const report = {
    schema: 1, jobId: T(root.jobId, 40), title: T(root.title, 120) || 'Untitled report', topic: T(root.topic, 160),
    createdAt: T(root.createdAt, 40), finishedAt: T(root.finishedAt, 40), degraded: root.degraded === true,
    sources, claims, conflicts, numbers, blocks, subtopics: [],
    media: cleanMedia(root.media, T), previews: arr(root.previews, 3).map((p) => cleanPreview(p, T)), market: cleanMarket(root.market, T),
    readMinutes: 1,
  };
  // Count readable prose across the report, including block headings and supplementary content.
  const proseKeys = new Set(['title', 'topic', 'text', 'headline', 'note', 'attribute', 'name', 'caption', 'quote', 'skipReason', 'excerptHeading', 'paragraphs', 'nav', 'breadcrumb', 'alt', 'heroAlt', 'publisher', 'host', 'pageAge', 'subject', 'subjects', 'label', 'display', 'unit', 'x', 'date', 'accessedAt', 'asOf']);
  const countWords = (value, key = '') => {
    if (typeof value === 'string') return proseKeys.has(key) ? value.trim().split(/\s+/).filter(Boolean).length : 0;
    if (Array.isArray(value)) return value.reduce((sum, item) => sum + countWords(item, key), 0);
    if (value && typeof value === 'object') return Object.entries(value).reduce((sum, [k, v]) => sum + countWords(v, k), 0);
    return 0;
  };
  report.readMinutes = Math.max(1, Math.ceil(countWords(report) / 220));
  return { report, issues };
}

function kindFields(b, ids, T, issues) {
  switch (b.kind) {
    case 'summary': case 'notes': return { claimIds: ids(b.claimIds) };
    case 'findings': return { findings: arr(b.findings, LIMITS.findings).map((f0, i) => { const f = obj(f0); return { id: idOk(f.id) ? f.id : `f-${i}`, headline: T(f.headline, 160), claimIds: ids(f.claimIds) }; }) };
    case 'comparison': {
      const subjects = arr(b.subjects, LIMITS.subjects).map((s) => T(s, 40));
      const rows = arr(b.rows, LIMITS.rows).map((r0) => { const r = obj(r0); return { attribute: T(r.attribute, 60),
        cells: subjects.map((_, j) => { const c = obj(arr(r.cells, LIMITS.subjects)[j]); return typeof c.text === 'string' ? { text: T(c.text, 160), claimId: idOk(c.claimId) ? c.claimId : '' } : null; }) }; });
      return { subjects, rows };
    }
    case 'numbers': return { numberIds: ids(b.numberIds) };
    case 'chart': return { chartKind: oneOf(b.chartKind, ['bar', 'line'], 'bar'), unit: T(b.unit, 16), series: arr(b.series, LIMITS.series).map((s0) => {
      const s = obj(s0); const points = [];
      arr(s.points, LIMITS.points).forEach((p0, k) => { const p = obj(p0);
        if (typeof p.y !== 'number' || !Number.isFinite(p.y)) { issues.push(`chart point ${k}: non-finite y dropped`); return; }
        points.push({ x: T(p.x, 24), y: p.y, numberId: idOk(p.numberId) ? p.numberId : '' }); });
      return { label: T(s.label, 40), points }; }) };
    case 'media': return { items: arr(b.items, 20).map((m0) => { const m = obj(m0); return { sourceId: idOk(m.sourceId) ? m.sourceId : '', caption: T(m.caption, 120) }; }) };
    case 'proscons': return { subjects: arr(b.subjects, LIMITS.subjects).map((s0) => { const s = obj(s0); return { name: T(s.name, 40), pros: ids(s.pros), cons: ids(s.cons) }; }) };
    case 'recommendation': return { claimIds: ids(b.claimIds), caveatClaimIds: ids(b.caveatClaimIds) };
    case 'limitations': return { items: arr(b.items, 20).map((i0) => { const i = obj(i0); return { code: T(i.code, 40), text: T(i.text, 200) }; }) };
    default: return {};
  }
}

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A date from an ISO string only, shown by a fixed formatter ("Nov 12, 2024"); anything else is "Date unknown". */
export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof iso === 'string' ? iso : '');
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) return 'Date unknown';
  return `${MON3[+m[2] - 1]} ${+m[3]}, ${m[1]}`;
}
const intIn = (v, lo, hi, def) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def);

const AVAILABILITY = ['ok', 'removed', 'private', 'restricted', 'unknown'];

/** media.video is a union: a local clip, or a platform link ({ url, title, creator, availability }). Anything else is dropped. */
function cleanVideo(v, T) {
  const sourceId = idOk(v.sourceId) ? v.sourceId : '';
  if (v.kind === 'embed' || (typeof v.url === 'string' && v.assetId === undefined)) {
    const p = parseVideoUrl(v.url, { video: true });
    if (!p) return null;
    const embed = p.platform !== 'other';
    return {
      kind: embed ? 'embed' : 'link', platform: p.platform, id: embed ? p.id : '', embedKind: embed ? p.embedKind : '', variant: p.variant || '',
      host: embed ? '' : p.host, plain: !!p.plain, url: p.canonicalUrl, title: T(v.title, 120), creator: T(v.creator, 60),
      durationMs: typeof v.durationMs === 'number' && Number.isFinite(v.durationMs) ? intIn(v.durationMs, 0, 36000000, 0) : null,
      availability: oneOf(v.availability, AVAILABILITY, 'unknown'), posterId: assetId(v.posterId), sourceId, captions: [],
    };
  }
  return {
    kind: 'local', assetId: assetId(v.assetId), posterId: assetId(v.posterId), title: T(v.title, 120), durationMs: intIn(v.durationMs, 1000, 600000, 6000), sourceId,
    captions: arr(v.captions, 40).map((c0) => { const c = obj(c0); return { fromMs: intIn(c.fromMs, 0, 600000, 0), toMs: intIn(c.toMs, 0, 600000, 0), text: T(c.text, 90) }; }).filter((c) => c.text && c.toMs > c.fromMs),
  };
}

function cleanMedia(m0, T) {
  const m = obj(m0);
  const hero = obj(m.hero);
  return { hero: m.hero ? { assetId: assetId(hero.assetId), alt: T(hero.alt, 100) } : null, video: m.video ? cleanVideo(obj(m.video), T) : null };
}

function cleanPreview(p0, T) {
  const p = obj(p0);
  return {
    sourceId: idOk(p.sourceId) ? p.sourceId : '', publisher: T(p.publisher, 40), nav: arr(p.nav, 4).map((n) => T(n, 24)).filter(Boolean),
    breadcrumb: arr(p.breadcrumb, 3).map((n) => T(n, 32)).filter(Boolean), title: T(p.title, 120), date: formatDate(p.dateIso), pages: intIn(p.pages, 1, 999, 1),
    heroId: assetId(p.heroId), heroAlt: T(p.heroAlt, 100), excerptHeading: T(p.excerptHeading, 40) || 'Executive Summary',
    paragraphs: arr(p.paragraphs, 6).map((x) => T(x, 400)).filter(Boolean),
  };
}

function cleanMarket(m0, T) {
  if (!m0 || typeof m0 !== 'object') return null;
  const m = obj(m0);
  const points = [];
  arr(m.points, 40).forEach((p0) => {
    const p = obj(p0);
    if (typeof p.y !== 'number' || !Number.isFinite(p.y) || points.length >= 12) return;
    points.push({ x: T(p.x, 12), y: p.y, numberId: idOk(p.numberId) ? p.numberId : '', label: T(p.label, 24) });
  });
  return { title: T(m.title, 80), unit: T(m.unit, 16), points };
}
