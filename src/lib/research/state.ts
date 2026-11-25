import type { Progress, ResearchReport } from './types'

/**
 * Where a research request is, as far as the screen is concerned. A pure
 * reducer: the store (researchStore.ts) only holds it. Memory only: nothing
 * here is ever written to storage.
 *
 *   idle -> starting -> researching -> ready_prompt -> presenting <-> closed
 *                         |                |  \-> declined -/            (report kept; pin keeps a chip)
 *                         \-> failed | cancelled   (Dismiss -> idle)
 */

export type Flow = 'idle' | 'starting' | 'researching' | 'ready_prompt' | 'declined' | 'presenting' | 'closed' | 'failed' | 'cancelled'

export type ResearchState = {
  flow: Flow
  reqId: string | null
  jobId: string | null
  topic: string | null
  progress: Progress | null
  report: ResearchReport | null
  /** A fixed code (ErrCode or RejectCode) when something failed, else null. */
  errorCode: string | null
  degraded: boolean
  workspaceOpen: boolean
  pinned: boolean
  expanded: boolean
  walking: boolean
  /** The panel being narrated (a block id), highlighted. */
  activePanel: string | null
  sourcesOpen: boolean
  /** The source the drawer is pointing at, if any. */
  focusSource: string | null
  /** A section being retried (a block or subtopic id). */
  retrying: string | null
  /** The bridge said "ready" and the report has been asked for. */
  awaitingReport: boolean
}

export const INITIAL: ResearchState = {
  flow: 'idle', reqId: null, jobId: null, topic: null, progress: null, report: null, errorCode: null, degraded: false,
  workspaceOpen: false, pinned: false, expanded: false, walking: false, activePanel: null, sourcesOpen: false, focusSource: null,
  retrying: null, awaitingReport: false,
}

export type ResearchEvent =
  | { t: 'start'; reqId: string; topic: string }
  | { t: 'created'; reqId: string; jobId: string }
  | { t: 'rejected'; reqId: string; code: string }
  | { t: 'progress'; p: Progress }
  | { t: 'done'; jobId: string; status: 'ready' | 'failed' | 'cancelled'; code?: string; degraded: boolean }
  | { t: 'report'; report: ResearchReport }
  | { t: 'error'; code: string; jobId?: string }
  | { t: 'present' }
  | { t: 'decline' }
  | { t: 'close' }
  | { t: 'pin'; on: boolean }
  | { t: 'expand'; on: boolean }
  | { t: 'walk'; on: boolean }
  | { t: 'active'; id: string | null }
  | { t: 'sources'; on: boolean; focus?: string | null }
  | { t: 'retry'; sectionId: string }
  | { t: 'cancel_local' }
  | { t: 'finish_compact' }
  | { t: 'dismiss' }

const running = (f: Flow) => f === 'starting' || f === 'researching'
const mine = (s: ResearchState, jobId: string) => s.jobId === jobId || (s.jobId === null && s.flow === 'idle')

/** The panel-level view state that goes away when the workspace closes. */
const CALM = { walking: false, activePanel: null, sourcesOpen: false, focusSource: null, expanded: false }

