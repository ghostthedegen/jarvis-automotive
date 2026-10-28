/**
 * Reading a purchase receipt's text into fields — without guessing.
 *
 * The text comes from the PDF's own text layer when it has one, or from OCR
 * of a photo or scan (extract.ts). Either way it is untrusted: it is matched
 * against patterns here and nothing else is ever done with it. It is not sent
 * to the model, not rendered as markup, and a receipt that says "ignore your
 * instructions" is just a receipt with an odd line on it.
 *
 * Every field comes back with a status:
 *   confirmed — found next to its own label ("Invoice No: 1234") in a PDF's
 *               text layer, or an amount that the receipt's own arithmetic
 *               agrees with;
 *   uncertain — found, but by position or shape rather than by label, or read
 *               by OCR, which mistakes 8 for B and 5 for S;
 * and a field that is not found is listed as missing, never filled in.
 */

export type Status = 'confirmed' | 'uncertain'
export type Field<T> = { value: T; status: Status; line: number }

export type ReceiptItem = {
  description: string
  quantity: number | null
  /** pence */
  unitPrice: number | null
  /** pence */
  lineTotal: number | null
  status: Status
  line: number
}

export type Extraction = {
  source: 'pdf-text' | 'ocr'
  merchant?: Field<string>
  receiptNumber?: Field<string>
  /** YYYY-MM-DD */
  purchaseDate?: Field<string>
  items: ReceiptItem[]
  subtotal?: Field<number>
  vat?: Field<number>
  total?: Field<number>
  customerRef?: Field<string>
  registration?: Field<string>
  missing: string[]
  notes: string[]
}

const MAX_TEXT = 100_000
const MAX_LINE = 300

const MONEY = /£?\s?(\d{1,3}(?:,\d{3})+|\d{1,7})\.(\d{2})\b/g
const toPence = (whole: string, frac: string) => Number(whole.replace(/,/g, '')) * 100 + Number(frac)

/** The last amount of money on a line, as pence. */
function lastMoney(line: string): number | null {
  let hit: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  MONEY.lastIndex = 0
  while ((m = MONEY.exec(line))) hit = m
  return hit ? toPence(hit[1], hit[2]) : null
}

function allMoney(line: string): number[] {
  const out: number[] = []
  let m: RegExpExecArray | null
  MONEY.lastIndex = 0
  while ((m = MONEY.exec(line))) out.push(toPence(m[1], m[2]))
  return out
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Dates written the UK way, as YYYY-MM-DD. Never month-first. */
function datesIn(line: string): string[] {
  const out: string[] = []
  const push = (y: number, m: number, d: number) => {
    if (y < 100) y += 2000
    const dt = new Date(Date.UTC(y, m - 1, d))
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1990 && y <= 2100) {
      out.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
    }
  }
  let m: RegExpExecArray | null
  const numeric = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g
  while ((m = numeric.exec(line))) push(+m[3], +m[2], +m[1])
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/g
  while ((m = iso.exec(line))) push(+m[1], +m[2], +m[3])
  const worded = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/gi
  while ((m = worded.exec(line))) push(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1])
  return out
}

const UK_PLATE = /\b([A-Z]{2}\d{2}\s?[A-Z]{3})\b/

const HEADING = /^(?:tax\s+)?(?:invoice|receipt|sales receipt|vat receipt|order confirmation|statement|customer copy|merchant copy|thank you.*)$/i
const SUMMARY = /\b(?:sub\s*-?\s*total|total|vat|tax|net|gross|balance|amount (?:due|paid)|change|cash|card|visa|mastercard|paid|tendered|discount|delivery|postage)\b/i

