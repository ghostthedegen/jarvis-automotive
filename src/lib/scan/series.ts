import { parseNumber } from './numbers'
import type { Channel, Measurement, PressureRef, Quantity, Recording, Row } from './types'
import { conversion, type Conversion } from './units'

/**
 * Reading a live-data recording: a time column and the channels against it.
 *
 * We have not seen a genuine XTOOL IP919 Pro live-data export, so nothing
 * here assumes one layout. A heading can carry its unit in brackets
 * ("Boost pressure actual (hPa)"), as an underscore suffix
 * ("MAP_Actual_mbar_abs"), or on a row of its own under the headings; times
 * can be elapsed seconds, milliseconds, clock times or full date-times; and a
 * file can be wide (one column per channel) or long (one row per reading).
 *
 * Everything kept is what the file printed. A unit the heading did not give
 * stays empty, a pressure is absolute or gauge only when the heading says so,
 * and a cell that is not a number is a missing sample — counted and reported,
 * never filled in from its neighbours. Rows that cannot be placed in time are
 * left out and listed, so a damaged or cut-short file still imports with the
 * rows that are sound, and says what it lost.
 */

/** Past this many cells a recording is cut short, and says so. Keeps a case
 *  inside browser storage: a long 30-channel log is otherwise megabytes. */
export const MAX_CELLS = 250_000

// ------------------------------------------------------------------- units

type UnitDef = { unit: string; quantity: Quantity; ref?: PressureRef }

const u = (unit: string, quantity: Quantity, ref?: PressureRef): UnitDef => ({ unit, quantity, ...(ref ? { ref } : {}) })

/** Spellings seen in scan-tool exports, keyed lower-case with "_per_" and " per " as "/". */
const UNITS: Record<string, UnitDef> = {
  s: u('s', 'time'), sec: u('s', 'time'), secs: u('s', 'time'), seconds: u('s', 'time'),
  ms: u('ms', 'time'), min: u('min', 'time'),
  rpm: u('rpm', 'rotation'), '1/min': u('rpm', 'rotation'), 'u/min': u('rpm', 'rotation'), 'r/min': u('rpm', 'rotation'),
  'km/h': u('km/h', 'speed'), kmh: u('km/h', 'speed'), kph: u('km/h', 'speed'), km_h: u('km/h', 'speed'), mph: u('mph', 'speed'),
  '%': u('%', 'percent'), pct: u('%', 'percent'), percent: u('%', 'percent'),
  '°c': u('°C', 'temperature'), degc: u('°C', 'temperature'), 'deg c': u('°C', 'temperature'), deg_c: u('°C', 'temperature'),
  // Bare letters: only taken after a temperature name (see parseHeading).
  c: u('°C', 'temperature'), f: u('°F', 'temperature'),
  '°f': u('°F', 'temperature'), degf: u('°F', 'temperature'), deg_f: u('°F', 'temperature'),
  mbar: u('mbar', 'pressure'), hpa: u('hPa', 'pressure'), kpa: u('kPa', 'pressure'), pa: u('Pa', 'pressure'),
  bar: u('bar', 'pressure'), psi: u('psi', 'pressure'), inhg: u('inHg', 'pressure'), mmhg: u('mmHg', 'pressure'),
  psia: u('psi', 'pressure', 'absolute'), psig: u('psi', 'pressure', 'gauge'),
  'g/s': u('g/s', 'flow'), gps: u('g/s', 'flow'), 'g/sec': u('g/s', 'flow'), g_s: u('g/s', 'flow'),
  'kg/h': u('kg/h', 'flow'), kg_h: u('kg/h', 'flow'),
  'mg/stroke': u('mg/stroke', 'flow'), mg_stroke: u('mg/stroke', 'flow'), 'mg/hub': u('mg/stroke', 'flow'),
  'mg/str': u('mg/stroke', 'flow'), 'mg/cyl': u('mg/cyl', 'flow'), 'l/h': u('L/h', 'flow'), l_h: u('L/h', 'flow'),
  v: u('V', 'voltage'), mv: u('mV', 'voltage'), a: u('A', 'current'), ma: u('mA', 'current'),
  '°': u('°', 'angle'), deg: u('°', 'angle'), '°ca': u('°CA', 'angle'), '°crk': u('°CA', 'angle'),
  nm: u('Nm', 'other'), hz: u('Hz', 'other'), ohm: u('Ω', 'other'), 'Ω': u('Ω', 'other'), kohm: u('kΩ', 'other'),
  ppm: u('ppm', 'other'), afr: u('AFR', 'lambda'), lambda: u('lambda', 'lambda'), 'λ': u('lambda', 'lambda'),
  kw: u('kW', 'other'), w: u('W', 'other'), km: u('km', 'other'), mi: u('mi', 'other'),
}

