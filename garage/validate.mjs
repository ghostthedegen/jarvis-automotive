/**
 * Validation and normalisation for garage records.
 *
 * Everything that reaches a workbook passes through here first, whoever wrote
 * it: the mechanic typing, the command parser, the model, or a receipt read by
 * OCR. All of it is treated as untrusted. Each function either returns a clean
 * value or throws a FieldError that names the field and says, in words a
 * mechanic can act on, what was wrong — nothing is silently coerced into
 * something it was not.
 *
 * Money is handled in integer pence so that 0.1 + 0.2 never reaches a ledger.
 * Dates are calendar dates (YYYY-MM-DD), not instants: a purchase on the 5th
 * is on the 5th wherever the PC's clock is set.
 */

export class FieldError extends Error {
  /** @param {string} field @param {string} message */
  constructor(field, message) {
    super(message)
    this.name = 'FieldError'
    this.field = field
  }
}

/** Collapses whitespace and strips control characters (tabs and newlines included). */
export function cleanText(value) {
  if (value === undefined || value === null) return ''
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Text that Excel, or anything a workbook is later exported to, could read as
 * a formula. The workbook writer always stores text as a string cell, which
 * Excel never evaluates; this is the second lock, for the day a sheet is saved
 * as CSV or a cell is copied into another program. OWASP's list, plus the
 * full-width forms some keyboards and OCR produce.
 */
const FORMULA_LEAD = /^[=+\-@\uff1d\uff0b\uff0d\uff20]/

/** Free text: cleaned, length-capped, and neutralised if it could be a formula. */
export function safeText(field, value, { max = 500, required = false } = {}) {
  const text = cleanText(value)
  if (!text) {
    if (required) throw new FieldError(field, `${label(field)} is required.`)
    return ''
  }
  if (text.length > max) throw new FieldError(field, `${label(field)} is longer than ${max} characters.`)
  return FORMULA_LEAD.test(text) ? `'${text}` : text
}

/** A person's or business's name. Letters required; no formula leads at all. */
export function personName(field, value, { required = true } = {}) {
  const text = cleanText(value)
  if (!text) {
    if (required) throw new FieldError(field, `${label(field)} is required.`)
    return ''
  }
  if (text.length > 120) throw new FieldError(field, `${label(field)} is longer than 120 characters.`)
  if (!/\p{L}/u.test(text)) throw new FieldError(field, `${label(field)} must contain letters.`)
  if (FORMULA_LEAD.test(text)) throw new FieldError(field, `${label(field)} cannot start with "${text[0]}".`)
  if (/[<>{}[\]\\|^`~$%]/.test(text)) throw new FieldError(field, `${label(field)} contains characters a name would not.`)
  return text
}

/**
 * A telephone number, kept as text so its leading zero survives. Accepts the
 * ways people write UK and international numbers — spaces, dashes, brackets,
 * a leading + — and rejects anything else rather than guessing.
 */
export function phone(field, value) {
  const text = cleanText(value)
  if (!text) return ''
  if (!/^\+?[\d\s()\-.]+$/.test(text)) throw new FieldError(field, `${label(field)} "${mask(text)}" is not a phone number.`)
  const digits = text.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    throw new FieldError(field, `${label(field)} should have between 7 and 15 digits.`)
  }
  return text.replace(/\s+/g, ' ')
}

/** Digits only, with a UK leading 0 / +44 folded together, for duplicate checks. */
export function phoneKey(value) {
  const digits = String(value ?? '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('44') && digits.length >= 11) return `0${digits.slice(2)}`
  return digits
}

export function email(field, value) {
  const text = cleanText(value).toLowerCase()
  if (!text) return ''
  if (text.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(text) || text.includes('..')) {
    throw new FieldError(field, `${label(field)} is not a valid email address.`)
  }
  return text
}

export function postcode(field, value) {
  const text = cleanText(value).toUpperCase()
  if (!text) return ''
  if (!/^[A-Z0-9][A-Z0-9 -]{1,9}$/.test(text)) throw new FieldError(field, `${label(field)} is not a postcode.`)
  return text
}

/**
 * A vehicle registration. UK plates are recognised and spaced the DVLA way
 * (current "AB12 CDE"); anything else that is 2–8 letters and digits with at
 * least one of each is kept as written, uppercased, so a foreign or
 * cherished plate is not refused for not being British.
 */
export function registration(field, value, { required = false } = {}) {
  const raw = cleanText(value).toUpperCase()
  if (!raw) {
    if (required) throw new FieldError(field, `${label(field)} is required.`)
    return ''
  }
  const compact = raw.replace(/[\s-]/g, '')
  if (!/^[A-Z0-9]{2,8}$/.test(compact) || !/[A-Z]/.test(compact) || !/\d/.test(compact)) {
    throw new FieldError(field, `"${raw}" is not a vehicle registration.`)
  }
  if (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(compact)) return `${compact.slice(0, 4)} ${compact.slice(4)}`
  if (/^[A-Z]\d{1,3}[A-Z]{3}$/.test(compact)) return `${compact.slice(0, -3)} ${compact.slice(-3)}`
  if (/^[A-Z]{3}\d{1,3}[A-Z]$/.test(compact)) return `${compact.slice(0, 3)} ${compact.slice(3)}`
  return raw.replace(/\s+/g, ' ')
}

/** Spacing and case removed, for comparing plates. */
export const regKey = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** A 17-character VIN (ISO 3779): no I, O or Q. */
export function vin(field, value) {
  const text = cleanText(value).toUpperCase().replace(/\s/g, '')
  if (!text) return ''
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(text)) throw new FieldError(field, `${label(field)} must be 17 letters and digits (no I, O or Q).`)
  return text
}

export function modelYear(field, value) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(String(value).trim())
  const max = new Date().getUTCFullYear() + 1
  if (!Number.isInteger(n) || n < 1900 || n > max) throw new FieldError(field, `${label(field)} must be a year between 1900 and ${max}.`)
  return n
}

/** Odometer reading: whole miles, written with or without separators. */
export function mileage(field, value) {
  if (value === undefined || value === null || value === '') return null
  const text = String(value).trim().toLowerCase().replace(/,/g, '').replace(/\s*(miles?|mi)$/, '')
  const k = /^(\d+(?:\.\d+)?)k$/.exec(text)
  const n = k ? Math.round(Number(k[1]) * 1000) : Number(text)
  if (!Number.isInteger(n) || n < 0 || n > 2_000_000) throw new FieldError(field, `${label(field)} must be a whole number of miles.`)
  return n
}

/**
 * Money as integer pence. "£1,234.50", "1234.5" and 1234.5 are all 123450.
 * Negative amounts are refused: a refund is its own record, not a minus sign
 * slipped into a total.
 */
export function pence(field, value, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new FieldError(field, `${label(field)} is required.`)
    return null
  }
  let text = typeof value === 'number' ? value.toFixed(2) : String(value).trim()
  text = text.replace(/^(gbp|£)\s*/i, '').replace(/\s*(gbp)$/i, '').replace(/,/g, '')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) throw new FieldError(field, `${label(field)} "${cleanText(value)}" is not an amount of money.`)
  const [whole, frac = ''] = text.split('.')
  const p = Number(whole) * 100 + Number(frac.padEnd(2, '0'))
  if (p > 10_000_000_00) throw new FieldError(field, `${label(field)} is implausibly large.`)
  return p
}

export const poundsOf = (p) => (p === null || p === undefined ? null : Math.round(p) / 100)

export const formatPounds = (p) =>
  p === null || p === undefined ? '' : `£${(p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * A calendar date as YYYY-MM-DD. Accepts ISO dates and the UK day-first forms
 * ("05/01/2024", "5 Jan 2024"). Never US month-first: "05/01/2024" is the 5th
 * of January, and anything that is not a real date (31/02) is refused.
 */
export function calendarDate(field, value, { required = false, notFuture = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new FieldError(field, `${label(field)} is required.`)
    return ''
  }
  let y, m, d
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new FieldError(field, `${label(field)} is not a date.`)
    ;[y, m, d] = [value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()]
  } else {
    const text = cleanText(value).toLowerCase()
    let hit
    if ((hit = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:t.*)?$/.exec(text))) [y, m, d] = [+hit[1], +hit[2], +hit[3]]
    else if ((hit = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text))) [d, m, y] = [+hit[1], +hit[2], +hit[3]]
    else if ((hit = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/.exec(text))) {
      ;[d, m, y] = [+hit[1], MONTHS.indexOf(hit[2]) + 1, +hit[3]]
    } else throw new FieldError(field, `${label(field)} "${cleanText(value)}" is not a date I can read. Use DD/MM/YYYY.`)
    if (y < 100) y += 2000
  }
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (!m || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new FieldError(field, `${label(field)} is not a real date.`)
  }
  if (y < 1990) throw new FieldError(field, `${label(field)} is before 1990.`)
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  if (notFuture && iso > todayIso(2)) throw new FieldError(field, `${label(field)} is in the future.`)
  return iso
}

/** Today (UTC) plus a grace of `days`, as YYYY-MM-DD. */
export function todayIso(days = 0) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

/** A record id of ours: PREFIX-XXXXXXXXXX in Crockford base 32. */
export const ID_PATTERN = /^(CUS|VEH|PUR|ACT|OP)-[0-9A-HJKMNP-TV-Z]{10}$/

export function recordId(field, value, prefix) {
  const text = cleanText(value).toUpperCase()
  if (!ID_PATTERN.test(text) || (prefix && !text.startsWith(`${prefix}-`))) {
    throw new FieldError(field, `${label(field)} "${text.slice(0, 20)}" is not a valid record id.`)
  }
  return text
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A new id. 50 random bits: a collision needs ~30 million records to be likely. */
export function newId(prefix, random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = random(10)
  let out = ''
  for (let i = 0; i < 10; i++) out += CROCKFORD[bytes[i] & 31]
  return `${prefix}-${out}`
}

/** Field names as a mechanic would say them, for messages. */
export function label(field) {
  return (
    {
      name: 'Name',
      phone: 'Phone',
      email: 'Email',
      postcode: 'Postcode',
      registration: 'Registration',
      vin: 'VIN',
      year: 'Year',
      mileage: 'Mileage',
      total: 'Total',
      vat: 'VAT',
      subtotal: 'Subtotal',
      purchaseDate: 'Purchase date',
      merchant: 'Merchant',
      receiptNumber: 'Receipt number',
    }[field] ?? field.replace(/^./, (c) => c.toUpperCase())
  )
}

/**
 * Hides most of a contact detail. Used anywhere a value might reach a log or
 * an error message that could end up in one.
 */
export function mask(value) {
  const s = String(value ?? '')
  if (s.length <= 3) return '***'
  return `${s.slice(0, 2)}${'*'.repeat(Math.min(6, s.length - 3))}${s.slice(-1)}`
}

/** Case-, accent- and spacing-insensitive form of a name, for matching. */
export function nameKey(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
