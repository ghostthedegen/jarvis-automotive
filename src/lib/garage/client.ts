import { BRIDGE_HTTP_URL } from '../../config'
import { desktop } from '../desktop'
import type { GarageErrorInfo } from './types'

/**
 * The one way the interface reaches garage records.
 *
 * In the desktop app the workbooks are on the Windows side and this goes over
 * IPC (desktop/lib/garage.cjs). In Chrome it goes to the bridge's /garage
 * route. The host behind both is the same code (garage/host.mjs) and the
 * answer has the same shape, so nothing above this file knows the difference.
 */

type GarageApi = {
  call: (op: string, args: Record<string, unknown>) => Promise<Reply>
  exportWorkbook: () => Promise<Reply>
  openReceipt: (ref: string) => Promise<boolean>
}

type Reply = { ok: true; result: unknown } | { ok: false; error: GarageErrorInfo }

export class GarageCallError extends Error {
  info: GarageErrorInfo
  constructor(info: GarageErrorInfo) {
    super(info.message)
    this.name = 'GarageCallError'
    this.info = info
  }
}

const ipc = (): GarageApi | null => (desktop() as unknown as { garage?: GarageApi } | null)?.garage ?? null

/** Bytes cross the bridge as base64 inside JSON; see bridge/garage.mjs. */
function encode(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    let bin = ''
    for (let i = 0; i < value.length; i += 0x8000) bin += String.fromCharCode(...value.subarray(i, i + 0x8000))
    return { $bytes: btoa(bin) }
  }
  if (Array.isArray(value)) return value.map(encode)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, encode(x)]))
  return value
}

function decode(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>
    if (typeof o.$bytes === 'string' && Object.keys(o).length === 1) return Uint8Array.from(atob(o.$bytes), (c) => c.charCodeAt(0))
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]))
  }
  if (Array.isArray(value)) return value.map(decode)
  return value
}

async function overHttp(op: string, args: Record<string, unknown>): Promise<Reply> {
  let res: Response
  try {
    res = await fetch(`${BRIDGE_HTTP_URL}/garage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op, args: encode(args) }),
    })
  } catch {
    return { ok: false, error: { code: 'offline', message: 'Garage records are kept by the JARVIS bridge, which is not running. Start it and try again.' } }
  }
  if (!res.ok) return { ok: false, error: { code: 'io', message: `Garage records refused the request (HTTP ${res.status}).` } }
  return decode(await res.json()) as Reply
}

/** Calls the host; resolves with the result or throws a GarageCallError. */
export async function garage<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const api = ipc()
  const reply = api ? await api.call(op, args) : await overHttp(op, args)
  if (!reply || typeof reply !== 'object') throw new GarageCallError({ code: 'io', message: 'Garage records gave no answer.' })
  if (!reply.ok) throw new GarageCallError(reply.error)
  return reply.result as T
}

/**
 * Saves a copy of the open workbook where the mechanic chooses. The desktop
 * app shows a native Save dialog; Chrome downloads it.
 */
export async function exportWorkbook(): Promise<{ saved: boolean; name?: string }> {
  const api = ipc()
  if (api) {
    const reply = await api.exportWorkbook()
    if (!reply.ok) throw new GarageCallError(reply.error)
    const r = reply.result as { canceled?: boolean; name?: string }
    return r.canceled ? { saved: false } : { saved: true, name: r.name }
  }
  const { bytes, filename } = await garage<{ bytes: Uint8Array; filename: string }>('exportWorkbook')
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return { saved: true, name: filename }
}

/** The stored original of a receipt, for viewing. */
export async function receiptBlob(ref: string): Promise<Blob> {
  const { bytes, ext } = await garage<{ bytes: Uint8Array; ext: string }>('receipt', { ref })
  const type = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  return new Blob([bytes as BlobPart], { type })
}

/** Opens a stored receipt: in its default viewer on the desktop, in a tab in Chrome. */
export async function openReceipt(ref: string): Promise<boolean> {
  const api = ipc()
  if (api) return api.openReceipt(ref)
  const url = URL.createObjectURL(await receiptBlob(ref))
  const w = window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return !!w
}
