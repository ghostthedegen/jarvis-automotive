import { desktop } from './desktop'

/**
 * Renderer side of the optional Python snapshot check. Advisory only: it
 * never changes scan data, and every failure collapses to a state the panel
 * can word honestly. Whatever comes back over IPC is re-checked here.
 */

export type Snapshot = {
  dtcs?: string[]
  battery_voltage?: number
  coolant_c?: number
  engine_rpm?: number
}

export type Issue = { code: string; path: string; message: string }
export type ReadingState = 'ok' | 'out_of_range' | 'missing'
export type Reading = { value: number | null; unit: string; state: ReadingState }

export type SnapshotValidation =
  | { state: 'disabled' | 'unavailable' | 'timeout' | 'invalid-request' | 'malformed-reply' }
  | { state: 'ok' | 'warnings'; dtcs: string[] | null; readings: Record<string, Reading>; missing: string[]; warnings: Issue[] }
  | { state: 'invalid'; issues: Issue[] }
  /** Renderer-only: the caller aborted before the answer arrived. */
  | { state: 'cancelled' }

const SIMPLE = new Set(['disabled', 'unavailable', 'timeout', 'invalid-request', 'malformed-reply'])
const READING_KEYS = ['battery_voltage', 'coolant_c', 'engine_rpm']
const MALFORMED: SnapshotValidation = { state: 'malformed-reply' }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

function issues(v: unknown): Issue[] | null {
  if (!Array.isArray(v)) return null
  const out: Issue[] = []
  for (const i of v) {
    if (!isObj(i) || typeof i.code !== 'string' || typeof i.path !== 'string' || typeof i.message !== 'string') return null
    out.push({ code: i.code, path: i.path, message: i.message })
  }
  return out
}

function readings(v: unknown): Record<string, Reading> | null {
  if (!isObj(v)) return null
  const out: Record<string, Reading> = {}
  for (const k of READING_KEYS) {
    const r = v[k]
    if (r === undefined) continue
    if (!isObj(r) || typeof r.unit !== 'string') return null
    if (r.state !== 'ok' && r.state !== 'out_of_range' && r.state !== 'missing') return null
    if (r.value !== null && (typeof r.value !== 'number' || !Number.isFinite(r.value))) return null
    out[k] = { value: r.value, unit: r.unit, state: r.state }
  }
  return out
}

/** Exported for tests: turn anything the bridge returned into a SnapshotValidation. */
export function checkReply(raw: unknown): SnapshotValidation {
  if (!isObj(raw) || typeof raw.state !== 'string') return MALFORMED
  if (SIMPLE.has(raw.state)) return { state: raw.state as 'disabled' }
  if (raw.state === 'invalid') {
    const list = issues(raw.issues)
    return list ? { state: 'invalid', issues: list } : MALFORMED
  }
  if (raw.state !== 'ok' && raw.state !== 'warnings') return MALFORMED
  const r = readings(raw.readings)
  const w = issues(raw.warnings)
  if (!r || !w || !strs(raw.missing)) return MALFORMED
  if (raw.dtcs !== null && !strs(raw.dtcs)) return MALFORMED
  return { state: raw.state, dtcs: raw.dtcs as string[] | null, readings: r, missing: raw.missing, warnings: w }
}

/**
 * Resolves (never rejects). If `signal` aborts first the result is
 * `{ state: 'cancelled' }`; the in-flight IPC call cannot be cancelled and
 * its answer is dropped. Callers should also ignore stale results.
 */
export function validateSnapshot(snapshot: Snapshot, signal?: AbortSignal): Promise<SnapshotValidation> {
  const api = desktop()?.diagnostics
  if (!api || typeof api.validateSnapshot !== 'function') return Promise.resolve({ state: 'disabled' })
  if (signal?.aborted) return Promise.resolve({ state: 'cancelled' })
  const call = Promise.resolve()
    .then(() => api.validateSnapshot(snapshot))
    .then(checkReply, (): SnapshotValidation => ({ state: 'unavailable' }))
  if (!signal) return call
  return new Promise((resolve) => {
    const onAbort = () => resolve({ state: 'cancelled' })
    signal.addEventListener('abort', onAbort, { once: true })
    void call.then((r) => {
      signal.removeEventListener('abort', onAbort)
      resolve(r)
    })
  })
}
