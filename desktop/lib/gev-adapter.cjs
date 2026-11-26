'use strict'
/**
 * Main-process side of the page adapter: injects gev-adapter-src.cjs into the
 * globe's page and calls it with plain JSON literals. Requests are rebuilt here
 * from whitelisted, clamped fields (nothing the caller sent is evaluated), and
 * every reply is copied field by field before it leaves this module.
 */

const { adapterMain } = require('./gev-adapter-src.cjs')
const { POLICY } = require('./gev-cameras.cjs')
const { VOICE_IDS } = require('./gev-catalog.cjs')

const SOURCE = `(${adapterMain.toString()})()`
const OUTCOMES = new Set(['confirmed', 'unconfirmed', 'failed', 'not_ready'])
const FEED_STATES = new Set(['off', 'nominal', 'loading', 'degraded', 'stale', 'partial', 'fallback', 'unavailable'])
const CAMERA_KEYS = ['eyeLat', 'eyeLon', 'heightM', 'headingDeg', 'pitchDeg', 'lookLat', 'lookLon']
const AMOUNTS = new Set(['little', 'medium', 'lot'])
const DEFAULT_TIMEOUT_MS = 35_000
const CAMERA_ID = /^[\w.:/ -]{1,64}$/
const MAX_ROWS = 40
const MAX_CAMERAS = 50

const finite = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const bounded = (v, lo, hi) => finite(v, lo, hi) ? v : null
const count = (v) => Number.isInteger(v) ? bounded(v, 0, 1_000_000) : null
const identifier = (v) => typeof v === 'string' && CAMERA_ID.test(v) ? v : ''
/** Printable text only, bounded. */
const str = (v, n) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e -ɏ]/g, '').trim().slice(0, n) : '')

/** A request rebuilt from known fields, or null. */
function buildRequest(id, req) {
  const op = req?.op
  if (op === 'status' || op === 'home') return { id, op }
  if (op === 'flyTo' && finite(req.lat, -90, 90) && finite(req.lon, -180, 180)) {
    const out = { id, op, lat: req.lat, lon: req.lon }
    if (req.rangeM !== undefined) {
      if (!finite(req.rangeM, 100, 20_000_000)) return null
      out.rangeM = req.rangeM
    }
    return out
  }
  if (op === 'zoom' && (req.dir === 'in' || req.dir === 'out') && AMOUNTS.has(req.amount)) return { id, op, dir: req.dir, amount: req.amount }
  if (op === 'layer' && VOICE_IDS.includes(req.layerId) && typeof req.enabled === 'boolean') return { id, op, layerId: req.layerId, enabled: req.enabled }
  if (op === 'cameras' && finite(req.lat, -90, 90) && finite(req.lon, -180, 180) && finite(req.radiusKm, 1, 200) && Number.isInteger(req.limit) && req.limit >= 1 && req.limit <= MAX_CAMERAS) {
    return { id, op, lat: req.lat, lon: req.lon, radiusKm: req.radiusKm, limit: req.limit, providers: [...POLICY.keys()] }
  }
  if (op === 'selectCamera' && typeof req.cameraId === 'string' && CAMERA_ID.test(req.cameraId)) return { id, op, cameraId: req.cameraId }
  return null
}

function cleanCamera(c) {
  if (!c || typeof c !== 'object') return null
  return Object.fromEntries(CAMERA_KEYS.map((k) => [k, bounded(c[k], k.endsWith('Lat') ? -90 : k.endsWith('Lon') ? -180 : k === 'heightM' ? 0 : -360, k.endsWith('Lat') ? 90 : k.endsWith('Lon') ? 180 : k === 'heightM' ? 1e8 : 360)]))
}

function cleanRow(r) {
  if (!r || typeof r !== 'object' || !VOICE_IDS.includes(r.id)) return null
  return { id: r.id, name: str(r.name, 40), enabled: typeof r.enabled === 'boolean' ? r.enabled : null, feedState: FEED_STATES.has(r.feedState) ? r.feedState : 'unavailable', count: count(r.count) ?? 0, source: str(r.source, 60), ageSec: bounded(r.ageSec, 0, 1e8) }
}

function cleanCard(c) {
  if (!c || typeof c !== 'object') return null
  const base = { kind: c.kind === 'camera' ? 'camera' : 'entity', id: identifier(c.id), name: str(c.name, 80), lat: bounded(c.lat, -90, 90), lon: bounded(c.lon, -180, 180) }
  if (base.kind === 'entity') return { ...base, layerId: typeof c.layerId === 'string' && /^[\w-]{1,32}$/.test(c.layerId) ? c.layerId : '' }
  return { ...base, city: str(c.city, 40), provider: str(c.provider, 60), feedType: str(c.feedType, 12), isVideo: c.isVideo === true, sourceKind: str(c.sourceKind, 24), sourceStatus: str(c.sourceStatus, 24), sourceLabel: str(c.sourceLabel, 60), credit: str(c.credit, 80) }
}

const list = (v, max, fn) => (Array.isArray(v) ? v.slice(0, max).map(fn).filter(Boolean) : [])

