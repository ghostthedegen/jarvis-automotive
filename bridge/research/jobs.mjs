/**
 * Research jobs: the state machine and the registry. Process-wide, not per
 * socket, so a reloaded window can find a job again. Memory only.
 */
import { randomUUID } from 'node:crypto'

export const RUNNING = ['queued', 'planning', 'searching', 'reading', 'crosschecking', 'building']
export const TERMINAL = ['ready', 'failed', 'cancelled']

export const TRANSITIONS = Object.freeze({
  queued: ['planning', 'failed', 'cancelled'],
  planning: ['searching', 'failed', 'cancelled'],
  searching: ['reading', 'crosschecking', 'failed', 'cancelled'],
  reading: ['crosschecking', 'failed', 'cancelled'],
  crosschecking: ['building', 'failed', 'cancelled'],
  building: ['ready', 'failed', 'cancelled'],
  // A retry re-opens a finished report: a failed block goes back to building,
  // a failed subtopic back to searching.
  ready: ['building', 'searching'],
  // Only when evidence exists (the failure was in building).
  failed: ['building'],
  cancelled: [],
})

export class Cancelled extends Error {
  constructor() {
    super('cancelled')
    this.name = 'Cancelled'
  }
}

/** Throws on an edge the table does not have. */
export function transition(from, to, { evidence = false } = {}) {
  if (!TRANSITIONS[from]?.includes(to)) throw new Error(`illegal research transition ${from} -> ${to}`)
  if (from === 'failed' && !evidence) throw new Error('illegal research transition failed -> building without evidence')
  return to
}

export const isRunning = (job) => RUNNING.includes(job.stage)

export function createJobs({
  now = Date.now,
  id = () => randomUUID(),
  maxPerHour = 6,
  maxRetained = 3,
  retainMs = 2 * 60 * 60 * 1000,
  onStage = () => {},
} = {}) {
  const jobs = new Map()
  let started = []

  function evict() {
    const cutoff = now() - retainMs
    for (const [key, j] of jobs) if (!isRunning(j) && (j.finishedAt ?? j.createdAt) < cutoff) jobs.delete(key)
    const kept = [...jobs.values()].filter((j) => !isRunning(j)).sort((a, b) => (a.touched ?? 0) - (b.touched ?? 0))
    while (kept.length > maxRetained) jobs.delete(kept.shift().id)
  }

  const api = {
    get: (jobId) => { evict(); return jobs.get(jobId) ?? null },
    all: () => { evict(); return [...jobs.values()] },
    running: () => [...jobs.values()].find(isRunning) ?? null,

    /** { ok:true, job } or { ok:false, code:'busy'|'rate_limited' }. */
    create(topic) {
      evict()
      if (api.running()) return { ok: false, code: 'busy' }
      started = started.filter((t) => t > now() - 3_600_000)
      if (started.length >= maxPerHour) return { ok: false, code: 'rate_limited' }
      started.push(now())
      const job = {
        id: id(), topic, stage: 'queued', task: 'queued', createdAt: now(), startedAt: now(), finishedAt: null, touched: now(),
        abort: new AbortController(), runId: 1, seq: 0, report: null, code: null, degraded: false,
        retries: {}, retrying: false, work: null,
        counts: { sourcesFound: null, sourcesCited: null, blocksReady: null, blocksTotal: null },
      }
      jobs.set(job.id, job)
      return { ok: true, job }
    },

    /** Throws Cancelled when this run is no longer the live one. Every await in the engine is followed by one. */
    guard(job, runId) {
      if (job.abort.signal.aborted || job.runId !== runId || !jobs.has(job.id)) throw new Cancelled()
    },

    setStage(job, to, task = to, runId = job.runId) {
      api.guard(job, runId)
      if (job.stage !== to) transition(job.stage, to, { evidence: !!job.work?.hasEvidence?.() })
      job.stage = to
      job.task = task
      job.touched = now()
      onStage(job)
    },

    /** A change of task or counts inside a stage. */
    note(job, task, runId = job.runId) {
      api.guard(job, runId)
      job.task = task
      onStage(job)
    },

    finish(job, status, { code = null, report = null, degraded = false } = {}, runId = job.runId) {
      api.guard(job, runId)
      transition(job.stage, status, { evidence: !!job.work?.hasEvidence?.() })
      job.stage = status
      job.code = code
      job.report = report ?? job.report
      job.degraded = degraded
      job.finishedAt = now()
      job.touched = now()
      job.retrying = false
      onStage(job)
      evict()
    },

    /** Start a retry run: a fresh abort signal and run id, so the old run's late results are discarded. */
    beginRun(job) {
      job.abort = new AbortController()
      job.runId += 1
      job.retrying = true
      job.retryFrom = job.stage
      return job.runId
    },

    /** A cancelled retry puts the finished job back as it was. Not a table edge, on purpose. */
    restoreReady(job) {
      job.stage = job.retryFrom ?? 'ready'
      job.task = job.stage
      job.retrying = false
      job.touched = now()
      onStage(job)
    },

    /** 'ok' | 'unknown_job' | 'bad_request'. A cancelled job stays cancelled. */
    cancel(jobId) {
      const job = jobs.get(jobId)
      if (!job) return 'unknown_job'
      if (job.stage === 'cancelled') return 'ok'
      if (!isRunning(job)) return 'bad_request'
      job.abort.abort()
      if (job.retrying) {
        api.restoreReady(job)
        return 'ok'
      }
      job.runId += 1
      transition(job.stage, 'cancelled')
      job.stage = 'cancelled'
      job.code = 'cancelled'
      job.finishedAt = now()
      job.touched = now()
      onStage(job)
      evict()
      return 'ok'
    },

    /** 'ok' | 'unknown_job' | 'bad_request' (still running). */
    dismiss(jobId) {
      const job = jobs.get(jobId)
      if (!job) return 'unknown_job'
      if (isRunning(job)) return 'bad_request'
      jobs.delete(jobId)
      return 'ok'
    },

    touch(job) {
      job.touched = now()
    },
    sweep: evict,
  }
  return api
}
