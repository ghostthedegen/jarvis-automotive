import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeElectron, makeBuild } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { createGev } = require('./lib/gev.cjs')
const { verifyBuild, resolveGevDir } = require('./lib/gev-paths.cjs')

const flush = () => new Promise(setImmediate)

const CAMERA = { eyeLat: 51.0, eyeLon: -0.1, heightM: 150000, headingDeg: 0, pitchDeg: -35, lookLat: 51.5075, lookLon: -0.1277 }
const FLY = 'op\\":\\"flyTo'
const STAT = 'op\\":\\"status'
const ok = (observed) => ({ id: 1, outcome: 'confirmed', observed })

function setup(opts = {}) {
  const dir = opts.dir ?? makeBuild()
  const f = fakeElectron({ child: opts.child })
  const registered = []
  const gev = createGev({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, dir, log: () => {}, register: (o) => registered.push(o), serverIdleMs: 40, viewOptions: { pollMs: 20 } })
  const event = { sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame }
  return { ...f, gev, dir, registered, call: (raw) => gev.handle(event, raw) }
}

test('open starts the data server once, makes one view and registers app://gev on its own session', async () => {
  const t = setup()
  const [a, b] = await Promise.all([t.call({ action: 'open' }), t.call({ action: 'open' })])
  assert.deepEqual([a.ok, a.phase], [true, 'loading'])
  assert.deepEqual([b.ok, b.phase], [true, 'loading'])
  assert.equal(t.forks.length, 1, 'one data server for two opens')
  assert.equal(t.views.length, 1)
  assert.equal(t.registered.length, 1)
  assert.equal(t.registered[0].session.name, 'persist:gev')
  const [, , opts] = t.forks[0].args
  assert.equal(opts.serviceName, 'JARVIS globe data')
  assert.equal(opts.stdio, 'ignore')
  assert.deepEqual(Object.keys(opts.env).filter((k) => k.startsWith('GEV_')).sort(), ['GEV_SERVER_DIR', 'GEV_SERVER_SECRET'])
  assert.ok(opts.env.GEV_SERVER_SECRET.length >= 32)
  assert.ok(!('GOOGLE_MAPS_API_KEY' in opts.env) && !('CESIUM_ION_TOKEN' in opts.env))
  for (const r of [a, b]) assert.ok(!JSON.stringify(r).includes(opts.env.GEV_SERVER_SECRET) && !JSON.stringify(r).includes('50123'))
})

test('flyTo and status report what the globe was read back doing, never what was asked', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  await t.call({ action: 'open' })
  const page = t.views[0].webContents
  t.views[0].webContents.scripts = [[FLY, ok({ camera: CAMERA, target: { lat: 51.5074, lon: -0.1278, rangeM: 150000 }, offTargetKm: 0.04, token: 'x' })], [STAT, ok({ camera: CAMERA, layers: 39, enabled: 3 })], ['window.__jarvisGev', true]]
  t.gev.view.layout({ x: 0, y: 0, width: 500, height: 400, visible: true })
  page.emit('did-finish-load')
  ctx.mock.timers.tick(20)
  await flush()
  assert.equal(t.gev.snap().phase, 'ready')
  const f = await t.call({ action: 'flyTo', lat: 51.5074, lon: -0.1278, rangeM: 150000 })
  assert.deepEqual([f.ok, f.outcome, f.observed.camera.lookLat], [true, 'confirmed', 51.5075])
  assert.ok(f.observed.offTargetKm > 0 && f.observed.offTargetKm < 0.02)
  assert.equal(JSON.stringify(f).includes('token'), false)
  assert.match(page.executed.at(-1), /op\\":\\"flyTo/)
  const s = await t.call({ action: 'status' })
  assert.equal(s.observed.camera.heightM, 150000)
  // an unconfirmed move is not ok
  page.scripts.unshift([FLY, { id: 2, outcome: 'unconfirmed', observed: { camera: CAMERA, offTargetKm: 900 }, reason: 'camera-not-at-target' }])
  const u = await t.call({ action: 'flyTo', lat: 10, lon: 10 })
  assert.deepEqual([u.ok, u.outcome, u.reason], [false, 'unconfirmed', 'camera-not-at-target'])
})

test('a data server that cannot start is reported, with no view', async () => {
  const t = setup({ child: { reply: (c) => c.emit('message', { type: 'failed', reason: 'unsupported' }) } })
  const r = await t.call({ action: 'open' })
  assert.deepEqual([r.ok, r.phase, r.reason], [false, 'unavailable', 'unsupported'])
  assert.equal(t.views.length, 0)
  const t2 = setup({ child: { reply: (c) => c.emit('message', { type: 'failed', reason: 'start-failed' }) } })
  const r2 = await t2.call({ action: 'open' })
  assert.deepEqual([r2.ok, r2.phase, r2.reason], [false, 'failed', 'server-failed'])
})

