import type {
  CustomerInfo,
  DtcStatus,
  Measurement,
  Row,
  ScanReport,
  SourceRef,
  VehicleInfo,
} from './types'
import { parseNumber } from './numbers'
import { SeriesBuilder, buildLong, parseStamp, type LongEntry, type SeriesResult } from './series'

/**
 * Reading a scan tool's report into codes, readings and vehicle facts.
 *
 * We have not yet seen a real XTOOL IP919 Pro export, so this does not assume
 * one fixed layout. It reads what a scan report is made of — labelled fields,
 * fault-code lines, and parameter/value/unit tables — wherever they appear,
 * from PDF lines and CSV rows alike (both arrive as Rows of cells).
 *
 * The rule throughout is that a value is taken only when the file states it.
 * Nothing is looked up, completed or guessed: a description the file did not
 * print stays empty, a unit it did not print stays empty, and a reading is
 * only ever called out of range against a range the file itself gave. When
 * the reader is unsure whether something is a code or a reading, it leaves it
 * out and says so in the warnings, because a mechanic can work around a
 * missing line but not around an invented one.
 */

// ---------------------------------------------------------------- patterns

/** P0299, U0100, U0100-00, C0035:1A. Optional row number in front ("3. P0299"). */
const DTC_AT_START = /^(?:\d{1,3}[.)]?\s+)?([PBCU][0-3][0-9A-F]{3})(?:[-:]([0-9A-F]{2}))?(?=$|[\s,;|–—-])/i

const VIN = /\b([A-HJ-NPR-Z0-9]{17})\b/i

const RANGE =
  /^\s*(-?\d+(?:\.\d+)?)\s*(?:-|~|–|to|\.\.)\s*(-?\d+(?:\.\d+)?)\s*([^\d\s].{0,12})?$/i

/** Labelled fields. Order matters only for display; matching is exact on the label. */
const VEHICLE_LABELS: [keyof VehicleInfo, RegExp][] = [
  ['vin', /^(?:vin(?: code| no\.?| number)?|chassis(?: no\.?| number)?)$/i],
  ['make', /^(?:make|brand|manufacturer|vehicle make)$/i],
  ['model', /^(?:model|vehicle model)$/i],
  ['year', /^(?:year|model year|my)$/i],
  ['engine', /^(?:engine|engine code|engine type)$/i],
  ['mileage', /^(?:mileage|odometer|odo)$/i],
  ['software', /^(?:software(?: version)?|app version|diagnostic software|firmware)$/i],
  ['testDate', /^(?:test (?:time|date)|scan (?:time|date)|report (?:time|date)|date(?: ?\/ ?time)?)$/i],
]

const CUSTOMER_LABELS: [keyof CustomerInfo, RegExp][] = [
  ['name', /^(?:customer(?: name)?|owner|client)$/i],
  ['phone', /^(?:phone|tel\.?|telephone|mobile|contact number)$/i],
  ['email', /^(?:e-?mail)$/i],
  ['address', /^(?:address)$/i],
  ['registration', /^(?:reg(?:istration)?(?: no\.?| number)?|(?:license|licence|number) plate|plate)$/i],
]

/** "Make: BMW   Model: 320d" — every known label followed by a colon. */
const ALL_LABELS = [
  'VIN(?: Code| No\\.?| Number)?', 'Chassis(?: No\\.?| Number)?', 'Vehicle Make', 'Make', 'Brand', 'Manufacturer',
  'Vehicle Model', 'Model Year', 'Model', 'Year', 'Engine Code', 'Engine Type', 'Engine', 'Mileage', 'Odometer',
  'Software Version', 'Software', 'App Version', 'Firmware', 'Test Time', 'Test Date', 'Scan Time', 'Scan Date',
  'Report Time', 'Report Date', 'Date ?/ ?Time', 'Date', 'Customer Name', 'Customer', 'Owner', 'Client',
  'Phone', 'Tel\\.?', 'Telephone', 'Mobile', 'Contact Number', 'E-?mail', 'Address',
  'Registration(?: No\\.?| Number)?', 'Reg(?: No\\.?| Number)?', 'Licen[cs]e Plate', 'Number Plate', 'Plate',
  'System', 'Module',
]
const LABELLED = new RegExp(`(?:^|\\s)(${ALL_LABELS.join('|')})\\s*[:：]\\s*`, 'gi')

