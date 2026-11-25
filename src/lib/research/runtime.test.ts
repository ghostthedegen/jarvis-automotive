import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, type ResearchHooks } from './runtime'
import { createResearchClient } from './client'
import { INITIAL, reduce, type ResearchEvent, type ResearchState } from './state'
import { sampleReport } from './sample'
import type { BridgeFrame, ClientFrame } from './protocol'

function rig() {
  let state: ResearchState = INITIAL
  const sent: ClientFrame[] = []
  const said: string[] = []
  const hooks: ResearchHooks = {
    onCreated: () => said.push('created'),
    onRejected: (c) => said.push(`rejected:${c}`),
    onReady: () => said.push('ready'),
    onFailed: (c) => said.push(`failed:${c}`),
    onCancelled: () => said.push('cancelled'),
  }
  let request = 0
  const client = createResearchClient(async (f) => (sent.push(f), true), () => `req-${++request}`)
  const dispatch = (e: ResearchEvent) => {
    state = reduce(state, e)
  }
  const runtime = createRuntime({ client, dispatch, getState: () => state, hooks: () => hooks })
  const frame = (f: BridgeFrame) => runtime.handleFrame(f)
  return { runtime, frame, sent, said, dispatch, state: () => state }
}

const counts = { sourcesFound: 1, sourcesCited: null, blocksReady: null, blocksTotal: null }

test('a request is spoken of only once the bridge has accepted it', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  assert.deepEqual(r.said, [])
  assert.equal(r.state().flow, 'starting')
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'j1' })
  assert.deepEqual(r.said, ['created'])
  assert.equal(r.state().flow, 'researching')
})

test('a refusal ends the card with the bridge\'s word and says so once', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  r.frame({ type: 'research.rejected', reqId: 'req-1', code: 'disabled' })
  assert.deepEqual(r.said, ['rejected:disabled'])
  assert.deepEqual([r.state().flow, r.state().errorCode], ['failed', 'disabled'])
})

test('a private topic is refused locally: nothing is sent, nothing is shown', async () => {
  const r = rig()
  const made = await r.runtime.start('tyres for AB12 CDE')
  assert.deepEqual(made, { ok: false, code: 'private_topic' })
  assert.deepEqual(r.sent, [])
  assert.deepEqual(r.said, ['rejected:private_topic'])
  assert.equal(r.state().flow, 'idle')
})

test('done(ready) asks for the report; both report sizes wait for consent', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'job-zorblax-0001' })
  r.frame({ type: 'research.progress', jobId: 'job-zorblax-0001', seq: 1, stage: 'reading', task: 'Reading sources', elapsedMs: 10, counts, at: 1 })
  r.frame({ type: 'research.done', jobId: 'job-zorblax-0001', status: 'ready', counts: null, degraded: false })
  assert.deepEqual(r.sent.at(-1), { type: 'research.get', jobId: 'job-zorblax-0001' })
  r.frame({ type: 'research.report', jobId: 'job-zorblax-0001', report: sampleReport() })
  assert.equal(r.state().flow, 'ready_prompt')
  assert.equal(r.said.at(-1), 'ready')

  const s = rig()
  await s.runtime.start('Zorblax-9 hover-bikes')
  s.frame({ type: 'research.created', reqId: 'req-1', jobId: 'job-zorblax-0001' })
  s.frame({ type: 'research.done', jobId: 'job-zorblax-0001', status: 'ready', counts: null, degraded: false })
  s.frame({ type: 'research.report', jobId: 'job-zorblax-0001', report: sampleReport({ small: true }) })
  assert.equal(s.said.at(-1), 'ready')
  assert.equal(s.state().flow, 'ready_prompt')
  assert.equal(s.state().workspaceOpen, false)
  assert.equal(s.sent.some((f) => f.type === 'research.dismiss'), false)
})

