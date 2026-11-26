'use strict'
/**
 * The code that runs INSIDE the globe page (injected by gev-adapter.cjs with
 * executeJavaScript). It is the only place that touches God's Eye's own
 * objects (`window.__godsEyeView`). It answers with what the globe actually
 * shows, read back after the action, never with what was asked for. It never
 * throws, never sends anything anywhere and never reads a key or a URL fragment.
 *
 * `adapterMain` is serialised with Function.prototype.toString: it must stay
 * self-contained (no closure over anything in this file).
 */

function adapterMain() {
  'use strict'
  const VERSION = 2
  if (window.__jarvisGev && window.__jarvisGev.version === VERSION) return
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const num = (n, d) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null)
  const deg = (r) => (Number.isFinite(r) ? (r * 180) / Math.PI : NaN)
  const gev = () => window.__godsEyeView
  const isReady = () => {
    const v = gev()
    try {
      return !!(v && v.viewer && v.viewer.camera && v.dataManager && v.voiceCommands && typeof v.voiceCommands.runner === 'function' && v.dataManager.getAll().length > 0 && window.Cesium)
    } catch {
      return false
    }
  }

  function readCamera() {
    const v = gev().viewer
    const C = window.Cesium
    const cam = v.camera
    const p = cam.positionCartographic
    const out = { eyeLat: num(deg(p.latitude), 5), eyeLon: num(deg(p.longitude), 5), heightM: num(p.height, 0), headingDeg: num(deg(cam.heading), 1), pitchDeg: num(deg(cam.pitch), 1), lookLat: null, lookLon: null }
    try {
      const c = v.scene.canvas
      const hit = cam.pickEllipsoid(new C.Cartesian2(c.clientWidth / 2, c.clientHeight / 2), v.scene.globe.ellipsoid)
      if (hit) {
        const k = C.Cartographic.fromCartesian(hit)
        out.lookLat = num(deg(k.latitude), 5)
        out.lookLon = num(deg(k.longitude), 5)
      }
    } catch {
      // looking at space: no look-at point
    }
    return out
  }

  const km = (aLat, aLon, bLat, bLon) => {
    const r = Math.PI / 180
    const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2
    return 12742 * Math.asin(Math.sqrt(h))
  }

  // Layers the adapter reports on (the voice allowlist; gev-catalog.cjs keeps the same list, a test compares them).
  const LAYER_IDS = ['flights', 'military', 'satellites', 'rocket-launches', 'earthquakes', 'weather-cyclones', 'wind', 'weather-radar', 'weather-satellite', 'weather-lightning', 'air-quality', 'fire-perimeters', 'drone-airspace', 'ais-live-vessels', 'traffic', 'cctv', 'radio', 'local-firms']

  /** A compact copy of God's Eye's own feed-state reading (src/data/feedState.js), from the layer's stats. */
  function feedOf(row) {
    if (!row.enabled) return 'off'
    const s = row.stats || {}
    const status = typeof s.status === 'string' ? s.status.toLowerCase() : ''
    const prior = Number(s.count) > 0 || !!s.lastUpdate
    const err = s.error || s.lastError || s.managerRefreshError
    if (['unavailable', 'offline', 'down', 'error'].includes(status)) return 'unavailable'
    if ((err || s.unavailable === true || s.available === false) && !prior) return 'unavailable'
    if (s.loading) return 'loading'
    if (s.fallback === true || status === 'fallback' || s.mode === 'sim' || /\bfallback\b/i.test(`${s.source || ''} ${s.coverage || ''}`)) return 'fallback'
    if (s.stale || status === 'stale') return 'stale'
    if (s.degraded || err || s.unavailable === true || s.available === false) return 'degraded'
    return s.partial === true ? 'partial' : 'nominal'
  }

  function layerRow(row) {
    const s = row.stats || {}
    return { id: String(row.id), name: String(row.name || row.id).slice(0, 40), enabled: !!row.enabled, feedState: feedOf(row), count: Number.isFinite(Number(s.count)) ? Number(s.count) : 0, source: String(s.source || row.source || '').slice(0, 60), ageSec: s.lastUpdate ? Math.max(0, Math.round((Date.now() - Number(s.lastUpdate)) / 1000)) : null }
  }

  function layerRows() {
    try {
      return gev().dataManager.getAll().filter((r) => LAYER_IDS.includes(r.id)).map(layerRow)
    } catch {
      return []
    }
  }

  function layerCounts() {
    try {
      const rows = gev().dataManager.getAll()
      return { layers: rows.length, enabled: rows.filter((l) => l.enabled).length }
    } catch {
      return { layers: null, enabled: null }
    }
  }

  const clip = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '')
  const cctv = () => gev().dataManager.layers.get('cctv')?.module

  function cameraCard(c) {
    return { id: clip(String(c.id ?? ''), 64), name: clip(c.name, 80), city: clip(c.city, 40), provider: clip(c.provider, 60), lat: num(c.lat, 5), lon: num(c.lon, 5), feedType: clip(c.feedType, 12), isVideo: c.isVideo === true, sourceKind: clip(c.sourceKind, 24), sourceStatus: clip(c.sourceStatus, 24), sourceLabel: clip(c.sourceLabel, 60), credit: clip(c.credit, 80) }
  }

  /** What is selected on the globe: a camera card (source-verified shape) or, tolerantly, a context-store entity. */
  function selection() {
    try {
      const a = cctv()?.getUIState?.()?.activeCamera
      if (a && a.id) return { kind: 'camera', ...cameraCard(a) }
    } catch {
      // no camera layer state
    }
    try {
      const s = window.__gevContextStore
      const id = s?.selectedEntityId
      if (!id) return null
      const e = s.entities?.get?.(id) ?? {}
      return { kind: 'entity', id: clip(String(id), 64), name: clip(e.name ?? e.label ?? e.title ?? e.displayName, 80), layerId: clip(e.layerId ?? e.layer ?? e.type ?? e.kind, 32), lat: num(Number(e.lat ?? e.latitude), 5), lon: num(Number(e.lon ?? e.longitude), 5) }
    } catch {
      return null
    }
  }

  const reply = (id, outcome, observed, reason) => ({ id, outcome, observed: observed ?? null, ...(reason ? { reason } : {}) })

  async function settled(maxMs) {
    const t0 = Date.now()
    let last = JSON.stringify(readCamera())
    let since = Date.now()
    while (Date.now() - t0 < maxMs) {
      await sleep(120)
      const now = JSON.stringify(readCamera())
      if (now !== last) {
        last = now
        since = Date.now()
      } else if (Date.now() - since >= 500) return true
    }
    return false
  }

  const notReady = (id) => reply(id, 'not_ready', null, 'globe-loading')
  const withTimeout = (p, ms) => Promise.race([Promise.resolve(p).catch(() => ({ ok: false, error: 'runner-threw' })), sleep(ms).then(() => ({ timeout: true }))])
  const run = (name, args, ms) => withTimeout(gev().voiceCommands.runner(name, args), ms)

  async function status(id) {
    if (!isReady()) return notReady(id)
    return reply(id, 'confirmed', { camera: readCamera(), ...layerCounts(), rows: layerRows(), selection: selection() })
  }

  async function flyTo(id, a) {
    if (!isReady()) return notReady(id)
    const rangeM = Number.isFinite(a.rangeM) ? a.rangeM : 200000
    const res = await run('fly_to_location', { latitude: a.lat, longitude: a.lon, rangeM, waitForArrival: true }, 25000)
    if (res && res.timeout) return reply(id, 'unconfirmed', { camera: readCamera() }, 'timed-out')
    if (res && res.ok === false) return reply(id, 'failed', { camera: readCamera() }, 'refused')
    await settled(6000)
    const camera = readCamera()
    const away = km(camera.lookLat ?? camera.eyeLat, camera.lookLon ?? camera.eyeLon, a.lat, a.lon)
    const allowed = Math.max(2, (rangeM / 1000) * 0.1)
    return reply(id, away <= allowed ? 'confirmed' : 'unconfirmed', { camera, target: { lat: a.lat, lon: a.lon, rangeM }, offTargetKm: num(away, 2) }, away <= allowed ? undefined : 'camera-not-at-target')
  }

  async function zoom(id, a) {
    if (!isReady()) return notReady(id)
    const before = readCamera()
    const res = await run('adjust_camera_zoom', { direction: a.dir, amount: a.amount }, 10000)
    if (res && res.timeout) return reply(id, 'unconfirmed', { camera: before }, 'timed-out')
    await settled(4000)
    const camera = readCamera()
    const ratio = before.heightM > 0 ? camera.heightM / before.heightM : NaN
    const moved = a.dir === 'in' ? ratio <= 0.9 : ratio >= 1.1
    const observed = { camera, before: { heightM: before.heightM } }
    if (moved) return reply(id, 'confirmed', observed)
    if (res && res.ok === false && a.dir === 'in') return reply(id, 'unconfirmed', observed, 'at-limit')
    return reply(id, res && res.ok === false ? 'failed' : 'unconfirmed', observed, res && res.ok === false ? 'refused' : 'height-unchanged')
  }

  async function home(id) {
    if (!isReady()) return notReady(id)
    const sm = gev().styleManager
    const goal = sm && sm.homeView && Number.isFinite(sm.homeView.height) ? sm.homeView : null
    const go = sm && typeof sm.returnToStart === 'function' ? Promise.resolve(sm.returnToStart()).catch(() => null) : run('zoom_to_globe', {}, 25000)
    await Promise.race([go, sleep(25000)])
    await settled(6000)
    const camera = readCamera()
    let ok = camera.heightM >= 3_000_000
    if (goal) ok = Math.abs(camera.heightM - goal.height) <= goal.height * 0.15 && Math.abs(camera.eyeLat - goal.lat) <= 5 && Math.abs(camera.eyeLon - goal.lon) <= 5
    return reply(id, ok ? 'confirmed' : 'unconfirmed', { camera }, ok ? undefined : 'camera-not-home')
  }

  async function layer(id, a) {
    if (!isReady()) return notReady(id)
    if (!LAYER_IDS.includes(a.layerId)) return reply(id, 'failed', null, 'unknown-layer')
    const res = await run('set_layer_visibility', { layerId: a.layerId, enabled: a.enabled }, 30000)
    const row = layerRows().find((r) => r.id === a.layerId) ?? null
    const observed = { layer: row, rows: layerRows() }
    if (res && res.timeout) return reply(id, 'unconfirmed', observed, 'timed-out')
    if (!row) return reply(id, 'failed', observed, 'layer-missing')
    if (res && res.ok === false && row.enabled !== a.enabled) return reply(id, 'failed', observed, 'refused')
    return reply(id, row.enabled === a.enabled ? 'confirmed' : 'unconfirmed', observed, row.enabled === a.enabled ? undefined : 'layer-not-switched')
  }

  let cameraCache = null
  /** Cameras near a point, nearest first, from the camera layer's own state (read once, cached 10 s). */
  async function cameras(id, a) {
    if (!isReady()) return notReady(id)
    const mod = cctv()
    if (!mod || typeof mod.getUIState !== 'function') return reply(id, 'failed', null, 'no-camera-layer')
    if (!gev().dataManager.isEnabled('cctv')) return reply(id, 'failed', null, 'layer-off')
    if (!cameraCache || Date.now() - cameraCache.at > 10000) {
      const ui = mod.getUIState()
      cameraCache = { at: Date.now(), list: Array.from(ui.cameras || []), total: Number.isFinite(ui.count) ? ui.count : 0, loading: !!(ui.loading && ui.loading.active) }
    }
    const near = cameraCache.list
      .map((c) => ({ c, d: km(a.lat, a.lon, Number(c.lat), Number(c.lon)) }))
      .filter((x) => Number.isFinite(x.d) && x.d <= a.radiusKm)
      .sort((p, q) => p.d - q.d)
    const foldProvider = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const eligible = near.filter((x) => (Array.isArray(a.providers) ? a.providers : []).includes(foldProvider(cameraCard(x.c).provider)))
    const list = eligible.slice(0, a.limit).map((x) => ({ ...cameraCard(x.c), distKm: num(x.d, 1) }))
    return reply(id, 'confirmed', { cameras: list, cameraTotal: cameraCache.total, cameraMatches: near.length, cameraLoading: cameraCache.loading })
  }

  async function selectCamera(id, a) {
    if (!isReady()) return notReady(id)
    const res = await run('control_cctv', { action: 'select', cameraQuery: a.cameraId }, 15000)
    await sleep(400)
    const sel = selection()
    const ok = !!sel && sel.kind === 'camera' && sel.id === a.cameraId
    if (res && res.timeout) return reply(id, 'unconfirmed', { selection: sel }, 'timed-out')
    return reply(id, ok ? 'confirmed' : res && res.ok === false ? 'failed' : 'unconfirmed', { selection: sel, camera: readCamera() }, ok ? undefined : 'camera-not-selected')
  }

  const OPS = { status, flyTo, zoom, home, layer, cameras, selectCamera }

  async function call(text) {
    let req
    try {
      req = JSON.parse(text)
    } catch {
      return reply(0, 'failed', null, 'bad-request')
    }
    const id = Number.isInteger(req.id) ? req.id : 0
    try {
      const fn = Object.hasOwn(OPS, req.op) ? OPS[req.op] : null
      return fn ? await fn(id, req) : reply(id, 'failed', null, 'unknown-op')
    } catch {
      return reply(id, 'failed', null, 'adapter-error')
    }
  }

  Object.defineProperty(window, '__jarvisGev', { value: Object.freeze({ version: VERSION, call }), enumerable: false, writable: false, configurable: true })
}

module.exports = { adapterMain }