/** Letters that are units only when nothing else could be meant, so they are
 *  never taken from a bare word ("Sensor A", "Bank C"). */
const AMBIGUOUS = new Set(['s', 'a', 'v', 'c', 'f', 'min', 'sec', 'w', 'mi', 'km', 'deg', 'pa'])

const unitKey = (s: string) =>
  s.trim().toLowerCase().replace(/\s*(?:_per_|\bper\b)\s*/g, '/').replace(/\s+/g, ' ')

/** A unit by any of its spellings, or null. */
export function lookupUnit(raw: string): UnitDef | null {
  return UNITS[unitKey(raw)] ?? null
}

const REF_WORD = /^(?:abs(?:olute)?|gauge|gage|rel(?:ative)?)\.?$/i
const refOf = (word: string): PressureRef => (/^abs/i.test(word) ? 'absolute' : 'gauge')

/**
 * A reading's own unit ("kPa", "bar abs", "(psig)") as a key: the unit, and
 * for pressure the reference it states — "bar@absolute". Null when the words
 * are not a unit.
 */
function unitKeyOf(text: string): string | null {
  const words = text.replace(/[()[\]]/g, ' ').split(/[\s,;]+/).filter(Boolean)
  const refs = words.filter((w) => REF_WORD.test(w))
  const rest = words.filter((w) => !REF_WORD.test(w)).join(' ')
  const def = rest ? lookupUnit(rest) : null
  if (!def) return null
  const ref = def.quantity !== 'pressure' ? undefined : (def.ref ?? (refs.length ? refOf(refs[0]) : undefined))
  return ref ? `${def.unit}@${ref}` : def.unit
}
/** A unit the file gave that we do not know: kept, never converted. */
const UNKNOWN = '?'
const keyUnit = (k: string) => k.split('@')[0]
const keyRef = (k: string) => k.split('@')[1] as PressureRef | undefined
const showKey = (k: string) =>
  k.startsWith(UNKNOWN) ? `"${k.slice(1)}"` : k.replace('@absolute', ' abs').replace('@gauge', ' gauge')

/** What the name says it measures, when the unit did not. Only for grouping
 *  and pairing — it never supplies a unit. */
function quantityFromName(name: string): Quantity {
  if (/\blambda\b|equivalence ratio/i.test(name)) return 'lambda'
  if (/\b(?:count|counter|cumulative|number of)\b/i.test(name)) return 'count'
  if (/\brpm\b|engine speed/i.test(name)) return 'rotation'
  if (/\b(?:pressure|map|boost|rail)\b/i.test(name)) return 'pressure'
  if (/\btemp(?:erature)?\b|\b(?:ect|iat)\b/i.test(name)) return 'temperature'
  if (/\bspeed\b/i.test(name)) return 'speed'
  if (/\b(?:volt(?:age)?s?|battery)\b/i.test(name)) return 'voltage'
  return 'other'
}

export type Heading = { name: string; unit: string; quantity: Quantity; pressure?: { ref: PressureRef; said: string } }

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * A column heading as name, unit, and — for pressure — absolute or gauge.
 * "Boost pressure actual (hPa)", "MAP_Actual_mbar_abs", "Boost [kPa abs]",
 * "Engine_RPM". A word in brackets that is not a unit ("(actual)") stays part
 * of the name.
 */
