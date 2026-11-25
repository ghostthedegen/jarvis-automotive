/**
 * Blocks of the report: which exist, how each is arranged from verified
 * claims, and what is said when one cannot be. A model arranges claim ids; it
 * never supplies a fact, a source or a number that is not already verified.
 */
import { cleanText } from './sanitise.mjs'
import { composeReply } from './schema.mjs'
import { ModelError } from './model.mjs'

export const BLOCK_ORDER = [
  ['summary', 'Summary'], ['findings', 'Key findings'], ['comparison', 'Comparison'], ['numbers', 'Numbers'], ['chart', 'Chart'],
  ['proscons', 'Pros and cons'], ['recommendation', 'Recommendation'], ['notes', 'Notes and inferences'], ['media', 'Sources at a glance'],
  ['limitations', 'Limitations'],
]
export const MODEL_BLOCKS = new Set(['summary', 'findings', 'comparison', 'proscons', 'recommendation', 'notes'])

/** Every block carries its body fields, empty until it is ready, so the shape never varies. */
const EMPTY = {
  summary: { claimIds: [] }, findings: { findings: [] }, comparison: { subjects: [], rows: [] }, numbers: { numberIds: [] },
  chart: { chartKind: 'bar', unit: '', series: [] }, media: { items: [] }, proscons: { subjects: [] },
  recommendation: { claimIds: [], caveatClaimIds: [] }, limitations: { items: [] }, notes: { claimIds: [] },
}
const blank = (id, kind, title) => ({ id, kind, title, ...EMPTY[kind], status: 'pending', error: null, retryable: false, skipReason: null })
const empty = (b) => ({ id: b.id, kind: b.kind, title: b.title, ...EMPTY[b.kind] })

export const newBlocks = () => BLOCK_ORDER.map(([kind, title], i) => blank(`b${i + 1}`, kind, title))

const skip = (b, reason) => ({ ...empty(b), status: 'skipped', skipReason: reason, error: null, retryable: false })
const ready = (b, body) => ({ ...b, ...body, status: 'ready', error: null, retryable: false, skipReason: null })
export const failedBlock = (b, code) => ({ ...empty(b), status: 'failed', error: code, retryable: code !== 'cancelled', skipReason: null })

/** What a model is shown of a claim. */
export const compact = (claims) => claims.map((c) => ({ id: c.id, text: c.text, kind: c.kind, support: c.support, subject: c.subject, attribute: c.attribute }))

function chartFrom(b, numbers, claims) {
  const byId = new Map(claims.map((c) => [c.id, c]))
  const groups = new Map()
  for (const n of numbers) {
    const attribute = byId.get(n.claimId)?.attribute?.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!attribute || !n.subject) continue
    const k = JSON.stringify([attribute, n.unit])
    const pts = groups.get(k) ?? new Map()
    if (!pts.has(n.subject ?? n.id)) pts.set(n.subject ?? n.id, n)
    groups.set(k, pts)
  }
  const best = [...groups.entries()].sort((a, c) => c[1].size - a[1].size)[0]
  if (!best || best[1].size < 3) return skip(b, 'no comparable numbers')
  const first = [...best[1].values()][0]
  const label = first.label
  const unit = first.unit
  const points = [...best[1].entries()].map(([x, n]) => ({ x: cleanText(x, 80), y: n.value, numberId: n.id }))
  return ready(b, { chartKind: 'bar', unit, series: [{ label: cleanText(label, 80), points }] })
}

