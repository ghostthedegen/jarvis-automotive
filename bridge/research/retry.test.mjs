import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rig, until } from './testkit.mjs'
import { isRunning } from './jobs.mjs'

const failedBlock = (job) => job.report.blocks.find((b) => b.status === 'failed')

test('a failed block leaves a ready, degraded report with the block marked failed and retryable', async () => {
  const r = rig({ modelOptions: { failBlocks: { comparison: 1 } } })
  const job = await r.run()
  assert.equal(job.stage, 'ready')
  assert.equal(job.report.degraded, true)
  const b = failedBlock(job)
  assert.equal(b.kind, 'comparison')
  assert.equal(b.error, 'malformed_reply')
  assert.equal(b.retryable, true)
  assert.equal(r.last('research.done').degraded, true)
})

test('retry rebuilds only that block and clears the degraded flag', async () => {
  const r = rig({ modelOptions: { failBlocks: { comparison: 1 } } })
  const job = await r.run()
  const before = job.report.blocks.filter((b) => b.kind !== 'comparison')
  const calls = r.fake.requests.length
  r.send({ type: 'research.retry', jobId: job.id, sectionId: failedBlock(job).id })
  await until(() => !isRunning(job) && job.report.degraded === false)
  assert.equal(r.fake.requests.length - calls, 1, 'one model call')
  assert.equal(job.report.blocks.find((b) => b.kind === 'comparison').status, 'ready')
  assert.deepEqual(job.report.blocks.filter((b) => b.kind !== 'comparison'), before)
})

test('at most two retries per section', async () => {
  const r = rig({ modelOptions: { failBlocks: { comparison: 9 } } })
  const job = await r.run()
  const id = failedBlock(job).id
  for (let i = 0; i < 2; i++) {
    r.send({ type: 'research.retry', jobId: job.id, sectionId: id })
    await until(() => !isRunning(job))
  }
  assert.equal(r.socket.frames.filter((f) => f.type === 'research.error').length, 0)
  r.send({ type: 'research.retry', jobId: job.id, sectionId: id })
  assert.equal(r.last('research.error').code, 'bad_request')
})

test('retry refuses a section that is not failed, an unknown id and an unknown job', async () => {
  const r = rig({ modelOptions: { failBlocks: { comparison: 1 } } })
  const job = await r.run()
  const ok = job.report.blocks.find((b) => b.status === 'ready')
  r.send({ type: 'research.retry', jobId: job.id, sectionId: ok.id })
  assert.equal(r.last('research.error').code, 'bad_request')
  r.send({ type: 'research.retry', jobId: job.id, sectionId: 'zz99' })
  assert.equal(r.last('research.error').code, 'bad_request')
  r.send({ type: 'research.retry', jobId: 'nope', sectionId: failedBlock(job).id })
  assert.equal(r.last('research.error').code, 'unknown_job')
})

test('retry is refused while the job is running', async () => {
  const r = rig({ modelOptions: { failBlocks: { comparison: 1 } } })
  const job = await r.run()
  const id = failedBlock(job).id
  r.send({ type: 'research.retry', jobId: job.id, sectionId: id })
  const n = r.socket.frames.length
  r.send({ type: 'research.retry', jobId: job.id, sectionId: id })
  assert.equal(r.socket.frames.slice(n).find((f) => f.type === 'research.error')?.code, 'bad_request')
  await until(() => !isRunning(job))
})

test('a failed subtopic can be searched again; the report is then rebuilt with its evidence', async () => {
  const r = rig({ modelOptions: { failSearch: { t3: 1 } }, limits: { maxSearches: 30 } })
  const job = await r.run()
  assert.equal(job.stage, 'ready')
  assert.equal(job.report.degraded, true)
  const sub = job.report.subtopics.find((s) => s.status === 'failed')
  assert.equal(sub.id, 't3')
  const before = job.report.sources.length
  r.send({ type: 'research.retry', jobId: job.id, sectionId: 't3' })
  await until(() => !isRunning(job) && job.report.degraded === false)
  assert.ok(job.report.sources.length > before)
  assert.equal(job.report.subtopics.find((s) => s.id === 't3').status, 'ready')
})

test('job-wide search allowance includes failed searches and retries', async () => {
  const r = rig({ modelOptions: { failSearch: { t3: 2 } }, limits: { maxSearches: 5 } })
  const job = await r.run()
  assert.equal(job.stage, 'ready')
  assert.equal(r.fake.requests.filter((x) => x.op === 'search').length, 4)
  r.send({ type: 'research.retry', jobId: job.id, sectionId: 't3' })
  await until(() => !isRunning(job))
  assert.equal(r.fake.requests.filter((x) => x.op === 'search').length, 5)
  r.send({ type: 'research.retry', jobId: job.id, sectionId: 't3' })
  await until(() => !isRunning(job))
  assert.equal(r.fake.requests.filter((x) => x.op === 'search').length, 5)
  assert.equal(job.work.searchesReserved, 5)
})
