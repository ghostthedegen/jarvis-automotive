'use strict'
/**
 * God's Eye in JARVIS: the main-process side. Opt-in and inert: init() registers
 * nothing unless JARVIS_GEV is exactly "1", and main.cjs does not even load this
 * file otherwise.
 *
 * JARVIS runs God's Eye's globe itself, from a pinned build folder: a client
 * served on its own app://gev address and a data server in a utility process on
 * a random loopback port behind a per-launch secret. Nothing starts until the
 * God's Eye tab is first opened. One IPC channel carries a handful of fully
 * validated actions; the renderer sends numbers and layer ids only, never an
 * address, a path, a script or text. Answers describe what the globe was seen to
 * do (observed numbers), never what was merely asked. Logs carry state words only.
 */

const { createGevView } = require('./gev-view.cjs')
const { resolveGevDir, verifyBuild } = require('./gev-paths.cjs')
const { createGevServer } = require('./gev-server.cjs')
const { registerGevProtocol } = require('./gev-protocol.cjs')
const { VOICE_IDS } = require('./gev-catalog.cjs')
const { createPlaces, MAX_QUERY } = require('./gev-places.cjs')
const { authorise } = require('./gev-cameras.cjs')

const CHANNEL = 'jarvis:gev'
const STATE_CHANNEL = 'jarvis:gev-state'
const MAX_REQUEST_BYTES = 600
const MAX_RECT = 20000
const SERVER_IDLE_MS = 15 * 60 * 1000
const KEYS = {
  capabilities: [], status: [], open: [], close: [], reload: [],
  flyTo: ['lat', 'lon', 'rangeM'],
  layout: ['x', 'y', 'width', 'height', 'visible'],
  search: ['query'], choose: ['index'], zoom: ['dir', 'amount'], home: [], describe: [],
  layer: ['id', 'enabled'], cameras: ['lat', 'lon', 'radiusKm', 'limit'], selectCamera: ['id'],
}
const OPTIONAL = { flyTo: ['rangeM'], zoom: ['amount'], cameras: ['radiusKm', 'limit'] }
const QUERY = /^[\p{L}\p{N} .,'-]+$/u
const CAMERA_ID = /^[\w.:/ -]{1,64}$/
const PENDING_MS = 30_000
const REASONS = new Set(['rejected', 'invalid', 'not-built', 'corrupt', 'unsupported', 'server-failed', 'not-ready', 'refused', 'timed-out', 'adapter-error', 'globe-loading', 'camera-not-at-target', 'no-adapter', 'not-supported', 'at-limit', 'height-unchanged', 'camera-not-home', 'layer-not-switched', 'unknown-layer', 'layer-missing', 'no-camera-layer', 'layer-off', 'camera-not-selected', 'no-places', 'unknown-region', 'no-pending', 'not-found', 'not-ready', 'cameras-loading'])

const isPlain = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}
const finite = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const rectInt = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_RECT