export function parseHeading(header: string): Heading {
  const h = tidy(header)
  let name = h
  let def: UnitDef | null = null
  let said = ''

  const bracket = h.match(/^(.*?)\s*[([]\s*([^()[\]]{1,24})\s*[)\]]\s*$/)
  if (bracket && bracket[1]) {
    const words = bracket[2].split(/[\s,;]+/).filter(Boolean)
    const refs = words.filter((w) => REF_WORD.test(w))
    const rest = words.filter((w) => !REF_WORD.test(w)).join(' ')
    const found = rest ? lookupUnit(rest) : null
    if (found || (!rest && refs.length)) {
      name = tidy(bracket[1])
      def = found
      if (refs.length) said = refs[0]
    }
  }

  if (!def && name === h) {
    // Suffix units: underscores always; spaces only for unambiguous units.
    const underscored = h.includes('_')
    const tokens = h.split(underscored ? /_+/ : /\s+/).filter(Boolean)
    let end = tokens.length
    let refWord = ''
    if (end > 1 && REF_WORD.test(tokens[end - 1])) {
      refWord = tokens[end - 1]
      end--
    }
    for (let n = Math.min(3, end - 1); n >= 1 && !def; n--) {
      const raw = tokens.slice(end - n, end).join(underscored ? '_' : ' ')
      const found = lookupUnit(raw) ?? (underscored ? lookupUnit(tokens.slice(end - n, end).join('/')) : null)
      if (!found) continue
      const key = unitKey(raw)
      const rest = tokens.slice(0, end - n).join(' ')
      // A lone letter is a unit only where the name leaves no doubt.
      if (key === 'c' || key === 'f') {
        if (!/\btemp(?:erature)?\b|\b(?:ect|iat|coolant|oil)\b/i.test(rest) || raw !== raw.toUpperCase()) continue
      } else if (AMBIGUOUS.has(key)) {
        if (!underscored) continue
        if (key === 's' || key === 'sec' || key === 'min') {
          if (!/\b(?:time|duration|elapsed|timestamp|t)\b/i.test(rest)) continue
        } else if (key === 'v') {
          if (raw !== 'V' && !/\b(?:volt|batt)/i.test(rest)) continue
        } else continue
      }
      def = found
      name = /^rpm$/i.test(raw) && !/\b(?:speed|rpm)\b/i.test(rest) ? `${rest} RPM` : rest
      if (refWord) said = refWord
    }
    if (!def) name = underscored ? tokens.join(' ') : h
    else if (!name) name = underscored ? tokens.join(' ') : h
    // The heading is nothing but a unit word ("RPM", "Lambda"): it is both.
    const whole = lookupUnit(h)
    if (!def && whole && !AMBIGUOUS.has(unitKey(h)) && whole.quantity !== 'time') def = whole
  }

  const unit = def?.unit ?? ''
  const quantity = def?.quantity ?? quantityFromName(name)
  const out: Heading = { name: tidy(name), unit, quantity }
  if (quantity === 'pressure') {
    if (def?.ref) out.pressure = { ref: def.ref, said: h.match(/psi[ag]/i)?.[0] ?? '' }
    else if (said) out.pressure = { ref: refOf(said), said }
    else {
      const w = h.match(/\b(abs(?:olute)?|gauge|gage|relative)\b/i)
      out.pressure = w ? { ref: refOf(w[1]), said: w[1] } : { ref: 'unstated', said: '' }
    }
  }
  return out
}

/** Seconds per unit of a time heading ("Time (s)", "Time_ms"), or null when it gives none. */
export function timeScale(header: string): number | null {
  const { unit } = parseHeading(header)
  if (unit === 's') return 1
  if (unit === 'ms') return 0.001
  if (unit === 'min') return 60
  return null
}

// -------------------------------------------------------------- timestamps

export type Stamp =
  | { kind: 'number'; n: number }
  /** Clock time in seconds since midnight; day is the date part as printed, if any. */
  | { kind: 'clock'; sec: number; abs: boolean; day: string }

const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,](\d{1,6}))?$/

function clockSeconds(raw: string): number | null {
  const m = raw.match(CLOCK)
  if (!m) return null
  const [, a, b, c, frac] = m
  const f = frac ? Number(`0.${frac}`) : 0
  // "01:05.3" is minutes and seconds; "14:05" and "14:05:01" are hours first.
  if (c === undefined && frac) return Number(a) * 60 + Number(b) + f
  const h = Number(a)
  const min = Number(b)
  const s = c === undefined ? 0 : Number(c)
  if (h > 23 || min > 59 || s > 59) return null
  return h * 3600 + min * 60 + s + f
}