const SECTION: [Section, RegExp][] = [
  ['dtc', /\b(?:fault codes?|trouble codes?|dtcs?|diagnostic trouble codes?|error codes?)\b/i],
  ['live', /\b(?:live data|data ?stream|actual values|sensor data|data list|freeze frame)\b/i],
  ['vehicle', /\b(?:vehicle (?:info(?:rmation)?|details|data)|vehicle$)\b/i],
  ['systems', /\b(?:system (?:scan|status|overview)|health report|module status|scan (?:result|summary)s?)\b/i],
]

/** "No fault codes found" — a statement anywhere outside live data. */
const NO_FAULT = /\b(?:no (?:fault|trouble|dtc|error)s?(?: codes?)?(?: found| detected| present| stored)?|0 faults?|fault[- ]free)\b/i
/** "Pass", "OK" — only a clean result inside a system overview, where it can mean nothing else. */
const CLEAN_RESULT = /^(?:pass(?:ed)?|ok|normal|no fault|no dtc)$/i

type Section = 'none' | 'vehicle' | 'dtc' | 'live' | 'systems'

type Columns = {
  kind: 'dtc' | 'live' | 'series'
  code?: number
  desc?: number
  status?: number
  module?: number
  name?: number
  value?: number
  unit?: number
  range?: number
  min?: number
  max?: number
  time?: number
}

const COL: Record<string, RegExp> = {
  code: /^(?:dtcs?|code|fault code|dtc code|trouble code|p-?code)$/i,
  desc: /^(?:description|desc\.?|fault description|definition|fault text|meaning)$/i,
  status: /^(?:status|state|dtc status|fault status|type)$/i,
  module: /^(?:system|module|ecu|control unit|controller)$/i,
  name: /^(?:name|item|parameter|pid|data ?stream|data item|description|signal)$/i,
  value: /^(?:value|current value|reading|result|actual(?: value)?|data|measured(?: value)?)$/i,
  unit: /^(?:units?)$/i,
  range: /^(?:range|reference(?: range| value)?|standard(?: value| range)?|normal range|spec(?:ification)?|limits?|min ?[-–/] ?max)$/i,
  min: /^(?:min(?:imum)?)$/i,
  max: /^(?:max(?:imum)?)$/i,
  // "Time (s)", "Time_s", "Timestamp [ms]", "Elapsed time". Not "Date/Time":
  // that is a report label far more often than a recording's time column.
  time: /^(?:time|timestamp|time ?stamp|elapsed(?: time)?|sample time|relative time|t)(?:\s*[_ ]?\s*[([]?\s*(?:s|ms|sec|secs|seconds|min)\s*[)\]]?)?$/i,
}

// ----------------------------------------------------------------- helpers

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

export { parseNumber }

/** "13.8 V", "85°C", "-2.5%" -> number and unit, or null if it does not start with a number. */
function splitValue(raw: string): { numeric: number; unit: string; num: string } | null {
  const m = raw.trim().match(/^([-+]?\d[\d,]*(?:\.\d+)?)\s*([^\d\s][^\s]{0,11})?$/)
  if (!m) return null
  const n = parseNumber(m[1])
  return n == null ? null : { numeric: n, unit: m[2] ?? '', num: m[1] }
}

function parseRange(raw: string): Measurement['range'] {
  const m = raw.match(RANGE)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return { min: Math.min(a, b), max: Math.max(a, b), raw: clean(raw) }
}

/** Words that are units when printed in brackets after a name. Anything with a
 *  degree sign, percent, slash or superscript is taken as a unit too. */
const UNIT_WORD =
  /^(?:rpm|1\/min|v|mv|a|ma|ohms?|kohms?|hz|khz|s|sec|ms|µs|us|kpa|hpa|pa|bar|mbar|psi|km|mi|miles|mph|nm|kw|w|ah|ml|l|deg|lambda|ppm|afr|inhg|in hg|g|kg|mg)$/i

/** A unit printed inside a column heading: "Engine speed (rpm)", "Boost [kPa]".
 *  "(actual)" or "(ECM)" is part of the name, not a unit. */
function unitFromName(name: string): { name: string; unit: string } {
  const m = name.match(/^(.*?)\s*[([]\s*([^()[\]]{1,14})\s*[)\]]\s*$/)
  if (!m || !m[1]) return { name: clean(name), unit: '' }
  const u = m[2].trim()
  if (!UNIT_WORD.test(u) && !/[°%/³²µΩλ]/.test(u)) return { name: clean(name), unit: '' }
  return { name: clean(m[1]), unit: u }
}

