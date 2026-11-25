/**
 * Whether a topic may leave this computer. The same patterns as the bridge's
 * (bridge/research/sanitise.mjs), checked here first so a refused topic never
 * even reaches the socket. A topic is only ever sent when it passes both.
 */

// Free text cannot be proven free of personal data; the card shows the exact topic sent.
const PRIVATE: RegExp[] = [
  /\b(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/i, // VIN
  /\b[a-z]{2}\d{2} ?[a-z]{3}\b/i, // UK registration, current format
  /\b[A-Z]\d{1,3} ?[A-Z]{3}\b/i, // UK registration, older format
  /(?:\+44[\s.-]*(?:\(0\)[\s.-]*)?|\b0)[\s.-]*\d(?:[\s.-]*\d){8,10}\b/, // phone
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/, // postcode
  /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.?\s+[a-z][a-z'-]*/i, // person by title
  /\b(?:customer|owner|client|keeper)(?:'s)?(?:\s+(?:is|was|called|named))?\s+[a-z][a-z'-]*/i, // person by role
  /[A-Za-z]:\\/, // Windows path
  /\\\\[\w.-]+\\/, // UNC path
  /(?:^|[\s"'(])\/(?:home|Users|root|etc|var|mnt|tmp)\//, // unix path
  /\bfile:/i,
  /\b(?:https?:\/\/|www\.)\S/i, // URL
]

export const MIN_TOPIC = 3
export const MAX_TOPIC = 200

export type TopicVerdict = { ok: true; topic: string } | { ok: false; code: 'bad_topic' | 'private_topic' }

/** Control and direction characters out, one line, 3..200 characters. */
export function normaliseTopic(raw: string): string | null {
  if (/[\r\n]/.test(raw.trim())) return null
  const t = raw
    .normalize('NFKC')
    .replace(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060\ufeff]/g, '')
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length >= MIN_TOPIC && t.length <= MAX_TOPIC ? t : null
}

export const isPrivateTopic = (topic: string): boolean => PRIVATE.some((re) => re.test(topic))

export function vetTopic(raw: string): TopicVerdict {
  const topic = normaliseTopic(raw)
  if (!topic) return { ok: false, code: 'bad_topic' }
  return isPrivateTopic(topic) ? { ok: false, code: 'private_topic' } : { ok: true, topic }
}
