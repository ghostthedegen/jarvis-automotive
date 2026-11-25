import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactResult, selectPresentation } from './select'
import { sampleReport } from './sample'
import { persistable } from '../assistant/library'
import type { ResearchReport } from './types'

const trim = (r: ResearchReport, o: { findings?: number; sources?: number; blocks?: number }): ResearchReport => {
  const out: ResearchReport = JSON.parse(JSON.stringify(r))
  if (o.findings !== undefined) out.blocks = out.blocks.map((b) => (b.kind === 'findings' ? { ...b, findings: b.findings.slice(0, o.findings) } : b))
  if (o.sources !== undefined) {
    const keep = new Set(out.sources.slice(0, o.sources).map((s) => s.id))
    out.sources = out.sources.filter((s) => keep.has(s.id))
    out.claims = out.claims.map((c) => (c.kind === 'fact' ? { ...c, sourceIds: c.sourceIds.filter((id) => keep.has(id)) } : c))
  }
  if (o.blocks !== undefined) {
    let ready = 0
    out.blocks = out.blocks.map((b) => (b.status === 'ready' && ++ready > o.blocks! ? ({ ...b, status: 'skipped' } as typeof b) : b))
  }
  return out
}

test('the workspace needs three findings, three sources and four ready panels; one fewer of any is the short answer', () => {
  const full = sampleReport()
  assert.equal(selectPresentation(full), 'workspace')
  assert.equal(selectPresentation(trim(full, { findings: 3 })), 'workspace')
  assert.equal(selectPresentation(trim(full, { sources: 3 })), 'workspace')
  assert.equal(selectPresentation(trim(full, { blocks: 4 })), 'workspace')
  assert.equal(selectPresentation(trim(full, { findings: 2 })), 'compact')
  assert.equal(selectPresentation(trim(full, { sources: 2 })), 'compact')
  assert.equal(selectPresentation(trim(full, { blocks: 3 })), 'compact')
  assert.equal(selectPresentation(sampleReport({ small: true })), 'compact')
})

test('the short answer is an ordinary session-only report with its sources, never kept in the library', () => {
  const result = compactResult(sampleReport({ small: true }), 'req-1')
  assert.equal(result.sessionOnly, true)
  assert.equal(result.kind, 'report')
  assert.equal(result.requestId, 'req-1')
  assert.deepEqual(result.blocks.map((b) => b.kind), ['report', 'sources'])
  assert.equal(persistable(result), false)
  const sources = result.blocks[1]
  assert.ok(sources.kind === 'sources' && sources.sources.length === 2)
  assert.ok(!JSON.stringify(result).includes('https://'), 'no URLs in the compact answer')
})