/** The blocks nothing but the verified data decides. null means a model call is needed. */
export function derived(b, w) {
  const facts = w.claims.filter((c) => c.kind === 'fact')
  if (b.kind === 'numbers') return w.numbers.length ? ready(b, { numberIds: w.numbers.map((n) => n.id) }) : skip(b, 'no verified numbers')
  if (b.kind === 'chart') return chartFrom(b, w.numbers, w.claims)
  if (b.kind === 'media') {
    const cited = w.citedSources
    return cited.length ? ready(b, { items: cited.slice(0, 6).map((s) => ({ sourceId: s.id, caption: cleanText(s.title, 160) })) }) : skip(b, 'no sources')
  }
  if (b.kind === 'limitations') return w.limitations.length ? ready(b, { items: w.limitations }) : skip(b, 'nothing to report')
  if (b.kind === 'notes' && !w.claims.some((c) => c.kind === 'inference')) return skip(b, 'no inferences')
  if (b.kind === 'comparison' && new Set(w.numbers.map((n) => n.subject).filter(Boolean)).size < 2) return skip(b, 'no comparable data')
  if (b.kind === 'proscons' && facts.length < 2) return skip(b, 'too little evidence')
  if (!facts.length) return skip(b, 'no verified claims')
  return null
}

const keepIds = (ids, ok) => ids.filter((id) => ok.has(id))

/** Validate and resolve a model's arrangement of claim ids. Throws ModelError('malformed_reply'). */
export function resolveSpec(b, spec, w) {
  const { usage: _usage, ...reply } = spec
  const parsed = composeReply[b.kind].safeParse(reply)
  if (!parsed.success) throw new ModelError('malformed_reply')
  const d = parsed.data
  const byId = new Map(w.claims.map((c) => [c.id, c]))
  const all = new Set(byId.keys())
  const facts = new Set(w.claims.filter((c) => c.kind === 'fact').map((c) => c.id))
  const bad = () => {
    throw new ModelError('malformed_reply')
  }
  if (b.kind === 'summary') {
    const claimIds = keepIds(d.claimIds, facts)
    return claimIds.length ? ready(b, { claimIds }) : bad()
  }
  if (b.kind === 'findings') {
    const findings = d.findings
      .map((f, i) => {
        const claimIds = keepIds(f.claimIds, facts)
        return { id: `f${i + 1}`, headline: cleanText(byId.get(claimIds[0])?.text, 160), claimIds }
      })
      .filter((f) => f.headline && f.claimIds.length)
    return findings.length ? ready(b, { findings: findings.map((f, i) => ({ ...f, id: `f${i + 1}` })) }) : bad()
  }
  const same = (a, b) => !!a && !!b && a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')
  if (b.kind === 'comparison') {
    const subjects = d.subjects.map((s) => cleanText(s, 80))
    const rows = d.rows.map((r) => ({
      attribute: cleanText(r.attribute, 80),
      cells: subjects.map((_, i) => {
        const cell = r.cells[i]
        const claim = cell && byId.get(cell.claimId)
        if (!claim || !same(claim.subject, subjects[i]) || !same(claim.attribute, r.attribute)) return null
        const text = cleanText(claim.text, 160)
        return text ? { text, claimId: claim.id } : null
      }),
    })).filter((r) => r.attribute && r.cells.some(Boolean))
    return rows.length ? ready(b, { subjects, rows }) : bad()
  }
  if (b.kind === 'proscons') {
    const subjects = d.subjects
      .map((s) => ({ name: cleanText(s.name, 80), pros: keepIds(s.pros, all).filter((id) => same(byId.get(id)?.subject, s.name)), cons: keepIds(s.cons, all).filter((id) => same(byId.get(id)?.subject, s.name)) }))
      .filter((s) => s.name && (s.pros.length || s.cons.length))
    return subjects.length ? ready(b, { subjects }) : bad()
  }
  if (b.kind === 'recommendation') {
    const claimIds = keepIds(d.claimIds, all)
    return claimIds.length ? ready(b, { claimIds, caveatClaimIds: keepIds(d.caveatClaimIds, all) }) : bad()
  }
  const inferences = new Set(w.claims.filter((c) => c.kind === 'inference').map((c) => c.id))
  const claimIds = keepIds(d.claimIds, inferences)
  return claimIds.length ? ready(b, { claimIds }) : bad()
}
