import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TRANSITIONS, createJobs, transition, isRunning } from './jobs.mjs'
import { STAGES } from './schema.mjs'
import { rig } from './testkit.mjs'

test('transition table: every edge is legal or throws, exactly as the table says', () => {
  for (const from of STAGES) {
    for (const to of STAGES) {
      const legal = TRANSITIONS[from].includes(to)
      if (legal && !(from === 'failed' && to === 'building')) assert.equal(transition(from, to), to)
      else assert.throws(() => transition(from, to), /illegal/, `${from} -> ${to}`)
    }
  }
})

test('failed -> building is legal only with evidence', () => {
  assert.throws(() => transition('failed', 'building'))
  assert.equal(transition('failed', 'building', { evidence: true }), 'building')
})

test('stages only move forward in a run', () => {
  const order = ['queued', 'planning', 'searching', 'reading', 'crosschecking', 'building', 'ready']
  const jobs = createJobs()
  const { job } = jobs.create('a topic')
  for (const s of order.slice(1)) jobs.setStage(job, s)
  assert.throws(() => jobs.setStage(job, 'planning'))
})

test('a second job is refused while one runs, and the hourly limit applies', () => {
  let t = 1_000_000
  const jobs = createJobs({ now: () => t, maxPerHour: 2 })
  const a = jobs.create('one topic')
  assert.deepEqual(jobs.create('two topic'), { ok: false, code: 'busy' })
  jobs.cancel(a.job.id)
  assert.equal(jobs.create('two topic').ok, true)
  jobs.cancel(jobs.running().id)
  assert.deepEqual(jobs.create('three topic'), { ok: false, code: 'rate_limited' })
  t += 3_600_001
  assert.equal(jobs.create('three topic').ok, true)
})

test('at most three finished reports are kept, and old ones expire', () => {
  let t = 5_000
  const jobs = createJobs({ now: () => t, maxPerHour: 99, maxRetained: 3, retainMs: 1000 })
  const ids = []
  for (let i = 0; i < 5; i++) {
    const { job } = jobs.create(`topic ${i}`)
    jobs.cancel(job.id)
    ids.push(job.id)
    t += 10
  }
  jobs.sweep()
  assert.equal(jobs.all().length, 3)
  assert.equal(jobs.get(ids[0]), null)
  t += 5000
  jobs.sweep()
  assert.equal(jobs.all().length, 0)
})

test('ready needs a verified source plus summary and findings: no results means failed no_sources', async () => {
  const { run } = rig({ modelOptions: { emptySearch: true } })
  const job = await run()
  assert.equal(job.stage, 'failed')
  assert.equal(job.code, 'no_sources')
  assert.equal(job.report, null)
})

test('a summary that cannot be built fails the job rather than shipping a hollow report', async () => {
  const { run } = rig({ modelOptions: { failBlocks: { summary: 1 } } })
  const job = await run()
  assert.equal(job.stage, 'failed')
  assert.equal(job.code, 'malformed_reply')
})

test('a full fake run walks every stage in order and ends ready', async () => {
  const r = rig()
  const created = await r.create()
  await r.finished(created.jobId)
  const stages = r.socket.frames.filter((f) => f.type === 'research.progress').map((f) => f.stage)
  const order = ['queued', 'planning', 'searching', 'reading', 'crosschecking', 'building']
  const firsts = order.map((s) => stages.indexOf(s))
  assert.ok(firsts.every((i) => i >= 0), `all stages seen: ${stages}`)
  assert.deepEqual(firsts, [...firsts].sort((a, b) => a - b))
  assert.equal(r.last('research.done').status, 'ready')
  assert.equal(isRunning(r.jobs.get(created.jobId)), false)
})

test('reads sweep expired jobs without another creation', () => {
  let now = 1000
  const jobs = createJobs({ now: () => now, retainMs: 10 })
  const { job } = jobs.create('topic')
  jobs.cancel(job.id)
  now += 11
  assert.equal(jobs.get(job.id), null)
  assert.deepEqual(jobs.all(), [])
})
