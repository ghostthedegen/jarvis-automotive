import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fakeElectron, pageEvent } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { createGevView, lockSession, PARTITION } = require('./lib/gev-view.cjs')
const BASE = 'app://gev'

function setup(opts = {}) {
  const registered = []
  const f = fakeElectron(opts.electron)
  const logs = []
  const view = createGevView({ electron: f.electron, getWindow: () => f.win, registerProtocol: (ses) => registered.push(ses.name), log: (l, m) => logs.push([l, m]), idleMs: 40, pollMs: 20, readyTimeoutMs: 400, ...opts.view })
  return { ...f, view, logs, registered }
}
const created = (t) => t.views[0]
const flush = () => new Promise(setImmediate)
async function advance(t, ms, step = ms) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    t.mock.timers.tick(Math.min(step, ms - elapsed))
    await flush()
  }
}

test('the view is sandboxed, has no preload, its own partition, and is muted at creation', () => {
  const t = setup()
  assert.ok(t.view.ensure())
  const v = created(t)
  const wp = v.opts.webPreferences
  assert.equal(wp.partition, PARTITION)
  assert.equal(wp.sandbox, true)
  assert.equal(wp.contextIsolation, true)
  assert.equal(wp.nodeIntegration, false)
  assert.equal(wp.webviewTag, false)
  assert.equal(wp.webSecurity, true)
  assert.equal('preload' in wp, false)
  assert.equal('additionalArguments' in wp, false)
  assert.equal(v.webContents.muted, true)
  assert.deepEqual(t.win.children, [v])
  assert.deepEqual(v.webContents.loads, [`${BASE}/index.html?embed=1`])
  assert.deepEqual(t.registered, [PARTITION], 'the app://gev handler goes on the globe session only')
})

test('every permission, device and capture request is denied on the globe partition', async () => {
  const t = setup()
  t.view.ensure()
  const ses = t.sessions.get(PARTITION)
  const perms = ['media', 'audioCapture', 'videoCapture', 'geolocation', 'notifications', 'midi', 'hid', 'serial', 'usb', 'display-capture', 'clipboard-read', 'fullscreen', 'clipboard-sanitized-write']
  for (const p of perms) {
    let granted = null
    ses.setPermissionRequestHandlerFn({}, p, (ok) => (granted = ok), { mediaTypes: ['audio'] })
    assert.equal(granted, false, p)
    assert.equal(ses.setPermissionCheckHandlerFn({}, p, BASE), false, p)
  }
  assert.equal(ses.setDevicePermissionHandlerFn({ deviceType: 'hid' }), false)
  assert.deepEqual(ses.setUSBProtectedClassesHandlerFn(), [])
  let src = 'unset'
  ses.setDisplayMediaRequestHandlerFn({}, (s) => (src = s))
  assert.deepEqual(src, {})
  assert.doesNotThrow(() => lockSession({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {} }))
})

test('navigation off the configured origin is cancelled and logged without the address', () => {
  const t = setup()
  t.view.ensure()
  const c = created(t).webContents
  for (const ev of ['will-navigate', 'will-redirect']) {
    const bad = pageEvent()
    c.emit(ev, bad, 'https://evil.example/steal?x=1')
    assert.ok(bad.prevented, ev)
    const ok = pageEvent()
    c.emit(ev, ok, `${BASE}/other`)
    assert.ok(!ok.prevented, ev)
    const lookalike = pageEvent()
    c.emit(ev, lookalike, 'app://jarvis/index.html')
    const http = pageEvent()
    c.emit(ev, http, 'http://127.0.0.1:4173/')
    assert.ok(http.prevented, ev)
    assert.ok(lookalike.prevented, ev)
  }
  const frame = Object.assign(pageEvent(), { url: 'http://evil.example/', isMainFrame: true })
  c.emit('will-frame-navigate', frame)
  assert.ok(frame.prevented)
  const sub = Object.assign(pageEvent(), { url: 'https://www.youtube.com/embed/x', isMainFrame: false })
  c.emit('will-frame-navigate', sub)
  assert.ok(!sub.prevented, 'embedded frames are not the globe leaving')
  const warns = t.logs.filter(([l]) => l === 'warn')
  assert.ok(warns.length >= 5 && warns.every(([, m]) => m === 'gev: blocked navigation'))
  assert.deepEqual(c.openHandler({ url: 'https://evil.example' }), { action: 'deny' })
})

test('only Escape and F11 are taken from the globe, and nothing is logged', () => {
  const t = setup()
  t.view.ensure()
  const c = created(t).webContents
  const esc = pageEvent()
  c.emit('before-input-event', esc, { type: 'keyDown', key: 'Escape' })
  assert.ok(esc.prevented)
  assert.equal(t.win.focused, 1)
  const f11 = pageEvent()
  c.emit('before-input-event', f11, { type: 'keyDown', key: 'F11' })
  assert.ok(f11.prevented)
  assert.equal(t.win.fullscreen, true)
  for (const key of ['a', ' ', 'Enter', 'Tab', 'F5']) {
    const e = pageEvent()
    c.emit('before-input-event', e, { type: 'keyDown', key })
    assert.ok(!e.prevented, key)
  }
  const up = pageEvent()
  c.emit('before-input-event', up, { type: 'keyUp', key: 'Escape' })
  assert.ok(!up.prevented)
  assert.deepEqual(t.logs.filter(([, m]) => /key|escape/i.test(m)), [])
})

