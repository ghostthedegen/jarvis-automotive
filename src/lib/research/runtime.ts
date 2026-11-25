import type { BridgeFrame } from './protocol'
import type { Created, ResearchClient } from './client'
import type { ResearchEvent, ResearchState } from './state'
import type { ResearchReport } from './types'

/**
 * Joins bridge frames to the research state, and tells the app (through
 * `hooks`) the moments worth speaking about. Knows nothing of the speaker,
 * the walker or the socket: the app and live.ts supply those.
 */

export type ResearchHooks = {
  /** The bridge accepted the job. */
  onCreated?: () => void
  /** Refused before or by the bridge; `code` is a fixed word. */
  onRejected?: (code: string) => void
  /** A report big enough for the workspace is in and waits to be presented. */
  onReady?: (report: ResearchReport) => void
  onFailed?: (code: string) => void
  onCancelled?: () => void
}

export type RuntimeDeps = {
  client: ResearchClient
  dispatch: (e: ResearchEvent) => void
  getState: () => ResearchState
  hooks: () => ResearchHooks
}

const running = (s: ResearchState) => s.flow === 'starting' || s.flow === 'researching'

export function createRuntime({ client, dispatch, getState, hooks }: RuntimeDeps) {
  const cancelledRequests = new Set<string>()
  const cancelledJobs = new Set<string>()
  function cancel(): void {
    const s = getState()
    if (s.reqId) cancelledRequests.add(s.reqId)
    if (s.jobId) { cancelledJobs.add(s.jobId); void client.cancel(s.jobId) }
    dispatch({ t: 'cancel_local' })
  }

  async function start(topic: string): Promise<Created> {
    const made = await client.create(topic, (reqId, vetted) => dispatch({ t: 'start', reqId, topic: vetted }))
    if (made.ok) return made
    // Refused here: nothing was sent. A send that failed has already put the card up; take it down with the same word.
    const s = getState()
    if (s.flow === 'starting') dispatch({ t: 'rejected', reqId: s.reqId ?? '', code: made.code })
    hooks().onRejected?.(made.code)
    return made
  }

  function handleFrame(frame: BridgeFrame): void {
    const before = getState()
    if (frame.type === 'research.created' && cancelledRequests.has(frame.reqId)) {
      cancelledRequests.delete(frame.reqId)
      cancelledJobs.add(frame.jobId)
      void client.cancel(frame.jobId)
      return
    }
    if ('jobId' in frame && frame.jobId && cancelledJobs.has(frame.jobId)) return
    if (frame.type === 'research.report' && cancelledJobs.has(frame.report.jobId)) return
    switch (frame.type) {
      case 'research.created':
        // Cancelled before the bridge had named the job: stop it now, or it would run with nobody listening.
        if (before.flow === 'cancelled' && before.reqId === frame.reqId) void client.cancel(frame.jobId)
        dispatch({ t: 'created', reqId: frame.reqId, jobId: frame.jobId })
        if (before.flow === 'starting' && before.reqId === frame.reqId) hooks().onCreated?.()
        return
      case 'research.rejected':
        dispatch({ t: 'rejected', reqId: frame.reqId, code: frame.code })
        if (before.flow === 'starting' && before.reqId === frame.reqId) hooks().onRejected?.(frame.code)
        return
      case 'research.progress':
        dispatch({
          t: 'progress',
          p: { jobId: frame.jobId, seq: frame.seq, stage: frame.stage, task: frame.task, elapsedMs: frame.elapsedMs, counts: frame.counts, at: frame.at },
        })
        return
      case 'research.done': {
        dispatch({ t: 'done', jobId: frame.jobId, status: frame.status, code: frame.code, degraded: frame.degraded })
        const after = getState()
        if (frame.status === 'ready' && after.awaitingReport && after.jobId === frame.jobId) void client.get(frame.jobId)
        else if (frame.status === 'failed' && running(before) && after.flow === 'failed') hooks().onFailed?.(frame.code ?? 'internal')
        else if (frame.status === 'cancelled' && running(before)) hooks().onCancelled?.()
        return
      }
      case 'research.report': {
        dispatch({ t: 'report', report: frame.report })
        const after = getState()
        if (!(running(before) && after.flow === 'ready_prompt')) return
        hooks().onReady?.(frame.report)
        return
      }
      case 'research.error':
        dispatch({ t: 'error', code: frame.code, jobId: frame.jobId })
        if (before.flow === 'researching' && getState().flow === 'failed') hooks().onFailed?.(frame.code)
        return
    }
  }

  return { start, cancel, handleFrame, reattach: () => void client.status() }
}

export type ResearchRuntime = ReturnType<typeof createRuntime>
