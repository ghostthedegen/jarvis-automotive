/**
 * The research pipeline: plan, search, read, cross-check, build. It owns every
 * invariant a report must keep (see schema.mjs and verify.mjs); a model only
 * supplies words and the ids of things the engine already holds.
 *
 * Imports are limited on purpose (a test checks): zod via siblings, node
 * builtins, ../net.mjs and sibling modules. Nothing here can reach the garage,
 * the camera, the browser or the page renderer.
 */
import { createEvidence } from './evidence.mjs'
import { Cancelled } from './jobs.mjs'
import { ModelError } from './model.mjs'
import { cleanText } from './sanitise.mjs'
import { ERR_CODES, LIMITS, MAX_REPORT_BYTES, report as reportSchema, synthReply } from './schema.mjs'
import { localSubtopics } from './subtopics.mjs'
import { applySupport, buildClaims, buildNumbers, findConflicts, publicClaim } from './verify.mjs'
import { MODEL_BLOCKS, compact, derived, failedBlock, newBlocks, resolveSpec } from './blocks.mjs'
import { logEvent } from './log.mjs'
import { MAX_TOKENS, INPUT_BOUNDS } from './anthropic-model.mjs'

export const TASKS = Object.freeze({
  planning: 'Planning the research', searching: 'Searching the web', reading: 'Reading sources',
  crosschecking: 'Cross-checking claims', building: 'Building the workspace',
})
const MAX_RETRIES = 2

const codeOf = (e) => (e instanceof ModelError && ERR_CODES.includes(e.code) ? e.code : 'internal')

