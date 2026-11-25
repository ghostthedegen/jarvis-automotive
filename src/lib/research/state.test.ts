import { test } from 'node:test'
import assert from 'node:assert/strict'
import { INITIAL, failedSections, reduce, type ResearchEvent, type ResearchState } from './state'
import { sampleReport } from './sample'
import { useResearch } from '../../researchStore'
import type { Progress } from './types'

const progress = (jobId: string, seq: number, stage: Progress['stage'] = 'searching'): Progress => ({
  jobId, seq, stage, task: 'Searching the web', elapsedMs: 1000, at: 1, counts: { sourcesFound: null, sourcesCited: null, blocksReady: null, blocksTotal: null },
})
const run = (events: ResearchEvent[], from: ResearchState = INITIAL) => events.reduce(reduce, from)
const started: ResearchEvent[] = [{ t: 'start', reqId: 'r1', topic: 'Zorblax-9 hover-bikes' }, { t: 'created', reqId: 'r1', jobId: 'job-zorblax-0001' }]
const ready: ResearchEvent[] = [...started, { t: 'done', jobId: 'job-zorblax-0001', status: 'ready', degraded: false }, { t: 'report', report: sampleReport() }]

test('a request goes idle -> starting -> researching -> ready_prompt, and the report alone never opens the workspace', () => {
  assert.equal(run(started.slice(0, 1)).flow, 'starting')
  assert.equal(run(started).flow, 'researching')
  const s = run(ready)
  assert.equal(s.flow, 'ready_prompt')
  assert.equal(s.workspaceOpen, false)
  assert.ok(s.report)
})

test('present opens the workspace only from a report; decline keeps the card; close keeps the report', () => {
  assert.equal(reduce(INITIAL, { t: 'present' }).workspaceOpen, false)
  const open = run([{ t: 'present' }], run(ready))
  assert.equal(open.flow, 'presenting')
  assert.equal(open.workspaceOpen, true)
  const closed = reduce(open, { t: 'close' })
  assert.deepEqual([closed.flow, closed.workspaceOpen, closed.report !== null], ['closed', false, true])
  assert.equal(reduce(closed, { t: 'present' }).workspaceOpen, true, 'reopens')
  const declined = reduce(run(ready), { t: 'decline' })
  assert.deepEqual([declined.flow, declined.report !== null], ['declined', true])
})

test('walk, highlight, sources, expand and pin live inside the open workspace and reset on close', () => {
  let s = run([{ t: 'present' }], run(ready))
  s = run([{ t: 'walk', on: true }, { t: 'active', id: 'b3' }, { t: 'sources', on: true, focus: 's2' }, { t: 'expand', on: true }, { t: 'pin', on: true }], s)
  assert.deepEqual([s.walking, s.activePanel, s.sourcesOpen, s.focusSource, s.expanded, s.pinned], [true, 'b3', true, 's2', true, true])
  s = reduce(s, { t: 'close' })
  assert.deepEqual([s.walking, s.activePanel, s.sourcesOpen, s.expanded, s.pinned], [false, null, false, false, true], 'pinned survives a close')
  assert.equal(reduce(s, { t: 'walk', on: true }).walking, false, 'nothing to walk while closed')
})

test('dismiss frees the report; failure and cancellation end in their own cards', () => {
  assert.deepEqual(reduce(run(ready), { t: 'dismiss' }), INITIAL)
  const failed = run([...started, { t: 'done', jobId: 'job-zorblax-0001', status: 'failed', code: 'no_sources', degraded: false }])
  assert.deepEqual([failed.flow, failed.errorCode, failed.report], ['failed', 'no_sources', null])
  assert.equal(run([...started, { t: 'done', jobId: 'job-zorblax-0001', status: 'cancelled', degraded: false }]).flow, 'cancelled')
  const refused = run([{ t: 'start', reqId: 'r1', topic: 'x y z' }, { t: 'rejected', reqId: 'r1', code: 'disabled' }])
  assert.deepEqual([refused.flow, refused.errorCode], ['failed', 'disabled'])
})

