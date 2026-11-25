import type { Result, ReportBlock, SourcesBlock } from '../assistant/blocks'
import { deriveCounts } from './counts'
import type { Claim, ResearchReport } from './types'

/** The least a report needs for the workspace: otherwise the answer is short and goes on the ordinary stage. */
export const WORKSPACE_MIN = { findings: 3, sources: 3, blocks: 4 } as const

export type Presentation = 'workspace' | 'compact'

export function selectPresentation(report: ResearchReport): Presentation {
  const c = deriveCounts(report)
  return c.findings >= WORKSPACE_MIN.findings && c.sources >= WORKSPACE_MIN.sources && c.blocksReady >= WORKSPACE_MIN.blocks ? 'workspace' : 'compact'
}

const claimById = (report: ResearchReport, id: string): Claim | undefined => report.claims.find((c) => c.id === id)

/** The short answer: up to three facts, in the report's own words. */
export function compactClaims(report: ResearchReport): Claim[] {
  const summary = report.blocks.find((b) => b.kind === 'summary' && b.status === 'ready')
  const ids = summary?.kind === 'summary' ? summary.claimIds : []
  const picked = ids.map((id) => claimById(report, id)).filter((c): c is Claim => !!c)
  const pool = picked.length ? picked : report.claims.filter((c) => c.kind === 'fact')
  return pool.slice(0, 3)
}

let seq = 0

/**
 * A compact research answer as an ordinary result: a short report and its
 * sources, kept for this session only (never in the library: it holds what the
 * user asked about).
 */
export function compactResult(report: ResearchReport, requestId: string): Result {
  const claims = compactClaims(report)
  const id = `res-research-${Date.now().toString(36)}${(++seq).toString(36)}`
  const block: ReportBlock = {
    id: `${id}-report-0`,
    kind: 'report',
    title: report.title,
    summary: claims[0]?.text ?? '',
    findings: claims.slice(1).map((c) => c.text),
    recommendations: [],
    notes: report.blocks.flatMap((b) => (b.kind === 'limitations' && b.status === 'ready' ? b.items.map((i) => i.text) : [])),
  }
  const sources: SourcesBlock = {
    id: `${id}-sources-0`,
    kind: 'sources',
    sources: report.sources.map((s) => `${s.publisher}: ${s.title}`),
    note: '',
  }
  return {
    id,
    requestId,
    kind: 'report',
    title: report.title,
    createdAt: Date.now(),
    summary: claims.map((c) => c.text).join(' '),
    blocks: [block, sources],
    tags: { codes: [], vehicle: '' },
    sessionOnly: true,
    final: true,
  }
}
