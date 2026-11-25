/**
 * The same URL rules as the bridge (bridge/research/sanitise.mjs): http(s)
 * only, no credentials, a public-looking host name, bounded length. A source
 * is only ever opened through safeHttpUrl, and the desktop shell checks again.
 */

const PRIVATE_HOST = /(^|\.)(localhost|local|internal|home\.arpa|lan|intranet|corp)$/i

export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\u0000-\u0020\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password || !url.hostname) return null
  const host = url.hostname.toLowerCase()
  if (host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^\d+$/.test(host) || /^0x/i.test(host)) return null
  if (PRIVATE_HOST.test(host) || !host.includes('.')) return null
  return url.href
}

/** The host to show beside a source: no www, never the full URL. */
export function displayHost(raw: string): string {
  const safe = safeHttpUrl(raw)
  return safe ? new URL(safe).hostname.replace(/^www\./, '') : ''
}