/** Shape, range and size only. Returns a fresh object, never the caller's. */
function validateRequest(raw) {
  if (!isPlain(raw)) return { ok: false }
  let size = 0
  try {
    size = Buffer.byteLength(JSON.stringify(raw), 'utf8')
  } catch {
    return { ok: false }
  }
  if (size > MAX_REQUEST_BYTES || typeof raw.action !== 'string' || !Object.hasOwn(KEYS, raw.action)) return { ok: false }
  const optional = OPTIONAL[raw.action] ?? []
  const allowed = new Set(['action', ...KEYS[raw.action]])
  const keys = Object.keys(raw)
  if (keys.some((k) => !allowed.has(k))) return { ok: false }
  if (KEYS[raw.action].some((k) => !optional.includes(k) && !keys.includes(k))) return { ok: false }
  switch (raw.action) {
    case 'flyTo': {
      if (!finite(raw.lat, -90, 90) || !finite(raw.lon, -180, 180)) return { ok: false }
      if (raw.rangeM !== undefined && !finite(raw.rangeM, 100, 20_000_000)) return { ok: false }
      const req = { action: 'flyTo', lat: raw.lat, lon: raw.lon }
      if (raw.rangeM !== undefined) req.rangeM = raw.rangeM
      return { ok: true, req }
    }
    case 'search':
      if (typeof raw.query !== 'string' || raw.query.length === 0 || raw.query.length > MAX_QUERY || !QUERY.test(raw.query)) return { ok: false }
      return { ok: true, req: { action: 'search', query: raw.query } }
    case 'choose':
      if (!Number.isInteger(raw.index) || raw.index < 0 || raw.index > 4) return { ok: false }
      return { ok: true, req: { action: 'choose', index: raw.index } }
    case 'zoom': {
      const amount = raw.amount ?? 'little'
      if ((raw.dir !== 'in' && raw.dir !== 'out') || !['little', 'medium', 'lot'].includes(amount)) return { ok: false }
      return { ok: true, req: { action: 'zoom', dir: raw.dir, amount } }
    }
    case 'layer':
      if (!VOICE_IDS.includes(raw.id) || typeof raw.enabled !== 'boolean') return { ok: false }
      return { ok: true, req: { action: 'layer', id: raw.id, enabled: raw.enabled } }
    case 'cameras': {
      const radiusKm = raw.radiusKm ?? 25
      const limit = raw.limit ?? 20
      if (!finite(raw.lat, -90, 90) || !finite(raw.lon, -180, 180) || !finite(radiusKm, 1, 200) || !Number.isInteger(limit) || limit < 1 || limit > 50) return { ok: false }
      return { ok: true, req: { action: 'cameras', lat: raw.lat, lon: raw.lon, radiusKm, limit } }
    }
    case 'selectCamera':
      if (typeof raw.id !== 'string' || !CAMERA_ID.test(raw.id)) return { ok: false }
      return { ok: true, req: { action: 'selectCamera', id: raw.id } }
    case 'layout':
      if (![raw.x, raw.y, raw.width, raw.height].every(rectInt) || typeof raw.visible !== 'boolean') return { ok: false }
      return { ok: true, req: { action: 'layout', x: raw.x, y: raw.y, width: raw.width, height: raw.height, visible: raw.visible } }
    default:
      return { ok: true, req: { action: raw.action } }
  }
}