test('failure and cancellation are announced once, from the running state only', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'j1' })
  r.frame({ type: 'research.done', jobId: 'j1', status: 'failed', code: 'no_sources', counts: null, degraded: false })
  r.frame({ type: 'research.done', jobId: 'j1', status: 'failed', code: 'no_sources', counts: null, degraded: false })
  assert.deepEqual(r.said.filter((x) => x.startsWith('failed')), ['failed:no_sources'])

  const c = rig()
  await c.runtime.start('Zorblax-9 hover-bikes')
  c.frame({ type: 'research.created', reqId: 'req-1', jobId: 'j1' })
  c.frame({ type: 'research.done', jobId: 'j1', status: 'cancelled', counts: null, degraded: false })
  assert.deepEqual(c.said.filter((x) => x === 'cancelled'), ['cancelled'])
})

test('a finished job from before a reload is adopted and offered; a stranger\'s failure is ignored', () => {
  const r = rig()
  r.frame({ type: 'research.done', jobId: 'old', status: 'failed', code: 'timeout', counts: null, degraded: false })
  assert.equal(r.state().flow, 'idle')
  r.frame({ type: 'research.done', jobId: 'job-zorblax-0001', status: 'ready', counts: null, degraded: false })
  assert.deepEqual(r.sent.at(-1), { type: 'research.get', jobId: 'job-zorblax-0001' })
  r.frame({ type: 'research.report', jobId: 'job-zorblax-0001', report: sampleReport() })
  assert.equal(r.state().flow, 'ready_prompt')
  assert.equal(r.said.at(-1), 'ready')
})

test('a job cancelled before the bridge named it is cancelled the moment it is', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  r.dispatch({ t: 'cancel_local' })
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'j9' })
  assert.deepEqual(r.sent.at(-1), { type: 'research.cancel', jobId: 'j9' })
  assert.equal(r.state().flow, 'cancelled')
  assert.deepEqual(r.said, [], 'and nothing is said about a job nobody wants')
})

test('a refusal for some other request is ignored', async () => {
  const c = rig()
  await c.runtime.start('Zorblax-9 hover-bikes')
  c.frame({ type: 'research.rejected', reqId: 'other', code: 'busy' })
  assert.equal(c.state().flow, 'starting')
})

test('reattach asks the bridge what is running', () => {
  const r = rig()
  r.runtime.reattach()
  assert.deepEqual(r.sent, [{ type: 'research.status' }])
})


test('late ready and report frames cannot revive a locally cancelled job', async () => {
  const r = rig()
  await r.runtime.start('Zorblax-9 hover-bikes')
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'job-zorblax-0001' })
  r.dispatch({ t: 'cancel_local' })
  r.frame({ type: 'research.done', jobId: 'job-zorblax-0001', status: 'ready', counts: null, degraded: false })
  r.frame({ type: 'research.report', jobId: 'job-zorblax-0001', report: sampleReport() })
  assert.equal(r.state().flow, 'cancelled')
  assert.equal(r.state().report, null)
  assert.equal(r.sent.some((f) => f.type === 'research.get'), false)
  assert.equal(r.said.includes('ready'), false)
})

test('cancel before creation survives dismissal and cancels the late job', async () => {
  const r = rig()
  await r.runtime.start('Zorblax hover-bikes')
  r.runtime.cancel()
  r.dispatch({ t: 'dismiss' })
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'late' })
  assert.deepEqual(r.sent.at(-1), { type: 'research.cancel', jobId: 'late' })
  r.frame({ type: 'research.progress', jobId: 'late', seq: 1, stage: 'reading', task: 'Reading', elapsedMs: 1, counts, at: 1 })
  assert.equal(r.state().flow, 'idle')
})

test('late creation of cancelled request is cancelled without disturbing a new start', async () => {
  const r = rig()
  await r.runtime.start('First topic')
  r.runtime.cancel()
  await r.runtime.start('Second topic')
  r.frame({ type: 'research.created', reqId: 'req-1', jobId: 'first' })
  assert.deepEqual(r.sent.at(-1), { type: 'research.cancel', jobId: 'first' })
  assert.equal(r.state().reqId, 'req-2')
  assert.equal(r.state().flow, 'starting')
  r.frame({ type: 'research.created', reqId: 'req-2', jobId: 'second' })
  assert.equal(r.state().jobId, 'second')
  assert.equal(r.state().flow, 'researching')
})
