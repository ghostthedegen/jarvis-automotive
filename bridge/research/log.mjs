/**
 * The only way research writes a log line. Keys come from an allow-list and
 * values are numbers or short identifiers, so a topic, a title, a URL or a
 * line of source text cannot get in, however hostile it is. Job ids are random
 * UUIDs made by the bridge.
 */

const KEYS = new Set(['job', 'stage', 'ms', 'n_sources', 'n_blocks', 'n_findings', 'code'])
const IDENT = /^[a-z0-9_.-]{1,40}$/

let sink = (line) => console.log(line)

/** Tests capture lines here; null restores console output. */
export function setLogSink(fn) {
  sink = fn ?? ((line) => console.log(line))
}

export function logEvent(code, fields = {}) {
  const safeCode = typeof code === 'string' && IDENT.test(code) ? code : 'event'
  const parts = [safeCode]
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (!KEYS.has(key)) continue
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${key}=${Math.round(value)}`)
    else if (typeof value === 'string' && IDENT.test(value)) parts.push(`${key}=${value}`)
  }
  sink(`[research] ${parts.join(' ')}`)
}
