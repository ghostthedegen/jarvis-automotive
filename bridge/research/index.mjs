/**
 * Research over the bridge's existing authenticated socket. server.mjs hands
 * every `research.*` frame to handle(); everything else about research lives
 * in this folder. Off unless JARVIS_RESEARCH is set:
 *
 *   JARVIS_RESEARCH=fake   the deterministic fake model (tests, demos; no network)
 *   JARVIS_RESEARCH=1      the real provider (Anthropic web search through the bridge's own client)
 *
 * Nothing here is written to disk, and nothing but fixed codes, counts and
 * the finished report ever leaves it.
 */
import { createEngine } from './engine.mjs'
import { createFakeModel } from './fake-model.mjs'
import { createAnthropicModel, MODEL_ALLOWLIST } from './anthropic-model.mjs'
import { createJobs, isRunning } from './jobs.mjs'
import { deriveCounts } from './counts.mjs'
import { logEvent } from './log.mjs'
import { vetTopic } from './sanitise.mjs'
import { CLIENT_TYPES, parseClientFrame } from './schema.mjs'

export { CLIENT_TYPES }

/** { ok:true, mode:'fake'|'real' } or { ok:false, code } — decided before any job exists. */
export function researchAvailability({ env = process.env, provider = null } = {}) {
  const flag = env.JARVIS_RESEARCH
  if (flag === 'fake') return { ok: true, mode: 'fake' }
  if (flag !== '1') return { ok: false, code: 'disabled' }
  if (!provider || provider.name === 'none' || !provider.ready) return { ok: false, code: 'no_ai' }
  if (provider.name !== 'anthropic') return { ok: false, code: 'provider_unsupported' }
  if (!provider.client) return { ok: false, code: 'no_ai' }
  // A JARVIS service token may not forward server-side web search, and that
  // path is untested: refuse it until the owner has tried it.
  if (provider.credentialKind === 'token' && env.JARVIS_RESEARCH_ALLOW_TOKEN !== '1') return { ok: false, code: 'provider_unsupported' }
  if (env.JARVIS_RESEARCH_MODEL && !MODEL_ALLOWLIST.includes(env.JARVIS_RESEARCH_MODEL)) return { ok: false, code: 'bad_config' }
  return { ok: true, mode: 'real' }
}

const int = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d)

export function createResearch({
  env = process.env, provider = null, clients = () => [], model = null, now = () => new Date(), progressIntervalMs = 250,
  clock = Date.now, schedule = setTimeout, limits = {}, keyed = false,
} = {}) {
  const available = keyed ? researchAvailability({ env, provider }) : { ok: false, code: 'disabled' }
  const chosen = model ?? (available.ok ? (available.mode === 'fake' ? createFakeModel() : createAnthropicModel({ client: provider.client, env })) : null)
  const pending = new Map() // job id -> { timer, last }

  const sendTo = (socket, msg) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(msg))
  }
  const broadcast = (msg) => {
    for (const s of clients()) sendTo(s, msg)
  }

  const progressFrame = (job) => ({
    type: 'research.progress', jobId: job.id, seq: ++job.seq, stage: job.stage, task: job.task,
    elapsedMs: Math.max(0, clock() - job.startedAt), counts: { ...job.counts }, at: clock(),
  })
  const doneFrame = (job) => ({
    type: 'research.done', jobId: job.id, status: job.stage, ...(job.code ? { code: job.code } : {}),
    counts: job.report ? deriveCounts(job.report) : null, degraded: !!job.degraded,
  })

  function emit(job) {
    const slot = pending.get(job.id) ?? { timer: null, last: 0, sig: '' }
    pending.set(job.id, slot)
    if (!isRunning(job)) {
      if (slot.timer) clearTimeout(slot.timer)
      pending.delete(job.id)
      broadcast(doneFrame(job))
      return
    }
    const sig = `${job.stage}|${job.task}|${JSON.stringify(job.counts)}`
    if (sig === slot.sig) return
    const flush = () => {
      slot.timer = null
      slot.last = clock()
      slot.sig = `${job.stage}|${job.task}|${JSON.stringify(job.counts)}`
      if (isRunning(job)) broadcast(progressFrame(job))
    }
    if (clock() - slot.last >= progressIntervalMs) flush()
    else if (!slot.timer) {
      slot.timer = schedule(flush, progressIntervalMs)
      slot.timer?.unref?.()
    }
  }

  const jobs = createJobs({ now: clock, maxPerHour: int(env.JARVIS_RESEARCH_MAX_JOBS_PER_HOUR, 6), onStage: emit })
  const engine = chosen
    ? createEngine({ jobs, model: chosen, now, limits: { maxSearches: int(env.JARVIS_RESEARCH_MAX_SEARCHES, 12), ...limits } })
    : null

  const reject = (socket, reqId, code) => sendTo(socket, { type: 'research.rejected', reqId, code })
  const fail = (socket, code, jobId) => sendTo(socket, { type: 'research.error', ...(jobId ? { jobId } : {}), code })

  function create(socket, frame) {
    if (!available.ok) return reject(socket, frame.reqId, available.code)
    // The topic is checked here as well as in the interface: only a topic that
    // passes is ever sent to a provider, and only in this sanitised form.
    const vetted = vetTopic(frame.topic)
    if (!vetted.ok) return reject(socket, frame.reqId, vetted.code)
    const made = jobs.create(vetted.topic)
    if (!made.ok) return reject(socket, frame.reqId, made.code)
    sendTo(socket, { type: 'research.created', reqId: frame.reqId, jobId: made.job.id })
    logEvent('job_created', { job: made.job.id.slice(0, 8) })
    emit(made.job)
    void engine.run(made.job)
  }

  function snapshot(socket, job) {
    if (isRunning(job)) sendTo(socket, progressFrame(job))
    else sendTo(socket, doneFrame(job))
  }

  const handlers = {
    'research.create': create,
    'research.cancel': (socket, f) => {
      const r = jobs.cancel(f.jobId)
      if (r !== 'ok') fail(socket, r, f.jobId)
    },
    'research.retry': (socket, f) => {
      const job = jobs.get(f.jobId)
      if (!job || !engine) return fail(socket, 'unknown_job', f.jobId)
      if (engine.retry(job, f.sectionId) !== 'ok') fail(socket, 'bad_request', f.jobId)
    },
    'research.get': (socket, f) => {
      const job = jobs.get(f.jobId)
      if (!job) return fail(socket, 'unknown_job', f.jobId)
      jobs.touch(job)
      if (job.stage === 'ready' && job.report) sendTo(socket, { type: 'research.report', jobId: job.id, report: job.report })
      else snapshot(socket, job)
    },
    'research.status': (socket) => {
      for (const job of jobs.all()) snapshot(socket, job)
    },
    'research.dismiss': (socket, f) => {
      const r = jobs.dismiss(f.jobId)
      if (r !== 'ok') fail(socket, r === 'unknown_job' ? 'unknown_job' : 'bad_request', f.jobId)
    },
  }

  return {
    available,
    jobs,
    engine,
    /** Whether this frame type is research's to answer (known or not: unknown research.* is an error, not silence). */
    handles: (type) => typeof type === 'string' && type.startsWith('research.'),
    handle(socket, msg, bytes = 0) {
      const parsed = parseClientFrame(msg, bytes)
      if (!parsed.ok) return fail(socket, 'bad_request')
      handlers[parsed.frame.type](socket, parsed.frame)
    },
  }
}
