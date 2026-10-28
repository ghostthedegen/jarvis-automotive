/**
 * The single entry point the interface reaches garage records through.
 *
 * The desktop app calls it over IPC (desktop/main.cjs), the browser build over
 * the bridge's /garage route (bridge/garage.mjs). Both hand it the same
 * untrusted { op, args } and get back the same { ok, result | error } — so the
 * interface does not care which it is talking to, and neither transport gets
 * a way in that the other does not.
 *
 * Exporting to an arbitrary path is deliberately NOT an op: the page could
 * then write anywhere on disk. The desktop shell exports through a native
 * save dialog instead, and the browser build downloads the bytes.
 */

import { createGarageStore, GarageError } from './store.mjs'

const OPS = new Set([
  'status',
  'createWorkbook',
  'importWorkbook',
  'selectWorkbook',
  'exportWorkbook',
  'records',
  'search',
  'history',
  'stageReceipt',
  'receipt',
  'preview',
  'cancel',
  'commit',
  'backups',
  'restoreBackup',
])

/**
 * @param {{ root: string, log?: (level: string, msg: string) => void }} opts
 */
export function createGarageHost({ root, log = () => {} }) {
  const store = createGarageStore({ root, log })

  /** @returns {Promise<{ ok: true, result: any } | { ok: false, error: { code: string, message: string, details?: any } }>} */
  async function call(op, args) {
    if (typeof op !== 'string' || !OPS.has(op)) {
      return { ok: false, error: { code: 'invalid', message: 'Unknown garage operation.' } }
    }
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    try {
      const result =
        op === 'preview'
          ? await store.preview(a.action, { source: sourceOf(a.source) })
          : await store[op](a)
      return { ok: true, result }
    } catch (err) {
      if (err instanceof GarageError) {
        return { ok: false, error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }
      }
      // An unexpected failure: the message may carry anything, so only its
      // kind reaches the log.
      log('error', `garage: ${op} failed unexpectedly (${err?.code ?? err?.name ?? 'error'})`)
      return { ok: false, error: { code: 'io', message: 'Garage records hit an unexpected problem. Nothing was changed.' } }
    }
  }

  return { call, store }
}

const SOURCES = new Set(['chat', 'voice', 'ui', 'receipt', 'ai'])
const sourceOf = (s) => (SOURCES.has(s) ? s : 'chat')
