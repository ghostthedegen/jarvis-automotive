import type { CustomerInfo, ScanReport } from './types'

/**
 * What leaves this machine when JARVIS is asked about a scan.
 *
 * A diagnosis needs the car, not its owner. So the customer block of a report
 * — name, phone, email, address, registration — is never sent; the VIN goes
 * with its serial number masked (the first eleven characters still say the
 * maker, model line, year and plant, which is what a diagnosis can use); and
 * anything the technician types is scrubbed of the same kinds of detail
 * before it travels, since notes are exactly where a phone number ends up.
 *
 * The original file, and everything in it, stays in this browser.
 */

/** WBA0SAMPLE0000001 -> WBA0SAMPLE0****** */
export function maskVin(vin: string): string {
  return vin.length === 17 ? `${vin.slice(0, 11)}******` : '(withheld)'
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
/** UK numbers and +44, with the odd space or dash. Starts with 0 or +, so dates and mileages do not match. */
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s-]?|0)\d(?:[\s-]?\d){8,10}(?!\w)/g
/** Current-style UK plates: AB15 CDE. */
const UK_PLATE = /\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/gi
/** UK postcodes: SW1A 1AA, M1 1AE. */
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b/g
const FULL_VIN = /\b([A-HJ-NPR-Z0-9]{11})([A-HJ-NPR-Z0-9]{6})\b/g

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Remove personal details from free text before it is sent anywhere. */
export function scrub(text: string, customer: CustomerInfo | string[] = {}): string {
  let out = text
  // The customer's own details first, word for word, whatever their format.
  // Longest first, so "Jane Smith" goes whole before any shorter value nibbles
  // it. Two characters is enough for a name (李雷); a value with a Latin
  // letter or digit at its edge only matches as a whole word, so "Al" does
  // not take the "al" out of "manual".
  const values = (Array.isArray(customer) ? customer : Object.values(customer))
    .map((v) => String(v ?? '').trim())
    .filter((v) => [...v].length >= 2)
    .sort((a, b) => b.length - a.length)
  for (const v of values) {
    const pre = /^[\p{Script=Latin}\p{N}]/u.test(v) ? '(?<![\\p{L}\\p{N}])' : ''
    const post = /[\p{Script=Latin}\p{N}]$/u.test(v) ? '(?![\\p{L}\\p{N}])' : ''
    out = out.replace(new RegExp(pre + escape(v) + post, 'giu'), '[withheld]')
  }
  return out
    .replace(EMAIL, '[email withheld]')
    .replace(PHONE, '[phone withheld]')
    .replace(FULL_VIN, (_m, head: string, tail: string) => (/\d/.test(tail) && /[A-Z]/i.test(head) ? `${head}******` : _m))
    .replace(UK_PLATE, '[registration withheld]')
    .replace(POSTCODE, '[postcode withheld]')
}

/** The vehicle as it may be described to an AI service. */
export function shareableVehicle(r: ScanReport): string {
  const v = r.vehicle
  const parts = [
    [v.make, v.model].filter(Boolean).join(' '),
    v.year && `year ${v.year}`,
    v.engine && `engine ${v.engine}`,
    v.mileage && `mileage ${v.mileage}`,
    v.vin && `VIN ${maskVin(v.vin)} (serial withheld)`,
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : 'not identified in the scan'
}
