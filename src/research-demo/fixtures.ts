import { sampleReport } from '../lib/research/sample'
import type { Progress } from '../lib/research/types'

/**
 * Everything the demo shows is made up: "Zorblax-9 hover-bikes" do not exist,
 * and the sources are fictional `.example` hosts. Nothing is fetched.
 */

export const TOPIC = 'Zorblax-9 hover-bikes'
export const fullReport = () => sampleReport()
export const failedBlockReport = () => sampleReport({ failedComparison: true })
export const smallReport = () => sampleReport({ small: true })

const counts = (sourcesFound: number | null, sourcesCited: number | null, blocksReady: number | null, blocksTotal: number | null) => ({ sourcesFound, sourcesCited, blocksReady, blocksTotal })

/** One progress frame per real stage, with the counts the bridge would know at that point (a dash where it would not). */
export const STAGES: { label: string; progress: Omit<Progress, 'jobId' | 'at'> }[] = [
  { label: 'Planning', progress: { seq: 1, stage: 'planning', task: 'Planning the research', elapsedMs: 3_000, counts: counts(null, null, null, null) } },
  { label: 'Searching', progress: { seq: 2, stage: 'searching', task: 'Searching the web: Pricing', elapsedMs: 21_000, counts: counts(null, null, null, null) } },
  { label: 'Reading', progress: { seq: 3, stage: 'reading', task: 'Reading sources', elapsedMs: 47_000, counts: counts(6, null, null, null) } },
  { label: 'Cross-checking', progress: { seq: 4, stage: 'crosschecking', task: 'Cross-checking claims', elapsedMs: 84_000, counts: counts(9, null, null, null) } },
  { label: 'Building', progress: { seq: 5, stage: 'building', task: 'Building the workspace: Comparison', elapsedMs: 118_000, counts: counts(9, 5, 3, 10) } },
]
