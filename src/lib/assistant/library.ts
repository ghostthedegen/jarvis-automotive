import type { Block, Result } from './blocks'
import type { DisplayTarget } from './displayCommands'

/**
 * Results JARVIS has put on screen, for "open the last report" and for
 * finding one again later.
 *
 * Two tiers. Every result of this session is kept in memory. Only finished
 * technical results — diagnoses, reports, procedures — with nothing in them
 * that looks like a person's details are also written to this browser's
 * storage, the same local storage the scan cases already use, so they are
 * there after a restart (see persistable). Plain answers, Garage Records
 * previews (a customer's name and number), error results (what the user said)
 * and anything from a turn that used Garage Records stay in this session only.
 * No audio is ever kept, and the question itself is never written down — a
 * stored result holds the answer, its title, its fault codes and the vehicle.
 */

export const LIBRARY_KEY = 'jarvis.resultLibrary.v1'
/** Results kept, newest first. */
export const LIBRARY_MAX = 30

export type Stored = Omit<Result, 'requestId'> & { requestId: '' }

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** Kinds of result that are kept after a restart: the technical ones. */
const KEPT_KINDS = new Set(['diagnosis', 'report', 'procedure'])

const PERSONAL: RegExp[] = [
  // Phone numbers: 07700 900123, +44 7700 900123, 020 7946 0018, 01632960001.
  /(?:\+44\s?\(?0?\)?|\b0)\d(?:[\s-]?\d){8,10}\b/,
  // Email addresses.
  /[\w.+-]+@[\w-]+\.[\w.-]+/,
  // UK postcodes: SW1A 1AA, M1 1AE, B33 8TH.
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/,
  // A person by title: Mr Patel, Mrs. Jones, Dr Smith.
  /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.? [A-Z][a-z]/,
  // A person by role: customer John, the owner, Mrs…, client named Sam.
  /\b(?:[Cc]ustomer|[Oo]wner|[Cc]lient|[Kk]eeper)(?:'s)?(?: (?:is|was|called|named))? [A-Z][a-z]+/,
]

/** Words in a result that look like they belong to a person rather than a car. */
export function looksPersonal(r: Result): boolean {
  const text = JSON.stringify([r.title, r.summary, r.blocks])
  return PERSONAL.some((re) => re.test(text))
}

/**
 * Whether a result may be written to storage. Only finished technical results
 * — a diagnosis, a report, a procedure — and only when nothing in them looks
 * like a person's name, number, email or address. A plain conversational
 * answer is the likeliest place for a customer's name to be repeated back, so
 * it is kept for this session only. Telling a name from a word is not
 * something a pattern can do perfectly: this errs on the side of not keeping.
 */
export function persistable(r: Result): boolean {
  return r.final && !r.sessionOnly && KEPT_KINDS.has(r.kind) && !looksPersonal(r)
}

/** A result as it is written down: no request id, no link to a conversation turn. */
function forStorage(r: Result): Stored {
  const { turnId: _turn, ...rest } = r
  void _turn
  return { ...rest, requestId: '' }
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const strs = (v: unknown) => Array.isArray(v) && v.every(isStr)
const strOrNull = (v: unknown) => v === null || isStr(v)

/** Every field a block's renderer reads, of the type it expects. */
function validBlock(x: unknown): x is Block {
  if (!x || typeof x !== 'object') return false
  const b = x as Record<string, unknown>
  if (!isStr(b.id)) return false
  switch (b.kind) {
    case 'answer':
      return isStr(b.text) && strOrNull(b.highlight) && strOrNull(b.next)
    case 'diagnosis':
      return (
        isStr(b.vehicle) && isStr(b.severity) &&
        ['codes', 'meaning', 'causes', 'checks', 'safety', 'evidence', 'status'].every((k) => strs(b[k]))
      )
    case 'report':
      return isStr(b.title) && isStr(b.summary) && strs(b.findings) && strs(b.recommendations) && strs(b.notes)
    case 'chart':
      return (
        isStr(b.title) && isStr(b.unit) && isStr(b.explanation) &&
        Array.isArray(b.t) && b.t.every(isNum) &&
        Array.isArray(b.v) && b.v.every((n) => n === null || isNum(n)) && b.t.length === b.v.length &&
        isNum(b.min) && isNum(b.max) && isNum(b.samples) && (b.latest === null || isNum(b.latest))
      )
    case 'checklist':
      return isStr(b.title) && strs(b.steps) && strs(b.safety)
    case 'sources':
      return strs(b.sources) && isStr(b.note)
    default:
      // Garage and error blocks are never stored; one found here was not written by this module.
      return false
  }
}

/** Only what this module writes is read back; anything else in the key is ignored. */
function valid(x: unknown): x is Stored {
  if (!x || typeof x !== 'object') return false
  const r = x as Record<string, unknown>
  const tags = r.tags as Record<string, unknown> | undefined
  return (
    isStr(r.id) &&
    isStr(r.title) &&
    isStr(r.summary) &&
    isNum(r.createdAt) &&
    isStr(r.kind) && KEPT_KINDS.has(r.kind) &&
    r.final === true &&
    r.sessionOnly === false &&
    (r.pinned === undefined || typeof r.pinned === 'boolean') &&
    !!tags && typeof tags === 'object' && strs(tags.codes) && isStr(tags.vehicle) &&
    Array.isArray(r.blocks) &&
    r.blocks.every(validBlock)
  )
}

export function loadLibrary(s: Storage | null = storage()): Result[] {
  try {
    const raw = s?.getItem(LIBRARY_KEY)
    if (!raw) return []
    const list = JSON.parse(raw)
    return Array.isArray(list) ? capped(list.filter((x) => valid(x) && !looksPersonal(x))) : []
  } catch {
    return []
  }
}

/** Writes the persistable results. False when storage refused (full, blocked). */
/** Newest first, every pinned result kept, the rest up to LIBRARY_MAX. */
function capped(list: Result[]): Result[] {
  let unpinned = 0
  return list.filter((r) => r.pinned || ++unpinned <= LIBRARY_MAX)
}

export function saveLibrary(results: Result[], s: Storage | null = storage()): boolean {
  if (!s) return false
  const keep = capped(results.filter(persistable)).map(forStorage)
  try {
    s.setItem(LIBRARY_KEY, JSON.stringify(keep))
    return true
  } catch {
    return false
  }
}

export function clearLibrary(s: Storage | null = storage()): void {
  try {
    s?.removeItem(LIBRARY_KEY)
  } catch {
    /* nothing stored, or storage unavailable */
  }
}

/**
 * A result added (at the front: newest first) or replaced where it already
 * is, so completing an older answer never makes it look like the latest one.
 */
export function upsert(list: Result[], r: Result): Result[] {
  const i = list.findIndex((x) => x.id === r.id)
  // Rebuilding a result as it streams never loses the pin it was given.
  if (i !== -1) return list.map((x, j) => (j === i ? (x.pinned && r.pinned === undefined ? { ...r, pinned: true } : r) : x))
  return capped([r, ...list])
}

/**
 * Pinned results are kept however many newer ones arrive. Only a result that
 * may be stored at all can be pinned: pinning never keeps customer details or
 * a plain conversational answer past this session.
 */
export function canPin(r: Result): boolean {
  return persistable(r)
}

/** Pinned results first, then newest first. */
export function libraryOrder(list: Result[]): Result[] {
  return [...list.filter((r) => r.pinned), ...list.filter((r) => !r.pinned)]
}

/** Does this result answer "the last <target>"? */
export function matchesTarget(r: Result, target: DisplayTarget): boolean {
  switch (target) {
    case 'result':
      return true
    case 'report':
      return r.kind === 'report' || r.kind === 'diagnosis'
    case 'diagnosis':
      return r.kind === 'diagnosis'
    case 'chart':
      return r.blocks.some((b) => b.kind === 'chart')
    case 'procedure':
      return r.blocks.some((b) => b.kind === 'checklist')
    case 'action':
      return r.kind === 'garage'
  }
}

/** The newest result of that kind. `list` is newest first. */
export function findLast(list: Result[], target: DisplayTarget, except?: string): Result | null {
  return list.find((r) => r.id !== except && matchesTarget(r, target)) ?? null
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** The day a query names, if it names one: today, yesterday, 12 November, 12/11. */
export function dayIn(query: string, now = new Date()): Date | null {
  const q = query.toLowerCase()
  if (/\btoday\b/.test(q)) return now
  if (/\byesterday\b/.test(q)) return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const named = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTHS.join('|')})\b`).exec(q)
  if (named) return new Date(now.getFullYear(), MONTHS.indexOf(named[2]), Number(named[1]))
  const slashed = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(q)
  if (slashed) {
    const y = slashed[3] ? Number(slashed[3].length === 2 ? `20${slashed[3]}` : slashed[3]) : now.getFullYear()
    return new Date(y, Number(slashed[2]) - 1, Number(slashed[1]))
  }
  return null
}

/**
 * Results matching a search: fault code, vehicle, words of the title, or a
 * day. Every word given must match something; newest first.
 */
export function search(list: Result[], query: string, now = new Date()): Result[] {
  const day = dayIn(query, now)
  const words = query
    .toLowerCase()
    // Dates are matched by day above; their words and numbers are not title words.
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b(?:today|yesterday|the|a|an|on|for|about|from|of|with|and|\d{1,2}(?:st|nd|rd|th)?)\b/g, ' ')
    .replace(new RegExp(String.raw`\b(?:${MONTHS.join('|')})\b`, 'g'), ' ')
    .replace(/[^a-z0-9 -]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1)
  return list.filter((r) => {
    if (day && !sameDay(new Date(r.createdAt), day)) return false
    const hay = `${r.title} ${r.tags.codes.join(' ')} ${r.tags.vehicle} ${r.kind}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
