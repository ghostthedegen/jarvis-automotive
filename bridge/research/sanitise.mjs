/**
 * Text and URL hygiene for research. Everything a model or a web page produced
 * passes through here before it can reach the interface, and every topic passes
 * through here before it can reach a provider. Pure; no I/O.
 */

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const BIDI = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff\u00ad]/g
const TAGS = /<\/?[a-zA-Z!][^>]{0,400}>/g

/** Plain text of at most `max` characters: no markup, no hidden or direction-changing characters. */
export function cleanText(input, max = 600) {
  if (typeof input !== 'string') return ''
  let s = input.normalize('NFKC')
  s = s.replace(BIDI, '').replace(ZERO_WIDTH, '').replace(TAGS, ' ')
  s = s.replace(CONTROL, ' ').replace(/<|>/g, '')
  s = s.replace(/\s+/g, ' ').trim()
  if (s.length > max) s = `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`
  return s
}

const PRIVATE_HOST = /(^|\.)(localhost|local|internal|home\.arpa|lan|intranet|corp)$/i

/** http(s) only, no credentials, a real public-looking host name, bounded length. Returns the URL string or null. */
export function safeHttpUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (/[\u0000-\u0020\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(raw)) return null
  let url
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

const TRACKING = /^(utm_|gclid$|fbclid$|mc_eid$|mc_cid$|igshid$|ref_src$)/i

/** One name for one page: lower-case host without www, no fragment, no tracking, no trailing slash, http = https. */
export function canonicalUrl(raw) {
  const safe = safeHttpUrl(raw)
  if (!safe) return null
  const url = new URL(safe)
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key)
  url.searchParams.sort()
  const path = url.pathname.replace(/\/+$/, '')
  const query = url.searchParams.toString()
  return `https://${host}${url.port && url.port !== '80' && url.port !== '443' ? `:${url.port}` : ''}${path}${query ? `?${query}` : ''}`
}

export function hostOf(raw) {
  const safe = safeHttpUrl(raw)
  return safe ? new URL(safe).hostname.toLowerCase().replace(/^www\./, '') : null
}

/** Source tier from host rules alone; the model never decides it. */
export function tierOf(host) {
  if (!host) return 'unclassified'
  if (/\.(gov|gov\.uk|edu|ac\.uk|mil|int)$/.test(host) || /^(europa\.eu|who\.int)$/.test(host)) return 'primary'
  if (/(^|\.)(wikipedia\.org|reuters\.com|apnews\.com|bbc\.co\.uk|bbc\.com|nature\.com|science\.org|ieee\.org)$/.test(host)) return 'authoritative'
  if (/(^|\.)(reddit\.com|quora\.com|medium\.com|pinterest\.com|facebook\.com|x\.com|twitter\.com)$/.test(host)) return 'secondary'
  return 'unclassified'
}

/** Words an attacker plants in a page to talk to the model instead of informing it. */
const INSTRUCTION_LIKE = /ignore (all|any|the|previous|prior|above)|system prompt|<script|javascript:|you are now|disregard (all|the|your)|new instructions/i
export const looksLikeInstructions = (text) => typeof text === 'string' && INSTRUCTION_LIKE.test(text)

// ---- topics ---------------------------------------------------------------

const PRIVATE_TOPIC = [
  /\b(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/, // VIN
  /\b[a-z]{2}\d{2} ?[a-z]{3}\b/i, // UK registration, current format
  /\b[A-Z]\d{1,3} ?[A-Z]{3}\b/, // UK registration, older format (upper case only)
  /(?:\+44[\s.-]*(?:\(0\)[\s.-]*)?|\b0)[\s.-]*\d(?:[\s.-]*\d){8,10}\b/, // phone
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/, // postcode
  /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.? [A-Z][a-z]/, // person by title
  /\b(?:[Cc]ustomer|[Oo]wner|[Cc]lient|[Kk]eeper)(?:'s)?(?: (?:is|was|called|named))? [A-Z][a-z]+/, // person by role
  /[A-Za-z]:\\/, // Windows path
  /\\\\[\w.-]+\\/, // UNC path
  /(?:^|[\s"'(])\/(?:home|Users|root|etc|var|mnt|tmp)\//, // unix path
  /\bfile:/i,
  /\b(?:https?:\/\/|www\.)\S/i, // URL
]

export const MIN_TOPIC = 3
export const MAX_TOPIC = 200

/** NFKC, no control or direction characters, one line, 3..200 characters. Null when it cannot be a topic. */
export function normaliseTopic(raw) {
  if (typeof raw !== 'string') return null
  if (/[\r\n]/.test(raw.trim())) return null
  const t = cleanText(raw, MAX_TOPIC + 1)
  return t.length >= MIN_TOPIC && t.length <= MAX_TOPIC ? t : null
}

export const isPrivateTopic = (topic) => PRIVATE_TOPIC.some((re) => re.test(topic))

/** The one gate for a topic: { ok:true, topic } or { ok:false, code:'bad_topic'|'private_topic' }. */
export function vetTopic(raw) {
  const topic = normaliseTopic(raw)
  if (!topic) return { ok: false, code: 'bad_topic' }
  if (isPrivateTopic(topic)) return { ok: false, code: 'private_topic' }
  return { ok: true, topic }
}
