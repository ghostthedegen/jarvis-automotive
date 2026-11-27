import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeChild } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { createGevServer } = require('./lib/gev-server.cjs')
const { nodeOk } = require('./lib/gev-server-entry.cjs')

function setup(script, opts = {}) {
  const forks = []
  const states = []
  const server = createGevServer({
    fork: (...args) => { const child = new FakeChild(script); forks.push({ args, child }); return child },
    dir: '/build', userData: mkdtempSync(join(tmpdir(), 'jarvis-gev-ud-')), log: () => {}, env: { SystemRoot: 'C:\\Windows', GOOGLE_MAPS_API_KEY: 'key', PATH: 'p', CESIUM_ION_TOKEN: 't' },
    onState: (s) => states.push(s), startTimeoutMs: opts.timeout ?? 200,
  })
  return { server, forks, states }
}
const flush = () => new Promise(setImmediate)
const listening = { reply: (c) => { c.emit('message', { type: 'versions', node: '24.15.0' }); c.emit('message', { type: 'listening', port: 50123 }) } }

test('starts on demand, once; the secret is random per launch and keys never pass to the child', async () => {
  const t = setup(listening)
  assert.equal(t.server.state(), 'stopped')
  assert.equal(t.forks.length, 0)
  const [a, b] = await Promise.all([t.server.start(), t.server.start()])
  assert.deepEqual([a.ok, b.ok], [true, true])
  assert.equal(t.forks.length, 1)
  const env = t.forks[0].args[2].env
  assert.deepEqual(Object.keys(env).filter((k) => !k.startsWith('CCTV_')).sort(), ['GEV_SERVER_DIR', 'GEV_SERVER_SECRET', 'PATH', 'SystemRoot'])
  // Packs whose terms are not stated are switched off, and video whose licence does not cover embedding is off;
  // every camera setting passed down is an "off" and nothing else is configured.
  assert.ok(Object.keys(env).filter((k) => k.startsWith('CCTV_')).every((k) => env[k] === '0' && (/^CCTV_[A-Z0-9_]+_ENABLED$/.test(k) || k === 'CCTV_VEGVESEN_VIDEO')))
  assert.equal(env.CCTV_TFL_ENABLED, undefined)
  assert.equal(env.CCTV_TXDOT_ENABLED, '0')
  assert.equal(env.GEV_SERVER_SECRET.length, 48)
  assert.deepEqual(t.server.endpoint(), { port: 50123, secret: env.GEV_SERVER_SECRET })
  assert.equal(t.server.versions(), '24.15.0')
  t.server.stop()
  assert.equal(t.server.endpoint(), null)
  await t.server.start()
  assert.notEqual(t.forks[1].args[2].env.GEV_SERVER_SECRET, env.GEV_SERVER_SECRET)
  t.server.stop()
})

test('an unsupported runtime or a failed start is reported and not retried forever', async () => {
  const u = setup({ reply: (c) => c.emit('message', { type: 'failed', reason: 'unsupported' }) })
  assert.deepEqual(await u.server.start(), { ok: false, reason: 'unsupported' })
  assert.equal(u.server.state(), 'unsupported')
  assert.deepEqual(await u.server.start(), { ok: false, reason: 'unsupported' })
  assert.equal(u.forks.length, 1)
  const f = setup({ reply: (c) => c.emit('message', { type: 'failed', reason: 'start-failed' }) })
  assert.equal((await f.server.start()).ok, false)
  assert.equal(f.server.state(), 'degraded')
})

test('a child that never answers times out and is killed', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const t = setup({ reply: () => {} }, { timeout: 30 })
  const pending = t.server.start()
  ctx.mock.timers.tick(30)
  const r = await pending
  assert.deepEqual(r, { ok: false, reason: 'timeout' })
  assert.equal(t.forks[0].child.killed, true)
})

test('an unexpected exit restarts once, then reports degraded; a deliberate stop never restarts', async () => {
  const t = setup(listening)
  await t.server.start()
  t.forks[0].child.emit('exit', 1)
  await flush()
  assert.equal(t.forks.length, 2)
  assert.equal(t.server.state(), 'ready')
  t.forks[1].child.emit('exit', 1)
  await flush()
  assert.equal(t.forks.length, 2)
  assert.equal(t.server.state(), 'degraded')
  const s = setup(listening)
  await s.server.start()
  s.server.stop()
  await flush()
  assert.equal(s.forks.length, 1)
  assert.equal(s.server.state(), 'stopped')
})

test('a bad port in the child message is ignored', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const t = setup({ reply: (c) => { c.emit('message', { type: 'listening', port: 0 }); c.emit('message', { type: 'listening', port: 99999 }); c.emit('message', { type: 'listening', port: '80' }) } }, { timeout: 30 })
  const pending = t.server.start()
  await flush()
  ctx.mock.timers.tick(30)
  assert.equal((await pending).ok, false)
})

test('the child entry demands Node 24.14 or newer', () => {
  assert.equal(nodeOk('24.14.0'), true)
  assert.equal(nodeOk('24.22.1'), true)
  assert.equal(nodeOk('25.0.0'), true)
  assert.equal(nodeOk('24.13.9'), false)
  assert.equal(nodeOk('22.20.0'), false)
})

test('late old child messages and exit cannot change a new launch', async () => {
  const t = setup(listening)
  await t.server.start()
  const old = t.forks[0].child
  t.server.stop()
  await t.server.start()
  old.emit('message', { type: 'listening', port: 1234 })
  old.emit('exit', 0)
  assert.equal(t.server.endpoint().port, 50123)
  assert.equal(t.server.state(), 'ready')
  t.server.stop()
})

test('stop during startup invalidates late completion', async () => {
  const t = setup({ reply: () => {} })
  const pending = t.server.start()
  const child = t.forks[0].child
  t.server.stop()
  child.emit('message', { type: 'listening', port: 1234 })
  assert.equal((await pending).ok, false)
  assert.equal(t.server.state(), 'stopped')
  assert.equal(t.server.endpoint(), null)
})

test('failed startup kills and clears the still-running child before retry', async () => {
  const t = setup({ reply: (c) => c.emit('message', { type: 'failed' }) })
  await t.server.start()
  assert.equal(t.forks[0].child.killed, true)
  assert.equal(t.server.pid(), 0)
  await t.server.start()
  assert.equal(t.forks.length, 2)
  assert.equal(t.forks[1].child.killed, true)
})
