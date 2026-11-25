/**
 * Research report types. The bridge's twin is bridge/research/schema.mjs
 * (zod); contract.test.ts keeps the two agreeing.
 */

export type Id = string
export type Stage = 'queued' | 'planning' | 'searching' | 'reading' | 'crosschecking' | 'building' | 'ready' | 'failed' | 'cancelled'
export type ErrCode =
  | 'disabled' | 'no_ai' | 'provider_unsupported' | 'offline' | 'provider_error' | 'rate_limited' | 'timeout'
  | 'no_sources' | 'malformed_reply' | 'budget_reached' | 'cancelled' | 'report_too_large' | 'internal' | 'bad_config'
export type RejectCode = 'disabled' | 'no_ai' | 'provider_unsupported' | 'bad_config' | 'offline' | 'busy' | 'rate_limited' | 'bad_topic' | 'private_topic' | 'bad_request'

export type Source = {
  id: Id
  url: string
  title: string
  publisher: string
  host: string
  accessedAt: string
  pageAge: string | null
  tier: 'primary' | 'authoritative' | 'secondary' | 'unclassified'
}

export type Claim = {
  id: Id
  text: string
  kind: 'fact' | 'inference'
  sourceIds: Id[]
  basisClaimIds: Id[]
  support: 'corroborated' | 'single_source' | 'conflicted'
  asOf: string | null
  quote: string | null
}

export type Conflict = {
  id: Id
  subject: string
  claimIds: Id[]
  note: string
  resolution: 'unresolved' | 'preferred_primary' | 'preferred_newer'
  preferredClaimId: Id | null
}

export type NumberFact = { id: Id; label: string; subject: string | null; value: number; unit: string; display: string; claimId: Id; asOf: string | null }

export type BlockStatus = 'pending' | 'ready' | 'failed' | 'skipped'
type Base = { id: Id; title: string; status: BlockStatus; error: ErrCode | null; retryable: boolean; skipReason: string | null }

export type SummaryBlock = Base & { kind: 'summary'; claimIds: Id[] }
export type FindingsBlock = Base & { kind: 'findings'; findings: { id: Id; headline: string; claimIds: Id[] }[] }
export type ComparisonBlock = Base & {
  kind: 'comparison'
  subjects: string[]
  rows: { attribute: string; cells: ({ text: string; claimId: Id } | null)[] }[]
}
export type NumbersBlock = Base & { kind: 'numbers'; numberIds: Id[] }
export type ChartBlock = Base & {
  kind: 'chart'
  chartKind: 'bar' | 'line'
  unit: string
  series: { label: string; points: { x: string; y: number; numberId: Id }[] }[]
}
export type MediaBlock = Base & { kind: 'media'; items: { sourceId: Id; caption: string }[] }
export type ProsConsBlock = Base & { kind: 'proscons'; subjects: { name: string; pros: Id[]; cons: Id[] }[] }
export type RecommendationBlock = Base & { kind: 'recommendation'; claimIds: Id[]; caveatClaimIds: Id[] }
export type LimitationsBlock = Base & { kind: 'limitations'; items: { code: string; text: string }[] }
export type NotesBlock = Base & { kind: 'notes'; claimIds: Id[] }

export type Block =
  | SummaryBlock | FindingsBlock | ComparisonBlock | NumbersBlock | ChartBlock | MediaBlock
  | ProsConsBlock | RecommendationBlock | LimitationsBlock | NotesBlock
export type BlockKind = Block['kind']

export type ResearchReport = {
  schema: 1
  jobId: string
  title: string
  topic: string
  createdAt: string
  finishedAt: string
  degraded: boolean
  sources: Source[]
  claims: Claim[]
  conflicts: Conflict[]
  numbers: NumberFact[]
  blocks: Block[]
  subtopics: { id: Id; title: string; status: 'ready' | 'failed'; sourceCount: number }[]
}

/** null means "not known yet": shown as a dash, never as zero. */
export type ProgressCounts = { sourcesFound: number | null; sourcesCited: number | null; blocksReady: number | null; blocksTotal: number | null }
export type ReportCounts = { sources: number; findings: number; blocksReady: number; blocksTotal: number; claims: number; corroborated: number; conflicts: number }

export type Progress = { jobId: string; seq: number; stage: Stage; task: string; elapsedMs: number; counts: ProgressCounts; at: number }
