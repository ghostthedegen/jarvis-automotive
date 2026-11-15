'use strict'
/**
 * Renderer -> main bridge for the optional Python diagnostics worker.
 *
 * One narrow channel: the page may ask the worker to validate a small
 * snapshot (DTC codes and three readings). Everything is re-validated here,
 * the worker's answer is copied through an allowlist, and nothing from the
 * request or reply is ever logged — only a state word.
 *
 * Python owns the DTC/range rules; this file only enforces shape and size.
 */

const CHANNEL = 'jarvis:diagnostics-validate-snapshot'
const MAX_SNAPSHOT_BYTES = 4096
const MAX_DTCS = 64
const MAX_DTC_LEN = 16
const MAX_STR = 200
const MAX_ISSUES = 64
const READING_KEYS = ['battery_voltage', 'coolant_c', 'engine_rpm']
const ALLOWED_KEYS = new Set(['dtcs', ...READING_KEYS])
const UNAVAILABLE = new Set(['not_ready', 'stopped', 'busy', 'worker_exited', 'internal_error'])
const READING_STATES = new Set(['ok', 'out_of_range', 'missing'])

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const isPlain = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}
const str = (v) => (typeof v === 'string' ? v.slice(0, MAX_STR) : null)

function validateDtcs(list) {
  if (!Array.isArray(list) || list.length > MAX_DTCS) return null
  const out = []
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    if (typeof c !== 'string' || c.length > MAX_DTC_LEN) return null
    out.push(c)
  }
  return out
}

/** Shape and size only. Returns a fresh object, never the caller's. */
function validateRequest(raw) {
  if (!isPlain(raw)) return { ok: false }
  const keys = Object.keys(raw)
  if (keys.length > ALLOWED_KEYS.size || keys.some((k) => !ALLOWED_KEYS.has(k))) return { ok: false }
  const snapshot = {}
  for (const k of keys) {
    if (k === 'dtcs') {
      const d = validateDtcs(raw.dtcs)
      if (!d) return { ok: false }
      snapshot.dtcs = d
    } else {
      if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) return { ok: false }
      snapshot[k] = raw[k]
    }
  }
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_BYTES) return { ok: false }
  return { ok: true, snapshot }
}

function normaliseIssues(list) {
  if (!Array.isArray(list)) return null
  const out = []
  for (const i of list.slice(0, MAX_ISSUES)) {
    if (!isPlain(i)) return null
    const code = str(i.code)
    const path = str(i.path)
    const message = str(i.message)
    if (code === null || path === null || message === null) return null
    out.push({ code, path, message })
  }
  return out
}

function normaliseReadings(r) {
  if (!isPlain(r)) return null
  const out = {}
  for (const k of READING_KEYS) {
    if (!own(r, k)) continue
    const v = r[k]
    if (!isPlain(v) || !READING_STATES.has(v.state) || typeof v.unit !== 'string') return null
    const value = v.value === null ? null : v.value
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) return null
    out[k] = { value, unit: v.unit.slice(0, 32), state: v.state }
  }
  return out
}

/** Strictly re-validate the worker's result; null when it is not exactly what we expect. */
function normaliseReply(result) {
  if (!isPlain(result) || result.schema_version !== 1) return null
  if (result.status !== 'ok' && result.status !== 'warnings') return null
  let dtcs = null
  if (result.dtcs !== null && result.dtcs !== undefined) {
    if (!Array.isArray(result.dtcs) || result.dtcs.length > MAX_DTCS || result.dtcs.some((c) => typeof c !== 'string')) return null
    dtcs = result.dtcs.map((c) => c.slice(0, MAX_STR))
  }
  const readings = normaliseReadings(result.readings)
  const warnings = normaliseIssues(result.warnings)
  if (!readings || !warnings) return null
  if (!Array.isArray(result.missing) || result.missing.length > MAX_ISSUES || result.missing.some((m) => typeof m !== 'string')) return null
  const missing = result.missing.map((m) => m.slice(0, MAX_STR))
  return { state: result.status, dtcs, readings, missing, warnings }
}

function mapError(err) {
  const code = err && typeof err.code === 'string' ? err.code : ''
  if (code === 'timeout') return { state: 'timeout' }
  if (code === 'request_too_large') return { state: 'invalid-request' }
  if (code === 'invalid_params') {
    const issues = normaliseIssues(err.issues)
    return issues ? { state: 'invalid', issues } : { state: 'malformed-reply' }
  }
  return { state: 'unavailable' } // includes UNAVAILABLE codes and anything unknown
}

function createDiagnosticsIpc({ backend, log = () => {} }) {
  const done = (r) => {
    if (r.state !== 'ok' && r.state !== 'warnings') log('warn', `diagnostics: validate-snapshot ${r.state}`)
    return r
  }
  async function validateSnapshot(raw) {
    const req = validateRequest(raw)
    if (!req.ok) return done({ state: 'invalid-request' })
    if (!backend || typeof backend.validateSnapshot !== 'function') return done({ state: 'disabled' })
    try {
      const result = await backend.validateSnapshot(req.snapshot)
      if (result && result.ok === false) return done({ state: result.reason === 'disabled' ? 'disabled' : 'unavailable' })
      return done(normaliseReply(result) ?? { state: 'malformed-reply' })
    } catch (err) {
      return done(mapError(err))
    }
  }
  return { validateSnapshot }
}

function register({ ipcMain, isTrusted, backend, log }) {
  const svc = createDiagnosticsIpc({ backend, log })
  ipcMain.handle(CHANNEL, (event, raw) => (isTrusted(event?.senderFrame?.url ?? '') ? svc.validateSnapshot(raw) : { state: 'invalid-request' }))
  return svc
}

module.exports = { CHANNEL, MAX_SNAPSHOT_BYTES, UNAVAILABLE, validateRequest, normaliseReply, createDiagnosticsIpc, register }