/** Read a timestamp cell. Dates are only used to order samples within the file. */
export function parseStamp(raw: string): Stamp | null {
  const s = raw.trim()
  if (!s) return null
  const n = parseNumber(s)
  if (n != null) return { kind: 'number', n }
  const clock = clockSeconds(s)
  if (clock != null) return { kind: 'clock', sec: clock, abs: false, day: '' }
  // 2026-10-21 14:05:01.250, 2026-10-21T14:05:01Z — year first, unambiguous.
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T]+([\d:.,]+)\s*(Z|([+-])(\d{2}):?(\d{2}))?$/i)
  if (iso) {
    const c = clockSeconds(iso[4])
    if (c == null) return null
    const day = Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) / 1000
    if (!Number.isFinite(day)) return null
    // An offset is honoured, so stamps written in different zones still order correctly.
    const offset = iso[6] ? (iso[6] === '-' ? -1 : 1) * (Number(iso[7]) * 3600 + Number(iso[8]) * 60) : 0
    return { kind: 'clock', sec: day + c - offset, abs: true, day: '' }
  }
  // 21/10/2026 14:05:01 — day/month order unknown, so only the time is used.
  const dmy = s.match(/^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})[ T]+([\d:.,]+)$/)
  if (dmy) {
    const c = clockSeconds(dmy[2])
    return c == null ? null : { kind: 'clock', sec: c, abs: false, day: dmy[1] }
  }
  return null
}

// ----------------------------------------------------------------- builder

/** What exports write for a reading that did not arrive. A missing sample, never a zero. */
const NO_VALUE = /^(?:n\/?a|-+|—|–|null|nan|none|err(?:or)?|\?+|no data|timeout|invalid)$/i

/** Lowest, highest — without spreading, which overflows the stack on a long recording. */
export function extent(xs: Iterable<number>): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const x of xs) {
    if (x < min) min = x
    if (x > max) max = x
  }
  return { min, max }
}

/** Running count, extremes and last value, over every sample including those past the cap. */
type Tally = { count: number; min: number; max: number; last: number; lastRaw: string; at: number }
const tally = (): Tally => ({ count: 0, min: Infinity, max: -Infinity, last: 0, lastRaw: '', at: -1 })