test('progress from another job is ignored; stale progress cannot move it back; an unknown running job is adopted after a reload', () => {
  const s = run(started)
  assert.equal(reduce(s, { t: 'progress', p: progress('other-job', 1) }).progress, null)
  const a = reduce(s, { t: 'progress', p: progress('job-zorblax-0001', 5) })
  assert.equal(reduce(a, { t: 'progress', p: progress('job-zorblax-0001', 3) }).progress?.seq, 5)
  const adopted = reduce(INITIAL, { t: 'progress', p: progress('job-from-before', 2) })
  assert.deepEqual([adopted.flow, adopted.jobId], ['researching', 'job-from-before'])
})

test('a second start while one runs is ignored', () => {
  const s = run(started)
  assert.equal(reduce(s, { t: 'start', reqId: 'r2', topic: 'something else' }).reqId, 'r1')
})

test('retry marks one section at a time; a refreshed report clears it; failed sections are listed', () => {
  const broken = run([{ t: 'report', report: sampleReport({ failedComparison: true }) }], run(started.concat([{ t: 'done', jobId: 'job-zorblax-0001', status: 'ready', degraded: true }])))
  assert.deepEqual(failedSections(broken), ['b3'])
  const retrying = reduce(broken, { t: 'retry', sectionId: 'b3' })
  assert.equal(retrying.retrying, 'b3')
  assert.equal(reduce(retrying, { t: 'retry', sectionId: 'b4' }).retrying, 'b3')
  const fixed = reduce(retrying, { t: 'report', report: sampleReport() })
  assert.deepEqual([fixed.retrying, fixed.report?.degraded], [null, false])
  assert.equal(fixed.flow, 'ready_prompt', 'a refreshed report does not move the flow')
})

test('an unknown job error resets; local cancel shows cancelled at once', () => {
  assert.deepEqual(reduce(run(started), { t: 'error', code: 'unknown_job', jobId: 'job-zorblax-0001' }), INITIAL)
  assert.equal(reduce(run(started), { t: 'cancel_local' }).flow, 'cancelled')
})

test('research writes nothing to storage: no setItem, no library save', () => {
  const writes: string[] = []
  const store = new Proxy({}, { get: (_t, k) => (k === 'setItem' ? (key: string) => writes.push(key) : () => null) })
  const g = globalThis as unknown as { localStorage?: unknown; sessionStorage?: unknown }
  const saved = [g.localStorage, g.sessionStorage]
  g.localStorage = store
  g.sessionStorage = store
  try {
    const d = useResearch.getState().dispatch
    for (const e of [...ready, { t: 'present' }, { t: 'pin', on: true }, { t: 'walk', on: true }, { t: 'close' }, { t: 'dismiss' }] as ResearchEvent[]) d(e)
  } finally {
    g.localStorage = saved[0]
    g.sessionStorage = saved[1]
  }
  assert.deepEqual(writes, [])
  assert.equal(useResearch.getState().flow, 'idle')
})

test('every ordering of late frames leaves a locally cancelled job cancelled', () => {
  const id = 'job-zorblax-0001'
  const events: ResearchEvent[] = [
    { t: 'error', jobId: id, code: 'internal' }, { t: 'error', jobId: id, code: 'unknown_job' },
    { t: 'progress', p: progress(id, 2) }, { t: 'done', jobId: id, status: 'ready', degraded: false },
    { t: 'report', report: sampleReport() },
  ]
  const permute = (items: ResearchEvent[]): ResearchEvent[][] => items.length ? items.flatMap((item, i) => permute(items.filter((_, j) => i !== j)).map((rest) => [item, ...rest])) : [[]]
  const cancelled = run([...started, { t: 'cancel_local' }])
  for (const order of permute(events)) assert.deepEqual(run(order, cancelled), cancelled)
})