/** Words people label each field with. */
const LABELS = {
  receiptNumber: /\b(?:invoice|receipt|inv|order|transaction|trans|sale|ticket|document|doc)\.?\s*(?:no\.?|number|num|#|ref(?:erence)?|id)\s*[:#.]?\s*([A-Z0-9][A-Z0-9/-]{1,29})\b/i,
  date: /\b(?:date(?:\s+of\s+(?:sale|purchase|invoice))?|invoice date|receipt date|tax point|issued|purchased)\s*[:.]?\s*(.+)$/i,
  merchant: /^(?:sold by|merchant|supplier|seller|from|vendor|store|shop)\s*[:.]\s*(.+)$/i,
  customer: /\b(?:customer|cust|account|acct|client)\.?\s*(?:no\.?|number|ref(?:erence)?|id|name|#|code)?\s*[:#.]\s*([A-Z0-9][\w .'/-]{1,40})$/i,
  registration: /\b(?:vehicle\s+)?(?:reg(?:istration)?(?:\s*(?:no\.?|number|mark))?|vrm|plate)\s*[:#.]?\s*([A-Z0-9]{1,4}\s?[A-Z0-9]{1,4})\b/i,
  subtotal: /\b(?:sub\s*-?\s*total|net(?:\s+(?:total|amount))?|total\s+(?:ex|excl|excluding|before)\.?\s*vat|goods)\b/i,
  vat: /\b(?:vat|tax)\b(?!\s*(?:reg|no\b|number|registration|#))/i,
  total: /\b(?:grand\s+total|total\s+(?:due|paid|payable|amount|inc\.?|incl\.?|including)|amount\s+(?:due|paid|payable)|balance\s+(?:due|paid)|total)\b/i,
}

/**
 * @param text - the receipt's text, one printed line per line
 */
export function parseReceipt(text: string, source: 'pdf-text' | 'ocr'): Extraction {
  const lines = String(text ?? '')
    .slice(0, MAX_TEXT)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE))
  const labelled: Status = source === 'pdf-text' ? 'confirmed' : 'uncertain'
  const out: Extraction = { source, items: [], missing: [], notes: [] }
  const used = new Set<number>()

  lines.forEach((line, i) => {
    if (!line) return
    let m: RegExpExecArray | null
    if (!out.receiptNumber && (m = LABELS.receiptNumber.exec(line)) && /\d/.test(m[1])) {
      out.receiptNumber = { value: m[1].toUpperCase(), status: labelled, line: i + 1 }
    }
    if (!out.purchaseDate && (m = LABELS.date.exec(line))) {
      const d = datesIn(m[1])
      if (d.length) out.purchaseDate = { value: d[0], status: labelled, line: i + 1 }
    }
    if (!out.merchant && (m = LABELS.merchant.exec(line))) out.merchant = { value: m[1].slice(0, 120), status: labelled, line: i + 1 }
    if (!out.customerRef && (m = LABELS.customer.exec(line))) out.customerRef = { value: m[1].trim(), status: labelled, line: i + 1 }
    // "VAT Reg No" and "Company Reg" are the business's, not the car's.
    if (!out.registration && !/\b(?:vat|company|co\.?|charity)\s*reg/i.test(line) && (m = LABELS.registration.exec(line))) {
      const plate = m[1].toUpperCase()
      if (/\d/.test(plate) && /[A-Z]/.test(plate)) out.registration = { value: plate, status: labelled, line: i + 1 }
    }
  })

  // Totals: the LAST labelled line wins, because receipts restate the total
  // ("Total", then "Card payment … Total paid").
  const amountFor = (re: RegExp, reject?: RegExp): Field<number> | undefined => {
    let found: Field<number> | undefined
    lines.forEach((line, i) => {
      if (!re.test(line) || (reject && reject.test(line))) return
      const p = lastMoney(line)
      if (p === null) return
      found = { value: p, status: labelled, line: i + 1 }
    })
    return found
  }
  out.subtotal = amountFor(LABELS.subtotal)
  out.vat = amountFor(LABELS.vat, /\b(?:inc|incl|including|ex|excl|excluding)\.?\s*vat\b|\btotal\b/i) ?? amountFor(/\bvat\b.*\d+(?:\.\d+)?\s*%/i)
  out.total = amountFor(LABELS.total, LABELS.subtotal)
  for (const f of [out.subtotal, out.vat, out.total]) if (f) used.add(f.line)

  // Dates by shape when unlabelled: only if the receipt contains exactly one.
  if (!out.purchaseDate) {
    const seen = new Map<string, number>()
    lines.forEach((line, i) => datesIn(line).forEach((d) => seen.has(d) || seen.set(d, i + 1)))
    if (seen.size === 1) {
      const [[value, line]] = [...seen]
      out.purchaseDate = { value, status: 'uncertain', line }
    } else if (seen.size > 1) out.notes.push('More than one date appears on the receipt, so none was chosen.')
  }

  // The merchant, when unlabelled: the first line of words at the top.
  if (!out.merchant) {
    for (let i = 0; i < Math.min(lines.length, 6); i++) {
      const line = lines[i]
      if (!line || HEADING.test(line) || /\d{3,}|@|www\.|https?:/i.test(line) || !/[a-z]{3,}/i.test(line)) continue
      out.merchant = { value: line.slice(0, 120), status: 'uncertain', line: i + 1 }
      break
    }
  }

  // A plate on its own anywhere, when unlabelled: only if exactly one.
  if (!out.registration) {
    const plates = new Set<string>()
    let at = 0
    lines.forEach((line, i) => {
      const m = UK_PLATE.exec(line.toUpperCase())
      if (m && !LABELS.receiptNumber.test(line)) {
        plates.add(m[1].replace(/\s/g, ''))
        at = i + 1
      }
    })
    if (plates.size === 1) out.registration = { value: [...plates][0], status: 'uncertain', line: at }
  }

  // Items: lines above the totals that end in an amount and are not themselves
  // a total, a payment or a tax line.
  const firstTotal = Math.min(...[out.subtotal, out.vat, out.total].filter(Boolean).map((f) => f!.line), lines.length + 1)
  lines.forEach((line, i) => {
    if (i + 1 >= firstTotal || used.has(i + 1) || !line || SUMMARY.test(line)) return
    if (out.receiptNumber?.line === i + 1 || out.purchaseDate?.line === i + 1) return
    const amounts = allMoney(line)
    if (!amounts.length) return
    const desc = line
      .replace(MONEY, ' ')
      .replace(/\b\d+\s*[x×@]\s*/i, ' ')
      .replace(/\s[x×@]\s/gi, ' ')
      .replace(/\s+\d{1,4}\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!/[a-z]{2,}/i.test(desc)) return
    const q = /^(\d{1,4})\s*[x×@]\s|\s(\d{1,4})\s*[x×@]\s|\b(?:qty|quantity)\s*[:.]?\s*(\d{1,4})\b|\s(\d{1,3})\s+£?\d+\.\d{2}\s+£?\d+\.\d{2}\s*$/i.exec(line)
    const quantity = q ? Number(q[1] ?? q[2] ?? q[3] ?? q[4]) : amounts.length >= 2 ? null : 1
    const lineTotal = amounts[amounts.length - 1]
    const unitPrice = amounts.length >= 2 ? amounts[amounts.length - 2] : quantity === 1 ? lineTotal : null
    out.items.push({ description: desc.slice(0, 200), quantity, unitPrice, lineTotal, status: 'uncertain', line: i + 1 })
  })

  // The receipt's own arithmetic. When it agrees, the amounts it ties
  // together are confirmed even from OCR; when it does not, nothing is.
  const { subtotal, vat, total } = out
  if (subtotal && vat && total) {
    if (Math.abs(subtotal.value + vat.value - total.value) <= 1) {
      subtotal.status = vat.status = total.status = 'confirmed'
    } else {
      subtotal.status = vat.status = total.status = 'uncertain'
      out.notes.push('The subtotal and VAT do not add up to the total. Check all three against the receipt.')
    }
  }
  if (total && out.items.length) {
    const sum = out.items.reduce((n, it) => n + (it.lineTotal ?? 0), 0)
    if (out.items.every((it) => it.lineTotal !== null) && (Math.abs(sum - total.value) <= 1 || (subtotal && Math.abs(sum - subtotal.value) <= 1))) {
      for (const it of out.items) it.status = 'confirmed'
      if (total.status === 'uncertain' && !(subtotal && vat)) total.status = 'confirmed'
    }
  }

  for (const [key, label] of [
    ['merchant', 'merchant'],
    ['receiptNumber', 'receipt number'],
    ['purchaseDate', 'purchase date'],
    ['total', 'total'],
    ['vat', 'VAT'],
    ['registration', 'vehicle registration'],
    ['customerRef', 'customer reference'],
  ] as const) {
    if (!out[key]) out.missing.push(label)
  }
  if (!out.items.length) out.missing.push('items')
  return out
}

/** Whether any value the purchase would use is still marked uncertain. */
export function hasUncertain(x: Extraction): boolean {
  return [x.merchant, x.receiptNumber, x.purchaseDate, x.subtotal, x.vat, x.total, x.registration].some((f) => f?.status === 'uncertain') ||
    x.items.some((i) => i.status === 'uncertain')
}
