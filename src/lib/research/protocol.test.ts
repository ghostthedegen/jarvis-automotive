import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBridgeFrame, parseReport } from './protocol'
import { sampleReport } from './sample'

const counts = { sourcesFound: null, sourcesCited: null, blocksReady: null, blocksTotal: null }

test('well-formed bridge frames parse; anything else is dropped', () => {
  const good = [
    { type: 'research.created', reqId: 'r1', jobId: 'j1' },
    { type: 'research.rejected', reqId: 'r1', code: 'busy' },
    { type: 'research.progress', jobId: 'j1', seq: 1, stage: 'searching', task: 'Searching the web', elapsedMs: 5, counts, at: 1 },
    { type: 'research.done', jobId: 'j1', status: 'ready', counts: null, degraded: false },
    { type: 'research.report', jobId: 'j1', report: sampleReport() },
    { type: 'research.error', code: 'bad_request' },
  ]
  for (const f of good) assert.ok(parseBridgeFrame(f), f.type)
  const bad = [
    null, 'x', { type: 'ready' }, { type: 'research.progress', jobId: 'j1' }, { type: 'research.progress', jobId: 'j1', seq: 1, stage: 'weird', task: '', elapsedMs: 1, counts, at: 1 },
    { type: 'research.progress', jobId: 'j1', seq: 1, stage: 'searching', task: '', elapsedMs: 1, counts: { ...counts, sourcesFound: -1 }, at: 1 },
    { type: 'research.done', jobId: 'j1', status: 'maybe' }, { type: 'research.report', jobId: 'j1', report: { schema: 2 } }, { type: 'research.unknown' },
  ]
  for (const f of bad) assert.equal(parseBridgeFrame(f), null, JSON.stringify(f)?.slice(0, 60))
})

test('a report keeps its shape; blocks of a kind this build does not know are left out', () => {
  const r = JSON.parse(JSON.stringify(sampleReport()))
  r.blocks.push({ id: 'b99', kind: 'hologram', title: 'x', status: 'ready' })
  const parsed = parseReport(r)
  assert.equal(parsed?.blocks.length, 10)
  assert.equal(parseReport({ ...r, claims: 'nope' }), null)
})