function statusOf(text: string): { status: DtcStatus; statusText: string } {
  const words: [DtcStatus, RegExp][] = [
    ['permanent', /\bpermanent\b/i],
    ['pending', /\bpending\b/i],
    ['intermittent', /\bintermittent\b/i],
    ['history', /\b(?:history|historic(?:al)?|past)\b/i],
    ['current', /\b(?:current|active|present|confirmed)\b/i],
    ['stored', /\b(?:stored|memory)\b/i],
  ]
  for (const [status, re] of words) {
    const m = text.match(re)
    if (m) return { status, statusText: m[0] }
  }
  return { status: 'unknown', statusText: '' }
}

function labelOf<K extends string>(label: string, table: [K, RegExp][]): K | null {
  const l = clean(label).replace(/[:：]$/, '')
  for (const [key, re] of table) if (re.test(l)) return key
  return null
}

/** "VIN: X  Make: BMW" -> [['VIN','X'],['Make','BMW']]. */
function labelledPairs(text: string): [string, string][] {
  const hits = [...text.matchAll(LABELLED)]
  if (!hits.length || (hits[0].index ?? 0) > 1) return []
  const out: [string, string][] = []
  hits.forEach((h, i) => {
    const start = (h.index ?? 0) + h[0].length
    const end = i + 1 < hits.length ? (hits[i + 1].index ?? text.length) : text.length
    const value = clean(text.slice(start, end))
    if (value) out.push([h[1], value])
  })
  return out
}

function headerOf(cells: string[]): Columns | null {
  if (cells.filter(Boolean).length < 2) return null
  const idx: Partial<Record<keyof typeof COL, number>> = {}
  let hits = 0
  cells.forEach((c, i) => {
    const t = clean(c)
    // A time-series column name is the measurement itself, so only the
    // structural headings are counted here.
    for (const [key, re] of Object.entries(COL) as [keyof typeof COL, RegExp][]) {
      if (idx[key] === undefined && re.test(t)) {
        // "Description" is a DTC column when there is a code column, a
        // parameter-name column otherwise; resolved below.
        idx[key] = i
        hits++
        break
      }
    }
  })
  if (idx.code !== undefined && hits >= 2) {
    return { kind: 'dtc', code: idx.code, desc: idx.desc ?? idx.name, status: idx.status, module: idx.module }
  }
  const name = idx.name ?? idx.desc
  if (name !== undefined && idx.value !== undefined) {
    return {
      kind: 'live', name, value: idx.value, unit: idx.unit, range: idx.range,
      min: idx.min, max: idx.max, module: idx.module, time: idx.time,
    }
  }
  // A time column and at least one named channel: "Time,14:05" is a label, not a table.
  const named = cells.some((c, i) => i !== idx.time && /[a-z]/i.test(c) && parseStamp(c) == null)
  if (idx.time !== undefined && cells.length >= 2 && named) return { kind: 'series', time: idx.time }
  return null
}

// ------------------------------------------------------------------- parse

export type ParseInput = {
  fileName: string
  kind: 'pdf' | 'csv'
  rows: Row[]
  /** Loaded from the built-in sample set. */
  sample?: boolean
  now?: number
}