/** "850 rpm", "1.2 bar abs" in a cell: the number, and the unit key after it when it is one. */
function readCell(raw: string): { n: number | null; unit: string } {
  const s = raw.trim()
  const n = parseNumber(s)
  if (n != null) return { n, unit: '' }
  const m = s.match(/^([-+]?\d[\d,]*(?:\.\d+)?)\s*([^\d\s].{0,15})$/)
  if (m) {
    const v = parseNumber(m[1])
    const key = unitKeyOf(m[2])
    if (v != null && key) return { n: v, unit: key }
  }
  return { n: null, unit: '' }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
const fmtNum = (v: number) => String(Number(v.toPrecision(6)))

type Col = Heading & {
  header: string
  col: number
  values: (number | null)[]
  /** The unit key of each kept cell ("rpm", "bar@absolute"), '' when the cell had none. */
  units: string[]
  /** Each kept cell that gave a unit, as printed, by sample index. */
  printed: Map<number, string>
  /** See Channel.original. */
  original: Record<number, string>
  invalid: number
  /** Every sample, kept or not, by the unit its cell printed. */
  tallies: Map<string, Tally>
}

/** "rows 4, 9, 12 and 3 more" */
function rowList(lines: number[], max = 6): string {
  const shown = lines.slice(0, max).join(', ')
  return lines.length > max ? `${shown} and ${lines.length - max} more` : shown
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ch'

export type SeriesResult = { recording: Recording; summaries: Measurement[] }

/**
 * Collects the rows of one wide time-series table. parse.ts finds the header
 * and feeds every row after it here until add() says the table has ended.
 */
export class SeriesBuilder {
  private cols: Col[]
  private t: number[] = []
  private lines: number[] = []
  private scale: number | null
  private format: 'elapsed' | 'clock' | null = null
  private first = ''
  private origin = 0
  private prev: number | null = null
  private day = ''
  private dayOffset = 0
  private badTime: number[] = []
  private mixed: number[] = []
  private short: number[] = []
  private backwards: number[] = []
  private repeated: number[] = []
  private notes: string[] = []
  private total = 0
  private maxSamples: number
  private unitsRow = false

  private file: string
  private header: Row
  private timeCol: number

  constructor(file: string, header: Row, cells: string[], timeCol: number) {
    this.file = file
    this.header = header
    this.timeCol = timeCol
    this.cols = cells
      .map((c, col) => ({ header: tidy(c), col }))
      .filter((c) => c.col !== timeCol && c.header)
      .map((c) => ({ ...c, ...parseHeading(c.header), values: [], units: [], printed: new Map(), original: {}, invalid: 0, tallies: new Map<string, Tally>() }))
    this.scale = timeScale(cells[timeCol] ?? '')
    this.maxSamples = Math.max(1, Math.floor(MAX_CELLS / Math.max(1, this.cols.length + 1)))
  }

  get timeHeader(): string {
    return tidy(this.header.cells[this.timeCol] ?? '')
  }

  /** A row under the headings that gives units: "s, rpm, kPa, %". */
  private takeUnits(cells: string[]): boolean {
    if (this.t.length || this.unitsRow) return false
    const timeDef = lookupUnit((cells[this.timeCol] ?? '').replace(/[()[\]]/g, ''))
    const given = this.cols.map((c) => (cells[c.col] ?? '').replace(/[()[\]]/g, '').trim())
    const filled = given.filter(Boolean)
    const known = given.filter((g) => {
      if (!g) return false
      const words = g.split(/[\s,]+/).filter((w) => !REF_WORD.test(w))
      return words.length ? !!lookupUnit(words.join(' ')) : true
    })
    if (!filled.length || known.length < Math.ceil(filled.length / 2) || filled.some((g) => parseNumber(g) != null)) return false
    this.unitsRow = true
    if (timeDef?.quantity === 'time' && this.scale == null) {
      this.scale = timeDef.unit === 's' ? 1 : timeDef.unit === 'ms' ? 0.001 : 60
    }
    this.cols.forEach((c, i) => {
      if (!given[i] || c.unit) return
      const parsed = parseHeading(`${c.header} (${given[i]})`)
      c.unit = parsed.unit
      c.quantity = parsed.quantity
      if (parsed.pressure) c.pressure = parsed.pressure
      else delete c.pressure
    })
    return true
  }

  /**
   * One row after the headings. 'sample' and 'units' are kept; 'skipped' is a
   * damaged row inside the table, listed in the issues; 'end' means the row is
   * not part of the table and belongs to whatever comes next.
   * `units`, by cell, is each reading's own unit where the file gives one per
   * reading (a long-format Unit column) rather than per column.
   */
  add(row: Row, cells: string[], units?: string[]): 'sample' | 'units' | 'skipped' | 'end' {
    const timeRaw = (cells[this.timeCol] ?? '').trim()
    const stamp = parseStamp(timeRaw)
    const numeric = this.cols.filter((c) => readCell(cells[c.col] ?? '').n != null).length
    const blank = this.cols.filter((c) => NO_VALUE.test((cells[c.col] ?? '').trim())).length
    if (!stamp) {
      if (this.takeUnits(cells)) return 'units'
      // Most of the readings are numbers or no-value marks: a sample whose time was lost.
      if (this.cols.length && numeric + blank >= Math.max(1, Math.ceil(this.cols.length / 2))) {
        this.badTime.push(row.line)
        return 'skipped'
      }
      return 'end'
    }
    const format = stamp.kind === 'number' ? 'elapsed' : 'clock'
    if (this.format && format !== this.format) {
      this.mixed.push(row.line)
      return 'skipped'
    }

    let at: number
    if (stamp.kind === 'number') {
      at = this.scale == null ? stamp.n : stamp.n * this.scale
    } else {
      if (stamp.day && this.day && stamp.day !== this.day) {
        this.dayOffset += 86400
        this.notes.push(`The date changes at row ${row.line}; times after it are counted on from the previous day.`)
      }
      if (stamp.day) this.day = stamp.day
      at = stamp.sec + this.dayOffset
      // A clock with no date that jumps back by most of a day has passed midnight.
      if (!stamp.abs && !stamp.day && this.prev != null && at < this.prev - 43200) {
        this.dayOffset += 86400
        at += 86400
        this.notes.push(`The clock passes midnight at row ${row.line}.`)
      }
    }
    if (!this.format) {
      this.format = format
      this.first = timeRaw
      this.origin = at
    }

    this.total++
    const keep = this.t.length < this.maxSamples
    if (keep) {
      if (this.prev != null && at < this.prev) this.backwards.push(row.line)
      else if (this.prev != null && at === this.prev) this.repeated.push(row.line)
      this.prev = at
      const last = cells.reduce((n, c, i) => (c.trim() ? i : n), -1)
      const widest = Math.max(this.timeCol, ...this.cols.map((c) => c.col))
      if (last < widest) this.short.push(row.line)
      this.t.push(at - this.origin)
      this.lines.push(row.line)
    }
    for (const c of this.cols) {
      const raw = (cells[c.col] ?? '').trim()
      const given = units?.[c.col]?.trim() ?? ''
      let cell = raw ? readCell(raw) : { n: null, unit: '' }
      let shown = raw
      if (given && cell.n != null && !cell.unit) {
        cell = { n: cell.n, unit: unitKeyOf(given) ?? UNKNOWN + given }
        shown = `${raw} ${given}`
      }
      if (raw && cell.n == null) c.invalid++
      if (cell.n != null) {
        const tl = c.tallies.get(cell.unit) ?? tally()
        tl.count++
        if (cell.n < tl.min) tl.min = cell.n
        if (cell.n > tl.max) tl.max = cell.n
        tl.last = cell.n
        tl.lastRaw = cell.unit ? raw.replace(/\s*[^\d\s.,+-].*$/, '') : raw
        tl.at = this.total
        c.tallies.set(cell.unit, tl)
      }
      if (!keep) continue
      if (cell.unit && cell.n != null) c.printed.set(c.values.length, shown)
      c.values.push(cell.n)
      c.units.push(cell.unit)
    }
    return 'sample'
  }

  /**
   * Readings that give their own unit ("1.2 bar" in a cell, or a long-format
   * Unit column) are put on the channel's unit where that is an exact
   * conversion, and otherwise left out and said so: never mixed in. The
   * heading's unit rules; with none, the first unit the readings give.
   *
   * Pressure converts only between readings stating the same reference, or
   * where neither states one. Absolute and gauge differ by the atmospheric
   * pressure at the time, which no export gives, so a reading that says one
   * against a channel that says the other — or says nothing — is left out.
   * Every reading converted or left out keeps its printed form in `original`.
   */
  private reconcileUnits(c: Col, issues: string[]) {
    const printed = [...c.tallies.keys()].filter(Boolean)
    if (!printed.length) return
    const headed = !!c.unit
    // The reference the heading itself states, before any unit is taken from the readings.
    const named = c.pressure && c.pressure.ref !== 'unstated' ? c.pressure.ref : 'unstated'
    const refOfKey = (k: string): PressureRef => keyRef(k) ?? named
    const known = printed.filter((k) => !k.startsWith(UNKNOWN))
    if (!headed && known.length) {
      const base = known[0]
      const ref = keyRef(base)
      const parsed = parseHeading(`${c.header} (${keyUnit(base)}${ref ? (ref === 'absolute' ? ' abs' : ' gauge') : ''})`)
      c.unit = parsed.unit
      c.quantity = parsed.quantity
      if (parsed.pressure) c.pressure = parsed.pressure
      else delete c.pressure
    }
    const baseRef: PressureRef = c.pressure?.ref ?? 'unstated'
    const indices = (k: string) => c.units.flatMap((u, i) => (u === k && c.values[i] != null ? [i] : []))
    // Counted over the whole file (the tally), not only the samples kept for
    // the graph, so a note matches the summary even past the cap.
    const many = (total: number, kept: number) =>
      `${total} ${plural(total, 'reading', 'readings')}${kept < total ? ` (${kept} of them within the samples kept for the graph)` : ''}`
    const leaveOut = (k: string, label: string, why: string) => {
      const at = indices(k)
      for (const i of at) {
        c.original[i] = c.printed.get(i) ?? fmtNum(c.values[i]!)
        c.values[i] = null
      }
      const total = c.tallies.get(k)?.count ?? at.length
      c.tallies.delete(k)
      if (total) {
        issues.push(`${c.name}: ${many(total, at.length)} ${label} ${plural(total, 'was', 'were')} left off the graph and counted as missing — ${why}.`)
      }
    }

    for (const k of printed) {
      const from = keyUnit(k)
      let conv: Conversion | null = null
      let why = ''
      if (k.startsWith(UNKNOWN)) why = `${showKey(k)} is not a unit JARVIS recognises, so it cannot be put on one scale with the rest`
      else if (!c.unit) why = 'the channel has no unit to put it on'
      else if (!(conv = conversion(from, c.unit))) why = `${from} does not convert to ${c.unit}`
      else if (c.quantity === 'pressure' && refOfKey(k) !== baseRef) {
        const a = refOfKey(k)
        why =
          a !== 'unstated' && baseRef !== 'unstated'
            ? `absolute and gauge pressure differ by the atmospheric pressure, which the file does not give`
            : `the file states ${a !== 'unstated' ? a : baseRef} pressure for ${a !== 'unstated' ? 'these' : 'the channel'} and no reference for ${a !== 'unstated' ? 'the channel' : 'these'}, so they may not be on the same scale`
      }
      if (why || !conv) {
        leaveOut(k, `printed in ${showKey(k)}`, why)
        continue
      }
      if (from === c.unit) continue // the channel's own unit, written out in the reading
      const at = indices(k)
      const t = c.tallies.get(k)!
      for (const i of at) {
        c.original[i] = c.printed.get(i) ?? `${fmtNum(c.values[i]!)} ${from}`
        c.values[i] = conv.apply(c.values[i]!)
      }
      const last = conv.apply(t.last)
      c.tallies.set(k, { ...t, min: conv.apply(t.min), max: conv.apply(t.max), last, lastRaw: fmtNum(last) })
      issues.push(`${c.name}: ${many(t.count, at.length)} printed in ${showKey(k)} ${plural(t.count, 'was', 'were')} converted to ${c.unit} (${conv.rule}); the readings as printed are kept.`)
    }

    // Readings with no unit, in a channel whose heading gives none. Read as the
    // others' unit only when every other reading gives the very same one —
    // reference and unrecognised units included; otherwise their scale is unknown.
    if (!headed && c.tallies.has('')) {
      if (printed.length > 1) {
        leaveOut('', 'with no unit', `the others give ${printed.map(showKey).join(' and ')}, so which unit these are in is unknown`)
      } else if (known.length === 1) {
        const n = c.tallies.get('')!.count
        issues.push(`${c.name}: ${n} ${plural(n, 'reading gives', 'readings give')} no unit and ${plural(n, 'is', 'are')} read as ${showKey(known[0])}, the unit the other readings give.`)
      }
    }
  }

  get samples(): number {
    return this.t.length
  }

  finish(module: string): SeriesResult | null {
    if (!this.t.length) return null
    const issues: string[] = []
    const span = `rows ${this.lines[0]}–${this.lines[this.lines.length - 1]}`
    if (this.scale == null && this.format === 'elapsed') {
      issues.push(`The time column "${this.timeHeader}" gives no unit, so times are kept as printed, not as seconds.`)
    }
    if (this.badTime.length) {
      issues.push(`${this.badTime.length} row${this.badTime.length === 1 ? '' : 's'} had no readable timestamp and ${this.badTime.length === 1 ? 'was' : 'were'} left out (row ${rowList(this.badTime)}).`)
    }
    if (this.mixed.length) {
      issues.push(`${this.mixed.length} row${this.mixed.length === 1 ? '' : 's'} wrote the time in a different format from the first sample and ${this.mixed.length === 1 ? 'was' : 'were'} left out (row ${rowList(this.mixed)}).`)
    }
    if (this.short.length) {
      issues.push(`${this.short.length} row${this.short.length === 1 ? ' has' : 's have'} fewer cells than the headings (row ${rowList(this.short)}); the cells not there are counted as missing samples. The file may have been cut short.`)
    }
    if (this.backwards.length) issues.push(`Time goes backwards at row ${rowList(this.backwards)}; samples are kept in file order.`)
    if (this.repeated.length) issues.push(`The same timestamp repeats at row ${rowList(this.repeated)}.`)
    issues.push(...this.notes)
    for (const c of this.cols) {
      if (c.invalid) issues.push(`${c.name}: ${c.invalid} cell${c.invalid === 1 ? '' : 's'} held text that is not a number and ${c.invalid === 1 ? 'is' : 'are'} counted as missing.`)
      this.reconcileUnits(c, issues)
    }
    const truncated = this.total > this.t.length ? { kept: this.t.length, total: this.total } : undefined
    if (truncated) {
      issues.push(`The recording has ${this.total} samples; only the first ${truncated.kept} are kept for graphs and analysis.`)
    }

    const seen = new Set<string>()
    const channels: Channel[] = this.cols.map((c) => {
      let id = slug(c.header)
      while (seen.has(id)) id = `${id}-${c.col}`
      seen.add(id)
      return {
        id,
        header: c.header,
        name: c.name,
        unit: c.unit,
        quantity: c.quantity,
        ...(c.pressure ? { pressure: c.pressure } : {}),
        values: c.values,
        invalid: c.invalid,
        ...(Object.keys(c.original).length ? { original: c.original } : {}),
      }
    })

    const recording: Recording = {
      id: `${this.file}#${this.header.line}`,
      file: this.file,
      headerLine: this.header.line,
      time: { header: this.timeHeader, unit: this.scale != null || this.format === 'clock' ? 's' : '', format: this.format ?? 'elapsed', first: this.first },
      t: this.t,
      lines: this.lines,
      channels,
      issues,
      ...(truncated ? { truncated } : {}),
    }

    const summaries: Measurement[] = []
    this.cols.forEach((c, i) => {
      // Over every sample in the file, including any past the cap.
      const ts = [...c.tallies.values()]
      if (!ts.length) return
      const all = ts.reduce((a, b) => ({
        count: a.count + b.count,
        min: Math.min(a.min, b.min),
        max: Math.max(a.max, b.max),
        ...(b.at > a.at ? { last: b.last, lastRaw: b.lastRaw, at: b.at } : { last: a.last, lastRaw: a.lastRaw, at: a.at }),
      }))
      const ch = channels[i]
      summaries.push({
        name: ch.name,
        value: all.lastRaw,
        numeric: all.last,
        unit: ch.unit,
        range: null,
        outOfRange: null,
        samples: { count: all.count, min: all.min, max: all.max },
        module,
        source: {
          file: this.file,
          line: this.header.line,
          raw: `${c.header} — ${all.count} samples, ${truncated ? `rows ${this.lines[0]} onward (${this.total} in the file)` : span}; value shown is the last sample`,
        },
      })
    })
    return { recording, summaries }
  }
}

// ------------------------------------------------------------ long format

/** One row of a long-format export: Time, Parameter, Value, Unit. */
export type LongEntry = { line: number; time: string; name: string; value: string; unit: string }

/**
 * A long-format table — one reading per row — turned into channels. Readings
 * that share a printed timestamp are one sample; a channel with no reading at
 * a timestamp is a missing sample there.
 */
export function buildLong(file: string, header: Row, timeHeader: string, entries: LongEntry[], module: string, badTime: number[] = []): SeriesResult | null {
  if (!entries.length) return null
  const dupes: number[] = []
  const names: string[] = []
  const units = new Map<string, Set<string>>()
  for (const e of entries) {
    if (!names.includes(e.name)) names.push(e.name)
    const set = units.get(e.name) ?? new Set<string>()
    set.add(e.unit.trim())
    units.set(e.name, set)
  }
  // A parameter whose readings all give one unit has it in its heading, as
  // printed. One whose readings disagree, or only some give one, has each
  // reading's own unit passed on, for the builder to convert or leave out.
  const mixed = new Set(names.filter((n) => units.get(n)!.size > 1))
  const times: string[] = []
  const at = new Map<string, Map<string, { value: string; unit: string }>>()
  const lineOf = new Map<string, number>()
  for (const e of entries) {
    if (!at.has(e.time)) {
      at.set(e.time, new Map())
      times.push(e.time)
      lineOf.set(e.time, e.line)
    }
    // Two readings of one parameter at one timestamp: the first is kept, never overwritten.
    const vals = at.get(e.time)!
    if (vals.has(e.name)) dupes.push(e.line)
    else vals.set(e.name, { value: e.value, unit: e.unit })
  }
  const headings = names.map((n) => {
    const [unit] = units.get(n)!
    return !mixed.has(n) && unit ? `${n} (${unit})` : n
  })
  const b = new SeriesBuilder(file, { ...header, cells: [timeHeader, ...headings] }, [timeHeader, ...headings], 0)
  for (const t of times) {
    const vals = at.get(t)!
    b.add(
      { line: lineOf.get(t)!, cells: [] },
      [t, ...names.map((n) => vals.get(n)?.value ?? '')],
      ['', ...names.map((n) => (mixed.has(n) ? (vals.get(n)?.unit ?? '') : ''))],
    )
  }
  const res = b.finish(module)
  if (res) {
    res.recording.issues.unshift(`Read as a long-format table: ${entries.length} readings of ${names.length} parameters at ${times.length} timestamps; rows are the first reading at each timestamp.`)
    if (dupes.length) {
      res.recording.issues.push(`${dupes.length} reading${dupes.length === 1 ? ' repeats a parameter' : 's repeat a parameter'} at a timestamp already read and ${dupes.length === 1 ? 'was' : 'were'} left out, the first kept (row ${rowList(dupes)}).`)
    }
    if (badTime.length) {
      res.recording.issues.push(`${badTime.length} reading${badTime.length === 1 ? '' : 's'} had no readable timestamp and ${badTime.length === 1 ? 'was' : 'were'} left out (row ${rowList(badTime)}).`)
    }
  }
  return res
}
