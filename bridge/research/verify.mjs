/**
 * Turning a model's claims into report claims, and refusing the ones the
 * evidence does not carry. All checks are deterministic code; the model has no
 * say in whether a claim survives.
 */
import { cleanText } from './sanitise.mjs'
import { LIMITS } from './schema.mjs'

const NUMBER = /-?\d[\d,]*(?:\.\d+)?/g

/** Every number written in `text`, as a canonical string ("1,299" -> "1299", "42.0" -> "42"). */
export function numberTokens(text) {
  return (String(text).match(NUMBER) ?? []).map((t) => String(Number(t.replace(/,/g, '')))).filter((t) => t !== 'NaN')
}

const covers = (text, evidenceTexts) => {
  const have = new Set(evidenceTexts.flatMap(numberTokens))
  return numberTokens(text).every((t) => have.has(t))
}

const words = (text) => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const negated = (text) => /\b(?:not|no|never)\b|n['’]t\b/i.test(text)

const hostsOf = (sources, ids) => new Set(ids.map((id) => sources.get(id)?.host).filter(Boolean))

/**
 * @returns {{ claims, numbers, dropped, byRef }} claims carry `subject` and `attribute` for the engine's own use;
 * they are stripped before anything leaves the bridge (see publicClaim).
 */
export function buildClaims(raw, evidence) {
  const claims = []
  const byRef = new Map()
  let dropped = 0
  for (const c of raw.claims) {
    if (claims.length >= LIMITS.claims) break
    const text = cleanText(c.text, LIMITS.text)
    if (!text) {
      dropped += 1
      continue
    }
    const common = { text, asOf: c.asOf ? cleanText(c.asOf, 40) || null : null, subject: c.subject ? cleanText(c.subject, 120) : null, attribute: c.attribute ? cleanText(c.attribute, 80) : null }
    let made = null
    if (c.kind === 'fact') {
      const rows = [...new Set(c.evidenceIds)].map((id) => evidence.evidenceById(id)).filter(Boolean)
      // Semantic support is a model interpretation, checked only by these rules and shown with the excerpt.
      const supported = rows.filter((r) => {
        const quote = r.quote
        const tokens = new Set(words(quote))
        const subject = words(common.subject)
        return typeof quote === 'string' && quote.trim() && subject.length > 0 && covers(text, [quote]) &&
          subject.every((word) => tokens.has(word)) && negated(text) === negated(quote)
      })
      if (supported.length) {
        made = { ...common, kind: 'fact', sourceIds: [...new Set(supported.map((r) => r.sourceId))], basisClaimIds: [], quote: supported[0].quote, rows: supported }
      }
    } else {
      const basis = [...new Set(c.basisRefs)].map((r) => byRef.get(r)).filter(Boolean)
      if (basis.length && covers(text, basis.map((b) => b.text))) {
        made = { ...common, kind: 'inference', sourceIds: [], basisClaimIds: basis.map((b) => b.id), quote: null, rows: [] }
      }
    }
    if (!made) {
      dropped += 1
      continue
    }
    made.id = `c${claims.length + 1}`
    made.support = 'single_source'
    made.rawNumber = c.number
    claims.push(made)
    byRef.set(c.ref, made)
  }
  return { claims, dropped, byRef }
}

/** NumberFacts only from numbers that appear both in the claim and in the evidence it cites. */
export function buildNumbers(claims) {
  const out = []
  for (const c of claims) {
    const n = c.rawNumber
    if (!n || c.kind !== 'fact' || out.length >= LIMITS.numbers) continue
    const inClaim = numberTokens(c.text).includes(String(n.value))
    const unit = cleanText(n.unit, 24)
    // Require a value and its exact unit together in one cited passage.
    const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pair = unit && new RegExp('(-?\\d[\\d,]*(?:\\.\\d+)?)\\s*' + escaped + '(?![\\p{L}\\p{N}])', 'giu')
    const inEvidence = pair && c.rows.some((r) => [...r.text.matchAll(pair)].some((m) => numberTokens(m[1])[0] === String(n.value)))
    if (!inClaim || !inEvidence) continue
    out.push({
      id: `n${out.length + 1}`, label: cleanText(c.text, 120), subject: c.subject, value: n.value,
      unit, display: `${n.value} ${unit}`, claimId: c.id, asOf: c.asOf,
    })
  }
  return out
}

const key = (ids) => [...ids].sort().join('|')

/** Two claims about the same subject and quantity that differ by more than 5%, plus any the model proposed that name real claims. */
export function findConflicts(claims, numbers, proposed, byRef, sources) {
  const found = new Map()
  const groups = new Map()
  const attributes = new Map(claims.map((c) => [c.id, c.attribute]))
  for (const n of numbers) {
    const attribute = attributes.get(n.claimId)?.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!n.subject || !attribute) continue
    const k = JSON.stringify([n.subject.trim().toLowerCase(), attribute, n.unit])
    groups.set(k, [...(groups.get(k) ?? []), n])
  }
  for (const group of groups.values()) {
    const ids = new Set()
    for (const a of group) {
      for (const b of group) {
        if (a.claimId !== b.claimId && Math.abs(a.value - b.value) / Math.max(Math.abs(a.value), Math.abs(b.value)) > 0.05) {
          ids.add(a.claimId)
          ids.add(b.claimId)
        }
      }
    }
    if (ids.size >= 2) found.set(key(ids), { subject: group[0].subject, ids: [...ids], note: `Sources give different values for ${group[0].label} of ${group[0].subject}.` })
  }
  for (const p of proposed) {
    const ids = [...new Set(p.refs.map((r) => byRef.get(r)?.id).filter(Boolean))]
    if (ids.length >= 2 && !found.has(key(ids))) found.set(key(ids), { subject: cleanText(p.subject, 120), ids, note: cleanText(p.note, LIMITS.text) })
  }
  const byId = new Map(claims.map((c) => [c.id, c]))
  return [...found.values()].map((f, i) => ({ id: `x${i + 1}`, subject: f.subject, claimIds: f.ids, note: f.note, ...resolve(f.ids.map((id) => byId.get(id)), sources) }))
}