export function parseRows({ fileName, kind, rows, sample = false, now = Date.now() }: ParseInput): ScanReport {
  const report: ScanReport = {
    fileName,
    kind,
    importedAt: now,
    sample,
    vehicle: {},
    manual: [],
    customer: {},
    redact: [],
    dtcs: [],
    measurements: [],
    recordings: [],
    clearSystems: [],
    warnings: [],
    rowCount: 0,
  }

  const ref = (row: Row, raw?: string): SourceRef => ({
    file: fileName,
    ...(row.page !== undefined ? { page: row.page } : {}),
    line: row.line,
    raw: clean(raw ?? row.cells.filter(Boolean).join(' | ')).slice(0, 240),
  })

  let section: Section = 'none'
  let module = ''
  /** Under a freeze-frame heading: readings are the snapshot from when a code set. */
  let freeze = false
  let cols: Columns | null = null
  let series: SeriesBuilder | null = null
  /** A long-format table (Time, Parameter, Value) being collected. */
  let long: { header: Row; timeHeader: string; entries: LongEntry[]; badTime: number[] } | null = null
  const seen = new Set<string>()
  let merged = 0
  let unread = 0

  const setVehicle = (key: keyof VehicleInfo, value: string) => {
    if (report.vehicle[key]) return
    if (key === 'vin') {
      const m = value.replace(/\s/g, '').match(VIN)
      if (!m) {
        report.warnings.push(`A VIN field was present but "${value.slice(0, 30)}" is not a valid 17-character VIN, so it was not used.`)
        return
      }
      report.vehicle.vin = m[1].toUpperCase()
      return
    }
    report.vehicle[key] = value
  }

  const takePairs = (pairs: [string, string][]): boolean => {
    let took = false
    for (const [label, value] of pairs) {
      const v = labelOf(label, VEHICLE_LABELS)
      if (v) {
        setVehicle(v, value)
        took = true
        continue
      }
      const c = labelOf(label, CUSTOMER_LABELS)
      if (c) {
        if (!report.customer[c]) report.customer[c] = value
        if (!report.redact!.includes(value)) report.redact!.push(value)
        took = true
        continue
      }
      if (/^(?:system|module)$/i.test(clean(label))) {
        module = value
        took = true
      }
    }
    return took
  }

  const addDtc = (row: Row, code: string, suffix: string | undefined, description: string, statusText: string, mod: string) => {
    const full = (suffix ? `${code}-${suffix}` : code).toUpperCase()
    const key = `${full}|${mod.toLowerCase()}`
    if (seen.has(key)) {
      merged++
      return
    }
    seen.add(key)
    const st = statusOf(statusText)
    report.dtcs.push({
      code: full,
      description: clean(description),
      status: st.status,
      statusText: st.statusText || clean(statusText),
      module: mod,
      source: ref(row),
    })
  }

  const addMeasurement = (row: Row, name: string, value: string, unit: string, rangeRaw: string, mod: string) => {
    const n = clean(name)
    const v = clean(value)
    if (!n || !v || !/[a-z]/i.test(n)) return
    let numeric = parseNumber(v)
    let u = clean(unit)
    let shown = v
    if (numeric == null) {
      const split = splitValue(v)
      if (split) {
        numeric = split.numeric
        if (!u) u = split.unit
        shown = split.unit && !unit ? split.num : v
      }
    }
    const range = rangeRaw ? parseRange(rangeRaw) : null
    report.measurements.push({
      name: n,
      value: shown,
      numeric,
      unit: u,
      range,
      outOfRange: range && numeric != null ? numeric < range.min || numeric > range.max : null,
      ...(freeze ? { frame: 'freeze' as const } : {}),
      module: mod,
      source: ref(row),
    })
  }

  const keep = (res: SeriesResult | null) => {
    if (!res) return
    report.recordings!.push(res.recording)
    report.measurements.push(...res.summaries)
  }

  /** A table ended: a time series becomes a recording, and one reading per channel. */
  const finishSeries = () => {
    if (series) keep(series.finish(module))
    series = null
    if (long) keep(buildLong(fileName, long.header, long.timeHeader, long.entries, module, long.badTime))
    long = null
  }

  for (const row of rows) {
    const cells = row.cells.map((c) => clean(c ?? ''))
    const filled = cells.filter(Boolean)
    if (!filled.length) {
      // A blank CSV line ends a table; a PDF has none to give.
      if (kind === 'csv') {
        finishSeries()
        cols = null
      }
      continue
    }
    report.rowCount++
    const text = filled.join(' ')

    if (/\bsample data\b|\bnot a real vehicle\b|\bfor demonstration only\b/i.test(text)) report.sample = true

    // --- time series rows ---------------------------------------------------
    // A row carrying a customer or VIN label is metadata even with a number in
    // front; it goes to the labelled-field handling below, not into a channel.
    const personalRow = filled.some(
      (x) =>
        labelOf(x, CUSTOMER_LABELS) ||
        labelOf(x, VEHICLE_LABELS) === 'vin' ||
        labelledPairs(x).some(([l]) => labelOf(l, CUSTOMER_LABELS) || labelOf(l, VEHICLE_LABELS) === 'vin'),
    )
    if (series && !personalRow) {
      // A sample, a units row, or a damaged row inside the table (listed in
      // the recording's issues); anything else ends the table.
      if ((series as SeriesBuilder).add(row, cells) !== 'end') continue
      finishSeries()
      cols = null
    }

    // --- a table header --------------------------------------------------------
    const header = headerOf(cells)
    if (header) {
      finishSeries()
      cols = header
      if (header.kind === 'series') {
        series = new SeriesBuilder(fileName, row, cells, header.time!)
        section = 'live'
      } else {
        if (header.kind === 'live' && header.time !== undefined) {
          long = { header: row, timeHeader: cells[header.time], entries: [], badTime: [] }
        }
        section = header.kind === 'dtc' ? 'dtc' : 'live'
        if (header.kind === 'dtc') freeze = false
      }
      continue
    }

    // --- labelled fields -------------------------------------------------------
    // The row as a stream of fields — standalone label cells, inline
    // "Label: value" cells, and the plain cells between them as values — so
    // "2,Customer,Jane Smith,Registration: AB15 CDE" is two clean fields and a
    // row number in front cannot hide them. Clean values matter: redaction
    // removes a customer's details by exact match.
    //
    // Customer details and the VIN are recognised inside tables too, or a
    // customer row straight after a live-data table is read as a reading and
    // travels with it. Other vehicle labels count inside a table only on a
    // row that is plainly customer metadata, since "Engine" can be a parameter.
    const customerRow = filled.some((x) => labelOf(x, CUSTOMER_LABELS) || labelledPairs(x).some(([l]) => labelOf(l, CUSTOMER_LABELS)))
    const isLabel = (x: string) =>
      !!labelOf(x, CUSTOMER_LABELS) ||
      labelOf(x, VEHICLE_LABELS) === 'vin' ||
      ((!cols || customerRow) && (!!labelOf(x, VEHICLE_LABELS) || /^(?:system|module)[:：]?$/i.test(x)))
    const cellPairs: [string, string][] = []
    let open: { label: string; parts: string[] } | null = null
    const close = () => {
      if (open && open.parts.length) cellPairs.push([open.label, open.parts.join(' ')])
      open = null
    }
    for (const x of filled) {
      const inline = labelledPairs(x).filter(([l]) => isLabel(l))
      if (inline.length) {
        close()
        cellPairs.push(...inline)
      } else if (isLabel(x)) {
        close()
        open = { label: x.replace(/[:：]$/, ''), parts: [] }
      } else if (open) {
        ;(open as { parts: string[] }).parts.push(x)
      }
    }
    close()
    if (cellPairs.length && takePairs(cellPairs)) continue
    // "Label: value" text, outside tables.
    if (!cols) {
      const pairs = cells.flatMap((c) => labelledPairs(c))
      if (pairs.length && takePairs(pairs)) continue
    }

    // --- fault codes ----------------------------------------------------------
    if (cols?.kind === 'dtc') {
      const codeCell = cells[cols.code!] ?? ''
      const m = codeCell.match(DTC_AT_START)
      if (m) {
        const mod = cols.module !== undefined ? cells[cols.module] || module : module
        addDtc(
          row,
          m[1],
          m[2],
          cols.desc !== undefined ? cells[cols.desc] : '',
          cols.status !== undefined ? cells[cols.status] : '',
          mod,
        )
        continue
      }
    }
    const first = filled.findIndex((c) => DTC_AT_START.test(c))
    if (first !== -1 && first <= 1 && (!cols || cols.kind === 'dtc')) {
      const cell = filled[first]
      const m = cell.match(DTC_AT_START)!
      const after = clean(cell.slice(m[0].length).replace(/^[\s,;|:–—-]+/, ''))
      const rest = [after, ...filled.slice(first + 1)].filter(Boolean)
      const st = statusOf(rest.join(' '))
      // The status is reported on its own, so it comes out of the description:
      // a cell that is only the status word, or a trailing "(Current)".
      const tail = st.statusText ? new RegExp(`\\s*[([]?\\b${st.statusText}\\b[)\\]]?\\s*$`, 'i') : null
      const description = rest
        .filter((c) => !st.statusText || c.toLowerCase() !== st.statusText.toLowerCase())
        .map((c) => (tail ? c.replace(tail, '') : c))
        .filter(Boolean)
        .join(' — ')
      addDtc(row, m[1], m[2], description, st.statusText, module)
      continue
    }

    // --- live data tables -------------------------------------------------------
    if (cols?.kind === 'live') {
      const rangeRaw =
        cols.range !== undefined
          ? cells[cols.range]
          : cols.min !== undefined && cols.max !== undefined && cells[cols.min] && cells[cols.max]
            ? `${cells[cols.min]} - ${cells[cols.max]}`
            : ''
      const mod = cols.module !== undefined ? cells[cols.module] || module : module
      const name = cells[cols.name!] ?? ''
      const value = cells[cols.value!] ?? ''
      // Long format: one reading per row, with its time. Becomes a recording.
      if (long && cols.time !== undefined && name) {
        if (parseStamp(cells[cols.time] ?? '')) {
          long.entries.push({ line: row.line, time: cells[cols.time], name, value, unit: cols.unit !== undefined ? cells[cols.unit] ?? '' : '' })
        } else {
          // A reading with no time cannot be placed in the recording; it is listed, not read as a one-off value.
          long.badTime.push(row.line)
        }
        continue
      }
      let unit = cols.unit !== undefined ? cells[cols.unit] : ''
      let nm = name
      if (!unit) ({ name: nm, unit } = unitFromName(name))
      if (name && value) {
        addMeasurement(row, nm, value, unit, rangeRaw ?? '', mod)
        continue
      }
    }

    // --- system overview: "ABS | No fault" -------------------------------------
    if (section !== 'live') {
      const last = filled[filled.length - 1]
      const clean2 = filled.length >= 2 && section === 'systems' && CLEAN_RESULT.test(last)
      if (clean2 || NO_FAULT.test(text)) {
        const named = filled.length >= 2 && !NO_FAULT.test(filled[0]) ? filled[0] : module || 'Report'
        report.clearSystems.push({ module: named, source: ref(row) })
        continue
      }
    }

    // --- headings ----------------------------------------------------------------
    const heading = SECTION.find(([, re]) => re.test(text) && text.length < 70)
    if (heading && filled.length <= 2) {
      section = heading[0]
      freeze = section === 'live' && /freeze frame/i.test(text)
      cols = null
      continue
    }
    if (
      filled.length === 1 &&
      text.length < 70 &&
      /\b(?:module|control unit|ecu|[ept]cm|bcm|abs|srs|airbag|transmission|engine|gearbox|body|chassis|instrument|system)\b/i.test(text) &&
      !/\d{3,}/.test(text)
    ) {
      module = text.replace(/[:：]$/, '')
      continue
    }

    // --- live data without a header: "Coolant temperature  85  °C  80-105" ------
    if (section === 'live' && filled.length >= 2 && /[a-z]/i.test(filled[0])) {
      const [name, value, ...more] = filled
      const rangeCell = more.find((c) => RANGE.test(c)) ?? ''
      const unitCell = more.find((c) => c !== rangeCell && !/\d/.test(c)) ?? ''
      addMeasurement(row, name, value, unitCell, rangeCell, module)
      continue
    }

    unread++
  }
  finishSeries()

  // ------------------------------------------------------------- warnings
  const w = report.warnings
  if (report.rowCount === 0) w.push('The file contained no readable text.')
  if (!report.dtcs.length && !report.clearSystems.length && report.rowCount > 0) {
    w.push('No fault codes were found. Check the original report — its layout may not have been recognised.')
  }
  if (!report.vehicle.vin) w.push('No VIN was found in the file.')
  if (!report.vehicle.make && !report.vehicle.model) w.push('The make and model were not stated in the file.')
  if (!report.measurements.length) w.push('No live data or sensor readings were found.')
  for (const rec of report.recordings!) {
    const span = rec.lines.length ? `rows ${rec.lines[0]}–${rec.lines[rec.lines.length - 1]}` : `row ${rec.headerLine}`
    for (const issue of rec.issues) w.push(`Live data (${span}): ${issue}`)
  }
  const unitless = report.measurements.filter((m) => m.numeric != null && !m.unit).length
  if (unitless) w.push(`${unitless} numeric reading${unitless === 1 ? ' has' : 's have'} no unit in the file.`)
  if (merged) w.push(`${merged} repeated fault code line${merged === 1 ? ' was' : 's were'} merged.`)
  if (unread && report.rowCount && unread / report.rowCount > 0.5) {
    w.push(`${unread} of ${report.rowCount} lines could not be interpreted; only recognised values were extracted.`)
  }
  return report
}

// --------------------------------------------------------------------- CSV

/** Split CSV text into records, honouring quotes. The delimiter is detected. */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, '')
  const sample = body.split(/\r?\n/).slice(0, 20).join('\n')
  const count = (ch: string) => sample.split(ch).length - 1
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0]

  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === delim) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++
      row.push(cell)
      out.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    out.push(row)
  }
  return out
}

export function rowsFromCsv(text: string): Row[] {
  return parseCsv(text).map((cells, i) => ({ line: i + 1, cells }))
}
