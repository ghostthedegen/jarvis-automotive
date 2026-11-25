/**
 * What a report amounts to, counted from the report itself. The interface has
 * a twin of this (src/lib/research/counts.ts) and a contract test keeps them
 * agreeing: every number JARVIS says or shows comes from here.
 */

const SKIPPED = 'skipped'

export function deriveCounts(report) {
  const claims = Array.isArray(report?.claims) ? report.claims : []
  const blocks = Array.isArray(report?.blocks) ? report.blocks : []
  const cited = new Set()
  for (const c of claims) for (const id of c.sourceIds ?? []) cited.add(id)
  const known = new Set((report?.sources ?? []).map((s) => s.id))
  const byId = new Map(claims.map((c) => [c.id, c]))
  let findings = 0
  for (const b of blocks) {
    if (b.kind !== 'findings' || b.status !== 'ready') continue
    for (const f of b.findings ?? []) {
      const ok = (f.claimIds ?? []).some((id) => {
        const c = byId.get(id)
        return c && c.kind === 'fact' && (c.sourceIds ?? []).some((s) => known.has(s))
      })
      if (ok) findings += 1
    }
  }
  const counted = blocks.filter((b) => b.status !== SKIPPED)
  return {
    sources: [...cited].filter((id) => known.has(id)).length,
    findings,
    blocksReady: counted.filter((b) => b.status === 'ready').length,
    blocksTotal: counted.length,
    claims: claims.length,
    corroborated: claims.filter((c) => c.support === 'corroborated').length,
    conflicts: Array.isArray(report?.conflicts) ? report.conflicts.length : 0,
  }
}