function createGev({ electron, getWindow, isTrusted, log = () => {}, dir, createView = createGevView, createServer = createGevServer, serverIdleMs = SERVER_IDLE_MS, register = registerGevProtocol, viewOptions = {}, places = dir ? createPlaces({ dir }) : null, now = Date.now, cameraWaitMs = 25_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { app } = electron
  let lastPushed = ''
  let opening = null
  let generation = 0
  let top = '' // a phase of its own while there is no view yet
  let reason = ''
  let verifiedDeep = false
  let idleTimer = null
  let registered = false
  let protoStats = null
  let authorisedCameraIds = new Set()
  let pending = null // the places last offered by search, for choose
  const server = dir
    ? createServer({ fork: (...a) => electron.utilityProcess.fork(...a), dir, userData: () => app.getPath('userData'), log, onState: () => push() })
    : null
  const registerProtocol = (ses) => {
    if (registered || !server) return
    registered = true
    protoStats = register({ session: ses, dir, server, fetchImpl: (...a) => electron.net.fetch(...a), log }) ?? null
  }
  const view = createView({ electron, getWindow, registerProtocol, log, onChange: () => push(), ...viewOptions })

  const phase = () => {
    if (top) return top
    if (server?.state() === 'degraded') return 'degraded'
    return view.phase()
  }
  const safeSelection = (selection) => selection?.kind === 'camera' ? (authorise([selection]).offered[0] ?? null) : selection ?? null
  const safeObserved = (observed) => observed && observed.selection !== undefined ? { ...observed, selection: safeSelection(observed.selection) } : observed
  const snap = () => {
    const v = view.snapshot()
    return { phase: phase(), camera: v.camera, rows: v.rows ?? [], selection: safeSelection(v.selection), serverState: server?.state() ?? 'stopped' }
  }

  /** A fresh, bounded reply. */
  const reply = (ok, extra = {}) => {
    const out = { ok, outcome: extra.outcome ?? (ok ? 'confirmed' : 'failed'), phase: phase(), enabled: true, built: !!dir }
    const why = extra.reason ?? (ok ? '' : reason)
    if (REASONS.has(why)) out.reason = why
    if (extra.observed) out.observed = safeObserved(extra.observed)
    if (extra.places) out.places = extra.places
    if (extra.place !== undefined) out.place = extra.place
    return out
  }

  function push() {
    armServerIdle()
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    const s = snap()
    const key = JSON.stringify(s)
    if (key === lastPushed) return
    lastPushed = key
    win.webContents.send(STATE_CHANNEL, { ...s, ts: Date.now() })
  }

  function armServerIdle() {
    if (!server) return
    const idle = !top && view.phase() === 'off' && server.state() !== 'stopped'
    if (!idle) {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
    } else if (!idleTimer) {
      idleTimer = setTimeout(() => {
        idleTimer = null
        log('info', 'gev: stopping the idle data server')
        server.stop()
      }, serverIdleMs)
      idleTimer.unref?.()
    }
  }

  const fail = (why) => {
    reason = why
    top = why === 'not-built' || why === 'corrupt' || why === 'unsupported' ? 'unavailable' : 'failed'
    push()
    return reply(false, { reason: why })
  }

  async function open(epoch) {
    if (view.isAlive() && server?.state() === 'ready') return reply(true)
    if (!dir) return fail('not-built')
    const check = verifyBuild(dir, { deep: !verifiedDeep })
    if (!check.ok) return fail(check.reason)
    verifiedDeep = true
    top = 'starting'
    reason = ''
    push()
    const started = await server.start()
    if (epoch !== generation) {
      return reply(false, { reason: 'refused' })
    }
    if (!started.ok) return fail(started.reason === 'unsupported' ? 'unsupported' : 'server-failed')
    top = ''
    const ok = view.ensure()
    push()
    return reply(ok, ok ? {} : { reason: 'refused' })
  }

  const trustedSender = (event) => {
    const win = getWindow()
    const sender = event?.sender
    return !!win && !win.isDestroyed() && sender === win.webContents && event.senderFrame === sender.mainFrame && isTrusted(event.senderFrame?.url ?? '')
  }

  const startOpen = () => {
    if (opening) return opening
    const pending = open(generation).finally(() => {
      if (opening === pending) opening = null
    })
    opening = pending
    return pending
  }

  const fromPage = (r) => reply(r.outcome === 'confirmed', { outcome: r.outcome, reason: r.reason, observed: r.observed })

  /** Offline place lookup: one place, a short list to choose from, or none. Nothing is sent to the globe yet. */
  function search(query) {
    const r = places ? places.search(query) : { kind: 'none', candidates: [], reason: 'no-places' }
    pending = r.kind === 'many' ? { candidates: r.candidates, at: now() } : null
    const list = r.candidates.map((c) => ({ name: c.name, country: c.country, lat: c.lat, lon: c.lon, rangeM: c.rangeM }))
    return reply(r.kind !== 'none', { outcome: r.kind === 'none' ? 'failed' : 'confirmed', reason: r.reason, places: { kind: r.kind, candidates: list } })
  }

  async function choose(index) {
    const ok = pending && now() - pending.at <= PENDING_MS && pending.candidates[index]
    if (!ok) {
      pending = null
      return reply(false, { reason: 'no-pending' })
    }
    const c = pending.candidates[index]
    pending = null
    const r = await dispatch({ action: 'flyTo', lat: c.lat, lon: c.lon, rangeM: c.rangeM })
    return { ...r, places: { kind: 'one', candidates: [{ name: c.name, country: c.country, lat: c.lat, lon: c.lon, rangeM: c.rangeM }] } }
  }

  /** What the globe is looking at: the camera, the selection and the nearest city (offline). */
  async function describe() {
    const r = await view.call({ op: 'status' })
    const cam = r.observed?.camera
    const lat = cam?.lookLat ?? cam?.eyeLat
    const lon = cam?.lookLon ?? cam?.eyeLon
    const place = r.outcome === 'confirmed' && places && Number.isFinite(lat) ? places.describe(lat, lon) : null
    return { ...fromPage(r), place }
  }

  /** Cameras near a point: switches the camera layer on if needed, waits for it to load, then applies the policy. */
  async function cameras(req) {
    const on = await view.call({ op: 'layer', layerId: 'cctv', enabled: true })
    if (on.outcome !== 'confirmed') return fromPage(on)
    const want = { op: 'cameras', lat: req.lat, lon: req.lon, radiusKm: req.radiusKm, limit: 50 }
    const t0 = now()
    let r = await view.call(want)
    while (r.outcome === 'confirmed' && r.observed?.cameraLoading && now() - t0 < cameraWaitMs) {
      await sleep(1000)
      r = await view.call(want)
    }
    if (r.outcome !== 'confirmed') return fromPage(r)
    const { offered, withheld } = authorise(r.observed.cameras)
    authorisedCameraIds = new Set(offered.slice(0, req.limit).map((camera) => camera.id))
    const observed = { ...r.observed, cameras: offered.slice(0, req.limit), cameraOffered: offered.length, cameraWithheld: withheld }
    return reply(true, { observed, reason: r.observed.cameraLoading ? 'cameras-loading' : undefined })
  }

  async function handle(event, raw) {
    if (!trustedSender(event)) return reply(false, { reason: 'rejected' })
    const v = validateRequest(raw)
    if (!v.ok) return reply(false, { reason: 'invalid' })
    return dispatch(v.req)
  }

  async function dispatch(req) {
    switch (req.action) {
      case 'capabilities':
        return reply(true)
      case 'status': {
        if (view.phase() !== 'ready') return reply(true)
        const r = await view.call({ op: 'status' })
        return reply(r.outcome === 'confirmed', { outcome: r.outcome, reason: r.reason, observed: r.observed })
      }
      case 'open':
        return startOpen()
      case 'close':
        generation++
        opening = null
        top = ''
        view.release()
        push()
        return reply(true)
      case 'reload':
        if (view.reload()) return reply(true)
        return startOpen()
      case 'layout':
        view.layout(req)
        return reply(true)
      case 'flyTo':
        return fromPage(await view.call({ op: 'flyTo', lat: req.lat, lon: req.lon, rangeM: req.rangeM }))
      case 'zoom':
        return fromPage(await view.call({ op: 'zoom', dir: req.dir, amount: req.amount }))
      case 'home':
        return fromPage(await view.call({ op: 'home' }))
      case 'layer':
        return fromPage(await view.call({ op: 'layer', layerId: req.id, enabled: req.enabled }))
      case 'selectCamera':
        if (!authorisedCameraIds.has(req.id)) return reply(false, { reason: 'refused' })
        return fromPage(await view.call({ op: 'selectCamera', cameraId: req.id }))
      case 'search':
        return search(req.query)
      case 'choose':
        return choose(req.index)
      case 'describe':
        return describe()
      case 'cameras':
        return cameras(req)
    }
    return reply(false, { reason: 'invalid' })
  }

  const stopAll = () => {
    generation++
    opening = null
    top = ''
    pending = null
    authorisedCameraIds.clear()
    if (idleTimer) clearTimeout(idleTimer)
    view.destroy()
    server?.stop()
  }

  return { handle, dispatch, view, server, validateRequest, stopAll, snap, protocolStats: () => protoStats }
}

/** Null (and nothing registered) unless JARVIS_GEV is exactly "1". */
function init({ electron, getWindow, isTrusted, log = () => {}, env = process.env, dir, argv = process.argv, createView, createServer, register }) {
  if (env?.JARVIS_GEV !== '1') return null
  const resolved = dir ?? resolveGevDir({ isPackaged: !!electron.app?.isPackaged, resourcesPath: process.resourcesPath ?? '', env })
  const gev = createGev({ electron, getWindow, isTrusted, log, dir: resolved || '', createView, createServer, register })
  electron.ipcMain.handle(CHANNEL, (event, raw) => gev.handle(event, raw))
  electron.app.on('before-quit', () => gev.stopAll())
  log('info', resolved ? 'gev: enabled' : 'gev: enabled, no build found')
  // Test hooks exist only for a run started with --always-ready-test=<folder>.
  const testDir = argv.map(String).find((a) => a.startsWith('--always-ready-test='))?.slice('--always-ready-test='.length)
  if (testDir) require('./gev-selftest.cjs').start({ gev, getWindow, electron, dir: testDir, log })
  return gev
}

module.exports = { CHANNEL, STATE_CHANNEL, MAX_REQUEST_BYTES, validateRequest, createGev, init, resolveGevDir }
