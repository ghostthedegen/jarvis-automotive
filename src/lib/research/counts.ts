import type { ReportCounts, ResearchReport } from './types'

/**
 * What a report amounts to, counted from the report itself. Every number the
 * card shows and JARVIS says comes from here. The bridge's twin is
 * bridge/research/counts.mjs; contract.test.ts keeps them agreeing.
 */
export function deriveCounts(report: ResearchReport): ReportCounts {
  const known = new Set(report.sources.map((s) => s.id))
  const byId = new Map(report.claims.map((c) => [c.id, c]))
  const cited = new Set<string>()
  for (const c of report.claims) for (const id of c.sourceIds) cited.add(id)
  let findings = 0
  for (const b of report.blocks) {
    if (b.kind !== 'findings' || b.status !== 'ready') continue
    for (const f of b.findings) {
      const ok = f.claimIds.some((id) => {
        const c = byId.get(id)
        return !!c && c.kind === 'fact' && c.sourceIds.some((s) => known.has(s))
      })
      if (ok) findings += 1
    }
  }
  const counted = report.blocks.filter((b) => b.status !== 'skipped')
  return {
    sources: [...cited].filter((id) => known.has(id)).length,
    findings,
    blocksReady: counted.filter((b) => b.status === 'ready').length,
    blocksTotal: counted.length,
    claims: report.claims.length,
    corroborated: report.claims.filter((c) => c.support === 'corroborated').length,
    conflicts: report.conflicts.length,
  }
}

/** A count for the screen: a dash while it is unknown, never an estimate. */
export const show = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : String(n))

/** m:ss, from the bridge's own elapsed milliseconds. */
export const formatElapsed = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