export function createEngine({ jobs, model, now = () => new Date(), limits = {} }) {
  const maxSearches = limits.maxSearches ?? 12
  const tokenCeiling = limits.tokenCeiling ?? 400_000
  const maxBytes = limits.maxReportBytes ?? MAX_REPORT_BYTES
  const date = () => now().toISOString().slice(0, 10)

  const newWork = () => {
    const ev = createEvidence({ now })
    return {
      ev, subtopics: [], claims: [], numbers: [], conflicts: [], blocks: newBlocks(), limitations: [], tokens: 0, dropped: 0,
      searchesReserved: 0, citedSources: [], hasEvidence: () => ev.verifiedSources().length > 0,
    }
  }

  const syncCounts = (job) => {
    const w = job.work
    const cited = new Set(w.claims.flatMap((c) => c.sourceIds))
    const live = w.blocks.filter((b) => b.status !== 'skipped')
    job.counts = {
      sourcesFound: w.ev.foundCount(),
      sourcesCited: w.claims.length ? cited.size : null,
      blocksReady: w.claims.length ? live.filter((b) => b.status === 'ready').length : null,
      blocksTotal: w.claims.length ? live.length : null,
    }
  }

  async function call(job, runId, kind, fn) {
    try {
      const w = job.work
      const reservation = MAX_TOKENS + INPUT_BOUNDS[kind]
      if (w.tokens + reservation > tokenCeiling) {
        if (!w.limitations.some((l) => l.code === 'budget_reached')) w.limitations.push({ code: 'budget_reached', text: 'The research budget was reached; some work could not be completed.' })
        throw new ModelError('budget_reached')
      }
      w.tokens += reservation
      let out
      try { out = await fn(job.abort.signal) } catch (e) {
        const actual = Number(e?.researchTokens)
        if (Number.isFinite(actual) && actual >= 0) w.tokens += actual - reservation
        throw e
      }
      jobs.guard(job, runId)
      const actual = Number(out?.usage?.tokens)
      if (Number.isFinite(actual) && actual >= 0) w.tokens += actual - reservation
      return out
    } catch (e) {
      if (e instanceof Cancelled || job.abort.signal.aborted || (e instanceof ModelError && e.code === 'cancelled')) throw new Cancelled()
      throw e
    }
  }

  async function searchOne(job, runId, sub) {
    const w = job.work
    if (w.tokens >= tokenCeiling || w.searchesReserved >= maxSearches) {
      sub.status = 'failed'
      sub.error = 'budget_reached'
      if (!w.limitations.some((l) => l.code === 'budget_reached')) w.limitations.push({ code: 'budget_reached', text: 'The search budget was reached; some subtopics were not searched.' })
      return
    }
    const maxUses = 1
    w.searchesReserved += maxUses // Unknown provider usage retains the full reservation, including failures.
    jobs.note(job, `${TASKS.searching}: ${sub.title}`, runId)
    w.ev.clearSubtopic(sub.id)
    try {
      const r = await call(job, runId, 'search', (signal) => model.search({ subtopic: { id: sub.id, title: sub.title, query: sub.query }, date: date(), signal, maxUses }))
      const added = w.ev.addSearch(sub.id, { results: Array.isArray(r?.results) ? r.results : [], evidence: Array.isArray(r?.evidence) ? r.evidence : [] })
      sub.status = 'ready'
      sub.error = null
      sub.sourceCount = w.ev.subtopicCount(sub.id)
      if (added.found > 0 && job.stage === 'searching') jobs.setStage(job, 'reading', TASKS.reading, runId)
    } catch (e) {
      if (e instanceof Cancelled) throw e
      sub.status = 'failed'
      sub.error = codeOf(e)
      sub.sourceCount = 0
    }
    syncCounts(job)
    jobs.note(job, job.task, runId)
  }

  async function synthesise(job, runId) {
    const w = job.work
    const rows = w.ev.evidence().map(({ id, text }) => ({ id, text }))
    const raw = await call(job, runId, 'synthesize', (signal) => model.synthesize({ topic: job.topic, evidence: rows, signal }))
    const { usage: _usage, ...reply } = raw
    const parsed = synthReply.safeParse(reply)
    if (!parsed.success) throw new ModelError('malformed_reply')
    const built = buildClaims(parsed.data, w.ev)
    const sources = new Map(w.ev.sources().map((s) => [s.id, s]))
    w.claims = built.claims
    w.dropped = built.dropped
    w.numbers = buildNumbers(built.claims)
    w.conflicts = findConflicts(built.claims, w.numbers, parsed.data.conflicts, built.byRef, sources)
    applySupport(built.claims, w.conflicts, sources)
    const citedIds = new Set(built.claims.flatMap((c) => c.sourceIds))
    w.citedSources = w.ev.sources().filter((s) => citedIds.has(s.id))
    w.limitations = w.limitations.filter((l) => l.code === 'budget_reached')
    if (built.dropped) w.limitations.push({ code: 'claim_dropped', text: `${built.dropped} statement${built.dropped === 1 ? '' : 's'} could not be checked against the sources and ${built.dropped === 1 ? 'was' : 'were'} left out.` })
    const n = w.ev.suspiciousCount()
    if (n) w.limitations.push({ code: 'instruction_text', text: `${n} source${n === 1 ? '' : 's'} contained instruction-like text and ${n === 1 ? 'was' : 'were'} ignored.` })
    const failed = w.subtopics.filter((s) => s.status === 'failed' && s.error !== 'budget_reached').length
    if (failed) w.limitations.push({ code: 'subtopic_failed', text: `${failed} subtopic${failed === 1 ? '' : 's'} could not be searched.` })
    syncCounts(job)
  }

  async function buildBlock(job, runId, b) {
    const w = job.work
    const own = derived(b, w)
    if (own) return own
    if (!MODEL_BLOCKS.has(b.kind)) return failedBlock(b, 'internal')
    try {
      const spec = await call(job, runId, 'compose', (signal) => model.compose({ kind: b.kind, topic: job.topic, claims: compact(w.claims), safeClaims: w.claims.filter((c) => c.kind === 'fact').map((c) => ({ id: c.id, evidence: c.rows.map((r) => r.text) })), signal }))
      return resolveSpec(b, spec, w)
    } catch (e) {
      if (e instanceof Cancelled) throw e
      return failedBlock(b, codeOf(e))
    }
  }

  async function buildAll(job, runId, only = null) {
    const w = job.work
    jobs.setStage(job, 'building', TASKS.building, runId)
    for (let i = 0; i < w.blocks.length; i++) {
      const b = w.blocks[i]
      if (only && b.id !== only) continue
      jobs.note(job, `${TASKS.building}: ${b.title}`, runId)
      w.blocks[i] = await buildBlock(job, runId, b)
      syncCounts(job)
    }
    jobs.note(job, TASKS.building, runId)
  }

  function assemble(job) {
    const w = job.work
    const claims = w.claims.map(publicClaim)
    const sources = w.citedSources.slice(0, LIMITS.sources)
    const r = {
      schema: 1, jobId: job.id, title: cleanText(`Research: ${job.topic}`, 160), topic: job.topic,
      createdAt: new Date(job.createdAt).toISOString(), finishedAt: now().toISOString(), degraded: false,
      sources, claims, conflicts: w.conflicts, numbers: w.numbers, blocks: w.blocks,
      subtopics: w.subtopics.map((s) => ({ id: s.id, title: s.title, status: s.status, sourceCount: s.sourceCount ?? 0 })),
    }
    r.degraded = w.blocks.some((b) => b.status === 'failed') || w.subtopics.some((s) => s.status === 'failed')
    return r
  }

  /** ready | failed(code) from the finished work. */
  function conclude(job, runId) {
    const w = job.work
    const okKind = (k) => w.blocks.find((b) => b.kind === k)?.status === 'ready'
    if (!w.hasEvidence()) return jobs.finish(job, 'failed', { code: 'no_sources' }, runId)
    if (!w.claims.length || !okKind('summary') || !okKind('findings')) {
      const code = w.claims.length ? w.blocks.find((b) => (b.kind === 'summary' || b.kind === 'findings') && b.error)?.error ?? 'malformed_reply' : 'malformed_reply'
      return jobs.finish(job, 'failed', { code }, runId)
    }
    const r = assemble(job)
    const parsed = reportSchema.safeParse(r)
    if (!parsed.success) return jobs.finish(job, 'failed', { code: 'malformed_reply' }, runId)
    if (Buffer.byteLength(JSON.stringify(parsed.data)) > maxBytes) return jobs.finish(job, 'failed', { code: 'report_too_large' }, runId)
    return jobs.finish(job, 'ready', { report: parsed.data, degraded: parsed.data.degraded }, runId)
  }

  const logStage = (job, status) => logEvent(`job_${status}`, { job: job.id.slice(0, 8), stage: job.stage, ms: Date.now() - job.startedAt, code: job.code ?? undefined, n_sources: job.counts.sourcesCited ?? undefined, n_blocks: job.counts.blocksReady ?? undefined })

  /** A cancelled or superseded run says nothing more. Anything else becomes a failed job with a fixed code. */
  function settle(job, runId, e) {
    if (e instanceof Cancelled || job.abort.signal.aborted) return
    try {
      jobs.finish(job, 'failed', { code: codeOf(e) }, runId)
      logStage(job, 'failed')
    } catch {
      /* the job moved on without us */
    }
  }

  async function run(job) {
    const runId = job.runId
    job.work = newWork()
    const w = job.work
    try {
      jobs.setStage(job, 'planning', TASKS.planning, runId)
      w.subtopics = localSubtopics(job.topic, maxSearches).map((s) => ({ ...s, status: 'ready', error: null, sourceCount: 0 }))
      jobs.setStage(job, 'searching', TASKS.searching, runId)
      for (const sub of w.subtopics) await searchOne(job, runId, sub)
      if (!w.hasEvidence()) {
        const codes = w.subtopics.map((s) => s.error)
        const code = codes.length && codes.every((c) => c && c === codes[0]) ? codes[0] : 'no_sources'
        jobs.finish(job, 'failed', { code }, runId)
        logStage(job, 'failed')
        return
      }
      if (job.stage === 'searching') jobs.setStage(job, 'reading', TASKS.reading, runId)
      jobs.setStage(job, 'crosschecking', TASKS.crosschecking, runId)
      await synthesise(job, runId)
      await buildAll(job, runId)
      conclude(job, runId)
      logStage(job, job.stage)
    } catch (e) {
      settle(job, runId, e)
    }
  }

  /** 'ok' | 'bad_request' (not finished, nothing failed there, or out of retries). The work runs on in the background. */
  function retry(job, sectionId) {
    const w = job.work
    if (!w || (job.stage !== 'ready' && !(job.stage === 'failed' && w.hasEvidence() && w.claims.length))) return 'bad_request'
    const block = w.blocks.find((b) => b.id === sectionId && b.status === 'failed')
    const sub = w.subtopics.find((s) => s.id === sectionId && s.status === 'failed' && s.error !== 'budget_reached')
    if (!block && !sub) return 'bad_request'
    if ((job.retries[sectionId] ?? 0) >= MAX_RETRIES) return 'bad_request'
    job.retries[sectionId] = (job.retries[sectionId] ?? 0) + 1
    const runId = jobs.beginRun(job)
    void (async () => {
      try {
        if (sub) {
          jobs.setStage(job, 'searching', TASKS.searching, runId)
          await searchOne(job, runId, sub)
          jobs.setStage(job, 'crosschecking', TASKS.crosschecking, runId)
          await synthesise(job, runId)
          w.blocks = newBlocks()
          await buildAll(job, runId)
        } else {
          await buildAll(job, runId, block.id)
        }
        conclude(job, runId)
        logStage(job, job.stage)
      } catch (e) {
        settle(job, runId, e)
      }
    })()
    return 'ok'
  }

  return { run, retry }
}