test('closing during the server start prevents the view', async () => {
  const t = setup({ child: { reply: () => {} } })
  const pending = t.call({ action: 'open' })
  await t.call({ action: 'close' })
  t.forks[0].child.emit('message', { type: 'listening', port: 50123 })
  assert.equal((await pending).ok, false)
  assert.equal(t.views.length, 0)
})

test('close stops the idle server after its timer; the quit hook kills it at once', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  await t.call({ action: 'open' })
  await t.call({ action: 'close' })
  assert.equal(t.gev.server.state(), 'ready')
  ctx.mock.timers.tick(40)
  assert.equal(t.gev.server.state(), 'stopped')
  assert.equal(t.forks[0].child.killed, true)
  const q = setup()
  await q.call({ action: 'open' })
  q.gev.stopAll()
  assert.equal(q.forks[0].child.killed, true)
  assert.equal(q.views[0].webContents.destroyed, true)
})

test('a damaged or missing build is refused before anything starts', async () => {
  const dir = makeBuild()
  writeFileSync(join(dir, 'client/assets/app.js'), 'tampered!!')
  assert.deepEqual(verifyBuild(dir, { deep: true }), { ok: false, reason: 'corrupt' })
  assert.deepEqual(verifyBuild(dir, { deep: false }), { ok: false, reason: 'corrupt' }, 'size differs too')
  writeFileSync(join(dir, 'client/assets/app.js'), 'console.log(2)')
  assert.deepEqual(verifyBuild(dir, { deep: false }), { ok: true, files: 4 })
  assert.deepEqual(verifyBuild(dir, { deep: true }), { ok: false, reason: 'corrupt' }, 'same size, other content')
  const t = setup({ dir })
  const r = await t.call({ action: 'open' })
  assert.deepEqual([r.ok, r.phase, r.reason], [false, 'unavailable', 'corrupt'])
  assert.equal(t.forks.length, 0)
  assert.deepEqual(verifyBuild('/nonexistent-folder-xyz'), { ok: false, reason: 'not-built' })
})

test('a manifest naming a file outside the folder is refused', () => {
  const dir = makeBuild()
  const m = JSON.parse(require('node:fs').readFileSync(join(dir, 'manifest.json'), 'utf8'))
  m.files['../escape.txt'] = { size: 1, sha256: 'x' }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m))
  assert.equal(verifyBuild(dir).ok, false)
})

test('where the build is found: dev override, packaged resources, beside the sources', () => {
  const dir = makeBuild()
  const exists = (p) => p.endsWith('manifest.json')
  assert.equal(resolveGevDir({ isPackaged: false, env: { JARVIS_GEV_BUILD: dir }, exists }), dir)
  assert.equal(resolveGevDir({ isPackaged: false, env: { JARVIS_GEV_BUILD: 'relative/dir' }, exists, dirname: '/x/desktop/lib' }), '/x/desktop/gev-build')
  assert.equal(resolveGevDir({ isPackaged: true, resourcesPath: '/r/resources', env: { JARVIS_GEV_BUILD: dir }, exists }).replace(/\\/g, '/'), '/r/resources/gev', 'a packaged app ignores the dev override')
  assert.equal(resolveGevDir({ isPackaged: true, resourcesPath: '/r/resources', env: {}, exists: () => false }), '')
})

test('quit while startup is pending cannot create a view or restore state', async () => {
  const t = setup({ child: { reply: () => {} } })
  const pending = t.call({ action: 'open' })
  t.gev.stopAll()
  assert.equal((await pending).ok, false)
  t.forks[0].child.emit('message', { type: 'listening', port: 50123 })
  await flush()
  assert.equal(t.views.length, 0)
  assert.equal(t.gev.server.state(), 'stopped')
})

test('a ready view reports degraded and open recovers the data server', async () => {
  const t = setup()
  await t.call({ action: 'open' })
  t.gev.view.setPhase('ready')
  t.forks[0].child.emit('exit', 1)
  await flush()
  t.forks[1].child.emit('exit', 1)
  await flush()
  assert.equal(t.gev.snap().phase, 'degraded')
  assert.equal((await t.call({ action: 'open' })).ok, true)
  assert.equal(t.gev.snap().phase, 'ready')
  assert.equal(t.forks.length, 3)
  assert.equal(t.views.length, 1)
  t.gev.stopAll()
})