test('bounds follow the slot, clamped to the window and scaled by zoom', () => {
  const t = setup({ electron: { zoom: 1.5, size: { width: 1000, height: 800 } } })
  t.view.ensure()
  t.view.layout({ x: 100, y: 100, width: 400, height: 300, visible: true })
  assert.deepEqual(created(t).bounds, { x: 150, y: 150, width: 600, height: 450 })
  t.view.layout({ x: 600, y: 700, width: 20000, height: 20000, visible: true })
  assert.deepEqual(created(t).bounds, { x: 900, y: 800, width: 100, height: 0 })
  assert.equal(created(t).visible, false, 'a zero-height slot hides it')
})

test('hidden window, minimise, a closed area and a modal all hide it; show brings it back', () => {
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 10, y: 10, width: 300, height: 300, visible: true })
  const v = created(t)
  assert.equal(v.visible, true)
  t.win.emit('hide')
  assert.equal(v.visible, false)
  t.win.emit('show')
  assert.equal(v.visible, true)
  t.win.emit('minimize')
  assert.equal(v.visible, false)
  t.win.emit('restore')
  assert.equal(v.visible, true)
  t.view.layout({ x: 10, y: 10, width: 300, height: 300, visible: false }) // a modal is open
  assert.equal(v.visible, false)
})

test('hidden for the idle time, the view is destroyed and a new one opens fresh', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  t.view.ensure()
  const v = created(t)
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: false })
  await advance(ctx, 80)
  assert.equal(v.webContents.destroyed, true)
  assert.equal(t.win.children.length, 0)
  assert.equal(t.view.phase(), 'off')
  t.view.ensure()
  assert.deepEqual(t.views[1].webContents.loads, [`${BASE}/index.html?embed=1`])
})

test('visible again before the timer cancels the idle close; window closed destroys', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: false })
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  await advance(ctx, 80)
  assert.equal(created(t).webContents.destroyed, false)
  t.win.emit('closed')
  assert.equal(created(t).webContents.destroyed, true)
  assert.equal(t.view.isAlive(), false)
})

test('coming back from the tray recreates a view that was closed while hidden', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  t.win.emit('hide')
  await advance(ctx, 80)
  assert.equal(t.view.isAlive(), false)
  t.win.emit('show')
  assert.equal(t.views.length, 2)
  assert.equal(t.view.isAlive(), true)
})

test('an explicit close is not undone by the window coming back', () => {
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  t.view.release()
  t.win.emit('show')
  assert.equal(t.views.length, 1)
})

const STATUS = JSON.stringify({ id: 1, outcome: 'confirmed', observed: { camera: { eyeLat: 51, eyeLon: 0, heightM: 3.1e6, headingDeg: 0, pitchDeg: -90, lookLat: 51.5, lookLon: -0.13 }, layers: 39, enabled: 4 } })

test('the adapter goes in after load, readiness waits for a confirmed status, and calls never reach an unready page', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  const c = created(t).webContents
  assert.equal((await t.view.call({ op: 'status' })).outcome, 'not_ready')
  let answers = 0
  c.scripts = [['__jarvisGev ?', () => (++answers < 3 ? { id: 1, outcome: 'not_ready', reason: 'globe-loading' } : JSON.parse(STATUS))], ['window.__jarvisGev', true]]
  c.emit('did-finish-load')
  assert.equal(t.view.phase(), 'loading')
  await advance(ctx, 200, 20)
  assert.equal(t.view.phase(), 'ready')
  assert.equal(t.view.snapshot().camera.lookLat, 51.5)
  assert.ok(c.executed.some((x) => x.includes('adapterMain') || x.includes('__jarvisGev')))
})

test('a globe that never answers is reported failed after the ready timeout', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup()
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  const c = created(t).webContents
  c.scripts = [['__jarvisGev ?', { id: 1, outcome: 'not_ready' }], ['window.__jarvisGev', true]]
  c.emit('did-finish-load')
  await advance(ctx, 440, 20)
  assert.equal(t.view.phase(), 'failed')
  assert.ok(t.logs.some(([l, m]) => l === 'warn' && m === 'gev: globe never became ready'))
})

test('a crashed page reloads once, then is reported failed', () => {
  const t = setup()
  t.view.ensure()
  const c = created(t).webContents
  c.emit('render-process-gone')
  assert.equal(c.reloaded, 1)
  c.emit('render-process-gone')
  assert.equal(t.view.phase(), 'failed')
  c.emit('did-fail-load', {}, -102, 'refused', BASE, true)
  assert.equal(t.view.phase(), 'failed')
})

test('repeated adapter injection failures reach the readiness deadline', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const t = setup({ view: { readyTimeoutMs: 40, pollMs: 10 } })
  t.view.ensure()
  t.view.layout({ x: 0, y: 0, width: 100, height: 100, visible: true })
  const c = created(t).webContents
  c.executeJavaScript = async () => { throw new Error('injection failed') }
  c.emit('did-finish-load')
  await advance(ctx, 60, 10)
  assert.equal(t.view.phase(), 'failed')
  t.view.destroy()
})
