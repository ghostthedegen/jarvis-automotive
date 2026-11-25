import type { ErrCode, ProgressCounts, RejectCode, ReportCounts, ResearchReport, Stage, Block } from './types'

/**
 * The research frames on the bridge socket. The client may send exactly these
 * six; the bridge answers with the frames below. Anything else is ignored.
 */
export const CLIENT_TYPES = [
  'research.create',
  'research.cancel',
  'research.retry',
  'research.get',
  'research.status',
  'research.dismiss',
] as const

export type ClientFrame =
  | { type: 'research.create'; reqId: string; topic: string }
  | { type: 'research.cancel'; jobId: string }
  | { type: 'research.retry'; jobId: string; sectionId: string }
  | { type: 'research.get'; jobId: string }
  | { type: 'research.status' }
  | { type: 'research.dismiss'; jobId: string }

export type BridgeFrame =
  | { type: 'research.created'; reqId: string; jobId: string }
  | { type: 'research.rejected'; reqId: string; code: RejectCode }
  | { type: 'research.progress'; jobId: string; seq: number; stage: Stage; task: string; elapsedMs: number; counts: ProgressCounts; at: number }
  | { type: 'research.done'; jobId: string; status: 'ready' | 'failed' | 'cancelled'; code?: ErrCode; counts: ReportCounts | null; degraded: boolean }
  | { type: 'research.report'; jobId: string; report: ResearchReport }
  | { type: 'research.error'; jobId?: string; code: ErrCode | 'bad_request' | 'unknown_job' }

const STAGES = new Set(['queued', 'planning', 'searching', 'reading', 'crosschecking', 'building', 'ready', 'failed', 'cancelled'])
const BLOCKS = new Set(['summary', 'findings', 'comparison', 'numbers', 'chart', 'media', 'proscons', 'recommendation', 'limitations', 'notes'])
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const str = (x: unknown): x is string => typeof x === 'string'
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const countOrNull = (x: unknown) => x === null || (num(x) && x >= 0)

/** A report that has the shape the interface draws; blocks of a kind this build does not know are left out. */
export function parseReport(x: unknown): ResearchReport | null {
  if (!obj(x) || x.schema !== 1 || !str(x.jobId) || !str(x.title) || !str(x.topic)) return null
  for (const k of ['sources', 'claims', 'conflicts', 'numbers', 'blocks', 'subtopics'] as const) if (!Array.isArray(x[k])) return null
  const blocks = (x.blocks as unknown[]).filter((b): b is Block => obj(b) && str(b.kind) && BLOCKS.has(b.kind) && str(b.id) && str(b.status))
  return { ...(x as unknown as ResearchReport), blocks }
}

export function parseBridgeFrame(x: unknown): BridgeFrame | null {
  if (!obj(x) || !str(x.type) || !x.type.startsWith('research.')) return null
  switch (x.type) {
    case 'research.created':
      return str(x.reqId) && str(x.jobId) ? (x as BridgeFrame) : null
    case 'research.rejected':
      return str(x.reqId) && str(x.code) ? (x as BridgeFrame) : null
    case 'research.progress': {
      const c = x.counts
      const ok = str(x.jobId) && str(x.stage) && STAGES.has(x.stage) && str(x.task) && num(x.seq) && num(x.elapsedMs) && num(x.at)
      const counts = obj(c) && countOrNull(c.sourcesFound) && countOrNull(c.sourcesCited) && countOrNull(c.blocksReady) && countOrNull(c.blocksTotal)
      return ok && counts ? (x as BridgeFrame) : null
    }
    case 'research.done':
      return str(x.jobId) && (x.status === 'ready' || x.status === 'failed' || x.status === 'cancelled') ? (x as BridgeFrame) : null
    case 'research.report': {
      const report = parseReport(x.report)
      return str(x.jobId) && report ? { type: 'research.report', jobId: x.jobId, report } : null
    }
    case 'research.error':
      return str(x.code) ? (x as BridgeFrame) : null
    default:
      return null
  }
}
