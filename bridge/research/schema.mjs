/**
 * The shape of everything that crosses the socket, and of what a model may
 * say. The renderer's twin is src/lib/research/types.ts; contract.test.ts
 * keeps the two honest.
 */
import { z } from 'zod'

export const MAX_FRAME_BYTES = 8 * 1024
export const MAX_REPORT_BYTES = 256 * 1024
export const LIMITS = { sources: 60, claims: 150, numbers: 40, text: 600 }

export const CLIENT_TYPES = Object.freeze([
  'research.create',
  'research.cancel',
  'research.retry',
  'research.get',
  'research.status',
  'research.dismiss',
])

export const STAGES = ['queued', 'planning', 'searching', 'reading', 'crosschecking', 'building', 'ready', 'failed', 'cancelled']
export const ERR_CODES = [
  'disabled', 'no_ai', 'provider_unsupported', 'offline', 'provider_error', 'rate_limited', 'timeout',
  'no_sources', 'malformed_reply', 'budget_reached', 'cancelled', 'report_too_large', 'internal', 'bad_config',
]
export const REJECT_CODES = [
  'disabled', 'no_ai', 'provider_unsupported', 'bad_config', 'offline', 'busy', 'rate_limited', 'bad_topic', 'private_topic', 'bad_request',
]

const id = z.string().regex(/^[a-z]{1,3}[0-9]{1,4}$/)
const jobId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const text = (max = LIMITS.text) => z.string().max(max)
const err = z.enum(ERR_CODES)

// ---- client -> bridge ------------------------------------------------------

export const clientFrame = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('research.create'), reqId: z.string().regex(/^[a-z0-9-]{1,40}$/), topic: z.string().min(3).max(400) }),
  z.strictObject({ type: z.literal('research.cancel'), jobId }),
  z.strictObject({ type: z.literal('research.retry'), jobId, sectionId: id }),
  z.strictObject({ type: z.literal('research.get'), jobId }),
  z.strictObject({ type: z.literal('research.status') }),
  z.strictObject({ type: z.literal('research.dismiss'), jobId }),
])

/** { ok:true, frame } or { ok:false }. Unknown keys, wrong types and oversize frames are all refused. */
export function parseClientFrame(msg, bytes = 0) {
  if (bytes > MAX_FRAME_BYTES) return { ok: false }
  const r = clientFrame.safeParse(msg)
  return r.success ? { ok: true, frame: r.data } : { ok: false }
}

// ---- report ----------------------------------------------------------------

export const source = z.object({
  id, url: text(2048), title: text(200), publisher: text(120), host: text(120), accessedAt: text(40),
  pageAge: text(40).nullable(), tier: z.enum(['primary', 'authoritative', 'secondary', 'unclassified']),
})
export const claim = z.object({
  id, text: text(), kind: z.enum(['fact', 'inference']), sourceIds: z.array(id), basisClaimIds: z.array(id),
  support: z.enum(['corroborated', 'single_source', 'conflicted']), asOf: text(40).nullable(), quote: text(150).nullable(),
})
export const conflict = z.object({
  id, subject: text(120), claimIds: z.array(id).min(2), note: text(),
  resolution: z.enum(['unresolved', 'preferred_primary', 'preferred_newer']), preferredClaimId: id.nullable(),
})
export const numberFact = z.object({
  id, label: text(120), subject: text(120).nullable(), value: z.number().finite(), unit: text(24), display: text(60),
  claimId: id, asOf: text(40).nullable(),
})

const base = {
  id, title: text(120), status: z.enum(['pending', 'ready', 'failed', 'skipped']), error: err.nullable(),
  retryable: z.boolean(), skipReason: text(120).nullable(),
}
const k = (kind, shape) => z.object({ ...base, kind: z.literal(kind), ...shape })