function cleanObserved(o) {
  const out = { camera: cleanCamera(o.camera), layers: count(o.layers), enabled: count(o.enabled), offTargetKm: bounded(o.offTargetKm, 0, 40076) }
  if (o.target && typeof o.target === 'object') out.target = { lat: bounded(o.target.lat, -90, 90), lon: bounded(o.target.lon, -180, 180), rangeM: bounded(o.target.rangeM, 0, 1e8) }
  if (o.before && typeof o.before === 'object') out.before = { heightM: bounded(o.before.heightM, 0, 1e8) }
  if (Array.isArray(o.rows)) out.rows = list(o.rows, MAX_ROWS, cleanRow)
  if (o.layer) out.layer = cleanRow(o.layer)
  if (o.selection !== undefined) out.selection = cleanCard(o.selection)
  if (Array.isArray(o.cameras)) {
    out.cameras = list(o.cameras, MAX_CAMERAS, (c) => {
      const card = cleanCard({ ...c, kind: 'camera' })
      return card ? { ...card, distKm: bounded(c.distKm, 0, 40076) } : null
    })
    out.cameraTotal = count(o.cameraTotal)
    out.cameraMatches = count(o.cameraMatches)
    out.cameraLoading = o.cameraLoading === true
  }
  return out
}

/** A fresh, bounded copy of the adapter's answer. */
function cleanResult(r, id, req) {
  const outcome = OUTCOMES.has(r?.outcome) ? r.outcome : 'failed'
  const out = { id, outcome, observed: null }
  if (r?.observed && typeof r.observed === 'object') out.observed = cleanObserved(r.observed)
  if (typeof r?.reason === 'string') out.reason = r.reason.replace(/[^\w-]/g, '').slice(0, 32)
  if (req && outcome === 'confirmed') {
    const o = out.observed
    const c = o?.camera
    let ok = false
    if (req.op === 'status') ok = !!c
    if (req.op === 'cameras') ok = Array.isArray(o?.cameras)
    if (req.op === 'flyTo' && c) {
      const lat = c.lookLat ?? c.eyeLat, lon = c.lookLon ?? c.eyeLon
      if (lat !== null && lon !== null) {
        const rad = Math.PI / 180
        const h = Math.sin((lat - req.lat) * rad / 2) ** 2 + Math.cos(lat * rad) * Math.cos(req.lat * rad) * Math.sin((lon - req.lon) * rad / 2) ** 2
        const distance = 12742 * Math.asin(Math.sqrt(Math.min(1, h)))
        o.offTargetKm = distance
        o.target = { lat: req.lat, lon: req.lon, rangeM: req.rangeM ?? 200000 }
        ok = distance <= Math.max(2, (req.rangeM ?? 200000) / 10000)
      }
    }
    if (req.op === 'zoom' && c?.heightM != null && o.before?.heightM > 0) ok = req.dir === 'in' ? c.heightM / o.before.heightM <= 0.9 : c.heightM / o.before.heightM >= 1.1
    // The pinned standalone client uses START_VIEW from src/camera.js.
    if (req.op === 'home' && c?.heightM != null && c.eyeLat != null && c.eyeLon != null) ok = Math.abs(c.heightM - 23000000) <= 23000000 * 0.15 && Math.abs(c.eyeLat - 35) <= 5 && Math.abs(c.eyeLon - (-82.5)) <= 5
    if (req.op === 'layer') ok = o?.layer?.id === req.layerId && o.layer.enabled === req.enabled
    if (req.op === 'selectCamera') ok = o?.selection?.kind === 'camera' && o.selection.id === req.cameraId
    if (!ok) { out.outcome = 'unconfirmed'; out.reason = ({ flyTo: 'camera-not-at-target', zoom: 'height-unchanged', home: 'camera-not-home', layer: 'layer-not-switched', selectCamera: 'camera-not-selected' })[req.op] ?? 'not-ready' }
    else delete out.reason
  }
  return out
}

let counter = 0

async function injectAdapter(contents) {
  await contents.executeJavaScript(SOURCE)
}

async function callAdapter(contents, req, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const id = ++counter
  const clean = buildRequest(id, req)
  if (!clean) return { id, outcome: 'failed', observed: null, reason: 'invalid' }
  let timer
  try {
    const run = contents.executeJavaScript(`window.__jarvisGev ? window.__jarvisGev.call(${JSON.stringify(JSON.stringify(clean))}) : null`)
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
      timer.unref?.()
    })
    const got = await Promise.race([run, timeout])
    if (got === 'timeout') return { id, outcome: 'unconfirmed', observed: null, reason: 'timed-out' }
    if (!got) return { id, outcome: 'not_ready', observed: null, reason: 'no-adapter' }
    return cleanResult(got, id, clean)
  } catch {
    return { id, outcome: 'failed', observed: null, reason: 'adapter-error' }
  } finally {
    clearTimeout(timer)
  }
}

module.exports = { SOURCE, buildRequest, cleanResult, injectAdapter, callAdapter }
