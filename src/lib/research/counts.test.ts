import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveCounts, show } from './counts'
import { sampleReport } from './sample'

test('counts come from the report: cited sources, findings with a source, ready of non-skipped blocks', () => {
  const c = deriveCounts(sampleReport())
  assert.deepEqual(c, { sources: 5, findings: 4, blocksReady: 10, blocksTotal: 10, claims: 11, corroborated: 3, conflicts: 1 })
})

test('a finding with no sourced fact behind it is not counted, and uncited sources are not sources', () => {
  const r = sampleReport()
  r.claims = r.claims.map((c) => (c.id === 'c10' ? { ...c, sourceIds: [] } : c))
  assert.equal(deriveCounts(r).findings, 3)
  const b = sampleReport()
  b.sources.push({ ...b.sources[0], id: 's9' })
  assert.equal(deriveCounts(b).sources, 5)
})

test('skipped blocks are not in the total; failed ones are, and are not ready', () => {
  const r = sampleReport({ failedComparison: true })
  r.blocks = r.blocks.map((b) => (b.kind === 'media' ? { ...b, status: 'skipped' as const } : b))
  const c = deriveCounts(r)
  assert.equal(c.blocksTotal, 9)
  assert.equal(c.blocksReady, 8)
})

test('an unknown count shows as a dash, never as zero', () => {
  assert.equal(show(null), '—')
  assert.equal(show(undefined), '—')
  assert.equal(show(0), '0')
  assert.equal(show(7), '7')
})