function resolve(claims, sources) {
  const primary = claims.filter((c) => c.sourceIds.some((s) => sources.get(s)?.tier === 'primary'))
  if (primary.length === 1 && claims.length > 1) return { resolution: 'preferred_primary', preferredClaimId: primary[0].id }
  const dated = claims.filter((c) => c.asOf)
  if (dated.length === claims.length) {
    const latest = [...dated].sort((a, b) => (a.asOf < b.asOf ? 1 : a.asOf > b.asOf ? -1 : 0))
    if (latest[0].asOf !== latest[1].asOf) return { resolution: 'preferred_newer', preferredClaimId: latest[0].id }
  }
  return { resolution: 'unresolved', preferredClaimId: null }
}

/** Support is code-computed: two distinct hosts corroborate; a conflict overrides. */
export function applySupport(claims, conflicts, sources) {
  const conflicted = new Set(conflicts.flatMap((c) => c.claimIds))
  const byId = new Map(claims.map((c) => [c.id, c]))
  for (const c of claims) {
    if (c.kind === 'fact') {
      c.support = conflicted.has(c.id) ? 'conflicted' : hostsOf(sources, c.sourceIds).size >= 2 ? 'corroborated' : 'single_source'
    } else {
      const ids = c.basisClaimIds.flatMap((b) => byId.get(b)?.sourceIds ?? [])
      c.support = hostsOf(sources, ids).size >= 2 ? 'corroborated' : 'single_source'
    }
  }
}

/** What leaves the bridge: the schema's fields and nothing the engine kept for itself. */
export const publicClaim = ({ id, text, kind, sourceIds, basisClaimIds, support, asOf, quote }) => ({ id, text, kind, sourceIds, basisClaimIds, support, asOf, quote })