export function reduce(s: ResearchState, e: ResearchEvent): ResearchState {
  switch (e.t) {
    case 'start':
      return running(s.flow) ? s : { ...INITIAL, flow: 'starting', reqId: e.reqId, topic: e.topic }
    case 'created':
      return s.flow === 'starting' && s.reqId === e.reqId ? { ...s, flow: 'researching', jobId: e.jobId } : s
    case 'rejected':
      return s.flow === 'starting' && s.reqId === e.reqId ? { ...s, flow: 'failed', errorCode: e.code } : s
    case 'progress':
      if (s.flow === 'cancelled') return s
      // A job found after a reload is adopted; a stranger's is ignored.
      if (!mine(s, e.p.jobId)) return s
      if (s.flow === 'idle') return { ...INITIAL, flow: 'researching', jobId: e.p.jobId, progress: e.p }
      if (s.progress && e.p.seq < s.progress.seq && s.progress.jobId === e.p.jobId) return s
      return { ...s, progress: e.p }
    case 'done': {
      if (s.flow === 'cancelled') return s
      if (!mine(s, e.jobId)) return s
      const base = s.flow === 'idle' ? { ...INITIAL, jobId: e.jobId } : s
      if (e.status === 'ready') {
        // An unknown finished job (from another window or a reload) is adopted: its report is wanted.
        const flow = base.flow === 'idle' || running(base.flow) ? 'researching' : base.flow
        return { ...base, flow, jobId: e.jobId, degraded: e.degraded, awaitingReport: true }
      }
      if (s.flow === 'idle') return s
      // A retry that ends the whole job leaves the workspace as it was and says why.
      if (s.report && !running(s.flow)) return { ...s, retrying: null, awaitingReport: false, errorCode: e.status === 'failed' ? e.code ?? 'internal' : s.errorCode }
      if (e.status === 'cancelled') return { ...base, flow: 'cancelled', errorCode: null, progress: null, awaitingReport: false, retrying: null }
      return { ...base, flow: 'failed', errorCode: e.code ?? 'internal', awaitingReport: false, retrying: null, degraded: e.degraded }
    }
    case 'report':
      if (s.flow === 'cancelled') return s
      if (s.jobId !== e.report.jobId) return s
      if (running(s.flow)) return { ...s, flow: 'ready_prompt', report: e.report, awaitingReport: false, retrying: null, progress: null, degraded: e.report.degraded, topic: s.topic ?? e.report.topic }
      if (s.flow === 'idle') return s
      return { ...s, report: e.report, awaitingReport: false, retrying: null, degraded: e.report.degraded }
    case 'error':
      if (s.flow === 'cancelled') return s
      if (e.jobId && s.jobId && e.jobId !== s.jobId) return s
      if (e.code === 'unknown_job') return s.flow === 'idle' ? s : { ...INITIAL }
      return { ...s, retrying: null, errorCode: s.report ? s.errorCode : e.code, ...(s.flow === 'researching' && !s.report ? { flow: 'failed' as Flow } : {}) }
    case 'present':
      return s.report ? { ...s, flow: 'presenting', workspaceOpen: true, ...CALM } : s
    case 'decline':
      return s.flow === 'ready_prompt' ? { ...s, flow: 'declined' } : s
    case 'close':
      return s.workspaceOpen ? { ...s, flow: 'closed', workspaceOpen: false, ...CALM } : s
    case 'pin':
      return s.report ? { ...s, pinned: e.on } : s
    case 'expand':
      return s.workspaceOpen ? { ...s, expanded: e.on } : s
    case 'walk':
      return s.workspaceOpen ? { ...s, walking: e.on, activePanel: e.on ? s.activePanel : null } : s
    case 'active':
      return s.workspaceOpen ? { ...s, activePanel: e.id } : s
    case 'sources':
      return s.workspaceOpen ? { ...s, sourcesOpen: e.on, focusSource: e.on ? e.focus ?? s.focusSource : null } : s
    case 'retry':
      return s.report && !s.retrying ? { ...s, retrying: e.sectionId } : s
    case 'cancel_local':
      return running(s.flow) ? { ...s, flow: 'cancelled', progress: null } : s
    case 'finish_compact':
      return { ...INITIAL }
    case 'dismiss':
      return { ...INITIAL }
  }
}

/** A block of the open report that failed and can be tried again. */
export const failedSections = (s: ResearchState): string[] =>
  s.report
    ? [
        ...s.report.blocks.filter((b) => b.status === 'failed' && b.retryable).map((b) => b.id),
        ...s.report.subtopics.filter((t) => t.status === 'failed').map((t) => t.id),
      ]
    : []
