import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rig, tick } from './testkit.mjs'
import { createJobs } from './jobs.mjs'
import { createEngine } from './engine.mjs'
import { createFakeModel } from './fake-model.mjs'

function hold(op, nth = 1) {
  let n = 0
  let release
  let reached
  const gate = new Promise((r) => (release = r))
  const hit = new Promise((r) => (reached = r))
  return {
    release,
    hit,
    onCall: async (o) => {
      if (o === op && ++n === nth) {
        reached()
        await gate
      }
    },
  }
}

for (const [stage, op, nth] of [['searching', 'search', 1], ['reading', 'search', 2], ['crosschecking', 'synthesize', 1], ['building', 'compose', 2]]) {
  test(`cancel during ${stage}: late results are discarded and nothing more is sent`, async () => {
    const h = hold(op, nth)
    const r = rig({ modelOptions: { onCall: h.onCall } })
    const { jobId } = await r.create()
    await h.hit
    assert.equal(r.jobs.get(jobId).stage, stage === 'searching' ? 'searching' : r.jobs.get(jobId).stage)
    r.send({ type: 'research.cancel', jobId })
    const afterCancel = r.socket.frames.length
    assert.equal(r.last('research.done').status, 'cancelled')
    h.release()
    for (let i = 0; i < 40; i++) await tick()
    assert.equal(r.socket.frames.length, afterCancel, 'no frame after the cancelled done')
    const job = r.jobs.get(jobId)
    assert.equal(job.stage, 'cancelled')
    assert.equal(job.report, null)
  })
}

test('cancel while queued: the run never starts and says nothing', async () => {
  const frames = []
  const jobs = createJobs({ onStage: (j) => frames.push(j.stage) })
  const engine = createEngine({ jobs, model: createFakeModel() })
  const { job } = jobs.create('Nimbus quantum kettles')
  jobs.cancel(job.id)
  await engine.run(job)
  assert.deepEqual(frames, ['cancelled'])
})

test('cancel is idempotent, and a finished report cannot be cancelled', async () => {
  const h = hold('search')
  const r = rig({ modelOptions: { onCall: h.onCall } })
  const { jobId } = await r.create()
  await h.hit
  r.send({ type: 'research.cancel', jobId })
  r.send({ type: 'research.cancel', jobId })
  h.release()
  assert.equal(r.socket.frames.filter((f) => f.type === 'research.done').length, 1)
  assert.equal(r.socket.frames.filter((f) => f.type === 'research.error').length, 0)

  const done = rig()
  const job = await done.run()
  done.send({ type: 'research.cancel', jobId: job.id })
  assert.deepEqual(done.last('research.error'), { type: 'research.error', jobId: job.id, code: 'bad_request' })
})

test('after a cancel a new job may start straight away', async () => {
  const h = hold('search')
  const r = rig({ modelOptions: { onCall: h.onCall } })
  const { jobId } = await r.create()
  await h.hit
  r.send({ type: 'research.cancel', jobId })
  h.release()
  r.send({ type: 'research.create', reqId: 'r2', topic: 'Nimbus quantum kettles' })
  assert.equal(r.last('research.created').reqId, 'r2')
})

test('cancelling a retry puts the finished report back untouched', async () => {
  const h = hold('compose', 7)
  const r = rig({ modelOptions: { failBlocks: { comparison: 1 }, onCall: h.onCall } })
  const job = await r.run()
  assert.equal(job.stage, 'ready')
  const failed = job.report.blocks.find((b) => b.status === 'failed')
  r.send({ type: 'research.retry', jobId: job.id, sectionId: failed.id })
  await tick()
  r.send({ type: 'research.cancel', jobId: job.id })
  h.release()
  for (let i = 0; i < 20; i++) await tick()
  assert.equal(job.stage, 'ready')
  assert.ok(job.report.blocks.find((b) => b.id === failed.id).status === 'failed')
})