export const block = z.discriminatedUnion('kind', [
  k('summary', { claimIds: z.array(id) }),
  k('findings', { findings: z.array(z.object({ id, headline: text(160), claimIds: z.array(id) })) }),
  k('comparison', {
    subjects: z.array(text(80)),
    rows: z.array(z.object({ attribute: text(80), cells: z.array(z.object({ text: text(160), claimId: id }).nullable()) })),
  }),
  k('numbers', { numberIds: z.array(id) }),
  k('chart', {
    chartKind: z.enum(['bar', 'line']), unit: text(24),
    series: z.array(z.object({ label: text(80), points: z.array(z.object({ x: text(80), y: z.number().finite(), numberId: id })) })),
  }),
  k('media', { items: z.array(z.object({ sourceId: id, caption: text(160) })) }),
  k('proscons', { subjects: z.array(z.object({ name: text(80), pros: z.array(id), cons: z.array(id) })) }),
  k('recommendation', { claimIds: z.array(id), caveatClaimIds: z.array(id) }),
  k('limitations', { items: z.array(z.object({ code: text(40), text: text(200) })) }),
  k('notes', { claimIds: z.array(id) }),
])

export const report = z.object({
  schema: z.literal(1), jobId, title: text(160), topic: text(200), createdAt: text(40), finishedAt: text(40), degraded: z.boolean(),
  sources: z.array(source).max(LIMITS.sources), claims: z.array(claim).max(LIMITS.claims), conflicts: z.array(conflict),
  numbers: z.array(numberFact).max(LIMITS.numbers), blocks: z.array(block),
  subtopics: z.array(z.object({ id, title: text(80), status: z.enum(['ready', 'failed']), sourceCount: z.number().int().min(0) })),
})

// ---- bridge -> client ------------------------------------------------------

const countOrNull = z.number().int().min(0).nullable()
export const progressCounts = z.object({ sourcesFound: countOrNull, sourcesCited: countOrNull, blocksReady: countOrNull, blocksTotal: countOrNull })
export const reportCounts = z.object({
  sources: z.number(), findings: z.number(), blocksReady: z.number(), blocksTotal: z.number(),
  claims: z.number(), corroborated: z.number(), conflicts: z.number(),
})

// ---- what a model may say (all ids are the engine's, never urls) ------------

export const synthReply = z.strictObject({
  claims: z.array(z.strictObject({
    ref: text(20), text: text().min(1), kind: z.enum(['fact', 'inference']),
    evidenceIds: z.array(text(20)).max(6).default([]), basisRefs: z.array(text(20)).max(8).default([]),
    asOf: text(40).nullable().default(null),
    subject: text(120).nullable().default(null), attribute: text(80).nullable().default(null),
    number: z.strictObject({ label: text(120), value: z.number().finite(), unit: text(24), display: text(60) }).nullable().default(null),
  })).max(LIMITS.claims),
  conflicts: z.array(z.strictObject({ subject: text(120), refs: z.array(text(20)).min(2).max(6), note: text(300) })).max(20).default([]),
})

export const composeReply = {
  summary: z.strictObject({ claimIds: z.array(id).min(1).max(6) }),
  findings: z.strictObject({ findings: z.array(z.strictObject({ headline: text(160).min(1), claimIds: z.array(id).min(1).max(6) })).min(1).max(12) }),
  comparison: z.strictObject({
    subjects: z.array(text(80)).min(2).max(6),
    rows: z.array(z.strictObject({ attribute: text(80), cells: z.array(z.strictObject({ text: text(160), claimId: id }).nullable()).max(6) })).min(1).max(12),
  }),
  proscons: z.strictObject({ subjects: z.array(z.strictObject({ name: text(80), pros: z.array(id).max(8), cons: z.array(id).max(8) })).min(1).max(6) }),
  recommendation: z.strictObject({ claimIds: z.array(id).min(1).max(6), caveatClaimIds: z.array(id).max(6).default([]) }),
  notes: z.strictObject({ claimIds: z.array(id).min(1).max(10) }),
}
