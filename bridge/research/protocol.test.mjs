import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CLIENT_TYPES, MAX_FRAME_BYTES, parseClientFrame } from './schema.mjs'
import { CLIENT_TYPES as FROM_INDEX } from './index.mjs'
import { rig, until } from './testkit.mjs'
import { createResearch } from './index.mjs'
import { createFakeModel } from './fake-model.mjs'
import { fakeSocket } from './testkit.mjs'

test('the client may send exactly six research frame types', () => {
  assert.deepEqual([...CLIENT_TYPES].sort(), ['research.cancel', 'research.create', 'research.dismiss', 'research.get', 'research.retry', 'research.status'])
  assert.equal(FROM_INDEX, CLIENT_TYPES)
})

test('valid frames parse; unknown keys, wrong types, bad ids and oversize frames do not', () => {
  const ok = (m) => parseClientFrame(m).ok
  assert.equal(ok({ type: 'research.create', reqId: 'abc-1', topic: 'Zorblax-9 hover-bikes' }), true)
  assert.equal(ok({ type: 'research.status' }), true)
  assert.equal(ok({ type: 'research.cancel', jobId: 'a1b2_c-3' }), true)
  assert.equal(ok({ type: 'research.status', extra: 1 }), false)
  assert.equal(ok({ type: 'research.create', reqId: 'ABC', topic: 'abc def' }), false)
  assert.equal(ok({ type: 'research.create', reqId: 'x', topic: 5 }), false)
  assert.equal(ok({ type: 'research.cancel', jobId: '../etc' }), false)
  assert.equal(ok({ type: 'research.retry', jobId: 'j1', sectionId: 'not an id' }), false)
  assert.equal(ok({ type: 'research.wipe' }), false)
  assert.equal(ok(null), false)
  assert.equal(parseClientFrame({ type: 'research.status' }, MAX_FRAME_BYTES + 1).ok, false)
})

test('unknown research.* and malformed frames get research.error bad_request', () => {
  const r = rig()
  assert.equal(r.research.handles('research.wipe'), true)
  assert.equal(r.research.handles('ask'), false)
  r.send({ type: 'research.wipe' })
  assert.deepEqual(r.last('research.error'), { type: 'research.error', code: 'bad_request' })
  r.send({ type: 'research.create', reqId: 'r1', topic: 'a valid topic', surprise: true })
  assert.equal(r.last('research.error').code, 'bad_request')
  r.send({ type: 'research.status' }, MAX_FRAME_BYTES + 1)
  assert.equal(r.socket.frames.filter((f) => f.type === 'research.error').length, 3)
})

test('server.mjs routes research frames to research and keeps no other hook', () => {
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.equal((src.match(/RESEARCH\.handle\(/g) ?? []).length, 1)
  assert.ok(src.includes("from './research/index.mjs'"))
})

test('create answers created, then progress, then done; the report comes only on get', async () => {
  const r = rig()
  const { jobId } = await r.create()
  assert.match(jobId, /^[0-9a-f-]{36}$/)
  await r.finished(jobId)
  assert.equal(r.socket.frames.some((f) => f.type === 'research.report'), false)
  r.send({ type: 'research.get', jobId })
  const rep = r.last('research.report')
  assert.equal(rep.jobId, jobId)
  assert.equal(rep.report.schema, 1)
  const done = r.last('research.done')
  assert.equal(done.status, 'ready')
  assert.equal(done.counts.sources, rep.report.sources.length)
})

test('progress frames carry null counts until they are known, never zero', async () => {
  const r = rig()
  await r.create()
  const first = r.socket.frames.find((f) => f.type === 'research.progress')
  assert.deepEqual(first.counts, { sourcesFound: null, sourcesCited: null, blocksReady: null, blocksTotal: null })
  assert.ok(first.seq >= 1 && typeof first.elapsedMs === 'number' && typeof first.at === 'number')
})

test('status replays a running job and reports finished ones; unknown jobs are errors', async () => {
  const r = rig()
  const { jobId } = await r.create()
  await r.finished(jobId)
  r.send({ type: 'research.status' })
  assert.equal(r.last('research.done').jobId, jobId)
  r.send({ type: 'research.get', jobId: 'missing' })
  assert.deepEqual(r.last('research.error'), { type: 'research.error', jobId: 'missing', code: 'unknown_job' })
  r.send({ type: 'research.dismiss', jobId })
  r.send({ type: 'research.get', jobId })
  assert.equal(r.last('research.error').code, 'unknown_job')
})

test('a second create while one runs is busy; topics are vetted here too', async () => {
  const r = rig({ modelOptions: { onCall: () => new Promise(() => {}) } })
  await r.create()
  r.send({ type: 'research.create', reqId: 'r2', topic: 'Nimbus quantum kettles' })
  assert.equal(r.last('research.rejected').code, 'busy')
  r.send({ type: 'research.create', reqId: 'r3', topic: '  x  ' })
  assert.equal(r.last('research.rejected').code, 'bad_topic')
  r.send({ type: 'research.dismiss', jobId: r.jobs.running().id })
  assert.equal(r.last('research.error').code, 'bad_request')
})

test('progress is throttled to four a second and sends only real changes; the last state always arrives', async () => {
  let t = 0
  const timers = []
  const socket = fakeSocket()
  const research = createResearch({
    keyed: true, env: { JARVIS_RESEARCH: 'fake' }, model: createFakeModel(), clients: () => [socket], clock: () => t, progressIntervalMs: 250,
    schedule: (fn) => { const h = { fn, unref() {} }; timers.push(h); return h },
  })
  research.handle(socket, { type: 'research.create', reqId: 'r1', topic: 'Zorblax-9 hover-bikes' }, 10)
  await until(() => research.jobs.running() === null)
  const progress = socket.frames.filter((f) => f.type === 'research.progress')
  assert.ok(progress.length <= 1, `at one instant only one frame goes out (${progress.length})`)
  for (const h of timers.splice(0)) h.fn()
  assert.ok(socket.frames.filter((f) => f.type === 'research.progress').length <= 1 + 1)
  assert.equal(socket.frames.at(-1).type, 'research.done')
})
