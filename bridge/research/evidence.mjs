/**
 * The registry of what the search tool actually returned. A source exists
 * only because a result came back for it; a model can cite one by its evidence
 * id but can never create one, and never writes a URL.
 */
import { canonicalUrl, cleanText, hostOf, looksLikeInstructions, tierOf, safeHttpUrl } from './sanitise.mjs'

export function createEvidence({ now = () => new Date() } = {}) {
  /** canonical url -> source */
  const byUrl = new Map()
  /** [{ id, sourceId, text, subtopicId }] */
  let rows = []
  const suspicious = new Set()
  const subtopicOf = new Map() // source id -> Set of subtopic ids that found it
  let sourceSeq = 0
  let evidenceSeq = 0

  function register(result, subtopicId) {
    const canon = canonicalUrl(result?.url)
    if (!canon) return null
    if (looksLikeInstructions(result.title)) {
      suspicious.add(canon)
      return null
    }
    let source = byUrl.get(canon)
    if (!source) {
      const safe = safeHttpUrl(result.url)
      const host = hostOf(result.url)
      source = {
        id: `s${++sourceSeq}`,
        url: safe,
        title: cleanText(result.title, 200) || host,
        publisher: host,
        host,
        accessedAt: now().toISOString(),
        pageAge: result.pageAge ? cleanText(String(result.pageAge), 40) || null : null,
        tier: tierOf(host),
      }
      byUrl.set(canon, source)
    }
    if (!subtopicOf.has(source.id)) subtopicOf.set(source.id, new Set())
    subtopicOf.get(source.id).add(subtopicId)
    return { canon, source }
  }

  return {
    /** Records one search call. Evidence whose URL was not among that call's results is discarded. */
    addSearch(subtopicId, { results = [], evidence = [] }) {
      const seen = new Map()
      for (const r of results) {
        const reg = register(r, subtopicId)
        if (reg) seen.set(reg.canon, reg.source)
      }
      let added = 0
      for (const e of evidence) {
        const canon = canonicalUrl(e?.url)
        const source = canon ? seen.get(canon) : null
        const text = cleanText(e?.text, 300)
        if (!source || !text) continue
        if (looksLikeInstructions(text)) {
          suspicious.add(canon)
          continue
        }
        // Keep an exact substring of the search citation for display and verification.
        const quote = e.text.slice(0, 150)
        // eslint-disable-next-line no-control-regex -- reject invisible control and direction characters in verbatim excerpts
        if (/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060\ufeff]/.test(quote)) continue
        rows.push({ id: `e${++evidenceSeq}`, sourceId: source.id, text, quote, subtopicId })
        added += 1
      }
      return { found: seen.size, evidence: added }
    },
    /** Forget one subtopic's evidence (before a retry searches it again). Sources stay registered. */
    clearSubtopic(subtopicId) {
      rows = rows.filter((r) => r.subtopicId !== subtopicId)
    },
    sources: () => [...byUrl.values()],
    sourceById: (id) => [...byUrl.values()].find((s) => s.id === id) ?? null,
    evidence: () => rows.map((r) => ({ ...r })),
    evidenceById: (id) => rows.find((r) => r.id === id) ?? null,
    /** Sources with at least one usable piece of evidence. */
    verifiedSources: () => {
      const ids = new Set(rows.map((r) => r.sourceId))
      return [...byUrl.values()].filter((s) => ids.has(s.id))
    },
    foundCount: () => byUrl.size,
    suspiciousCount: () => suspicious.size,
    subtopicCount: (subtopicId) => [...subtopicOf.values()].filter((set) => set.has(subtopicId)).length,
  }
}
