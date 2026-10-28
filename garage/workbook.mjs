/**
 * Reading and writing garage workbooks (.xlsx), without damaging them.
 *
 * The library (ExcelJS) round-trips cell values, formulas, number formats,
 * fonts, fills, borders, merges, column widths, data validation and notes. It
 * does NOT round-trip charts, pivot tables, slicers, drawings, macros, external
 * links or Excel's newer dynamic-array metadata: a workbook containing those
 * would come back from a write without them. So there are three locks:
 *
 *   1. inspectPackage() opens the file as the zip it is, before any parser
 *      touches it, and lists every part of it that would not survive. Any such
 *      part makes the workbook read-only to JARVIS — it can be viewed and
 *      searched, never written — and the reason is shown.
 *   2. Writes only ever add rows to, or change cells in, the garage sheets.
 *      A cell holding a formula is never overwritten.
 *   3. After every write the new file is parsed again and compared, cell by
 *      cell, with the file as it was: every cell outside the ones the change
 *      meant to touch must be exactly as it was, in value, formula and style.
 *      If anything else moved, the write is abandoned and the file on disk is
 *      left as it was.
 *
 * Spreadsheet content is data. Nothing here evaluates a formula, runs a macro
 * or follows an external link: formulas are carried as text with whatever
 * result Excel last cached.
 */

import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { SHEETS, RECORD_TYPES, REQUIRED, headerKey } from './schema.mjs'

export const MAX_WORKBOOK_BYTES = 20 * 1024 * 1024
/** Uncompressed. A zip bomb is small on disk and enormous in memory. */
const MAX_UNPACKED_BYTES = 250 * 1024 * 1024
const MAX_ROWS = 100_000

export class WorkbookError extends Error {
  /** @param {'malformed'|'unsupported'|'too_large'|'encrypted'|'readonly'|'verify'|'layout'|'formula'} code */
  constructor(code, message) {
    super(message)
    this.name = 'WorkbookError'
    this.code = code
  }
}

/**
 * Parts that ExcelJS would drop or mangle on write, by what they are. Matched
 * against part names inside the package.
 */
const LOSSY_PARTS = [
  [/^xl\/charts\//, 'charts'],
  [/^xl\/chartsheets\//, 'chart sheets'],
  [/^xl\/pivotTables\//, 'pivot tables'],
  [/^xl\/pivotCache\//, 'pivot tables'],
  [/^xl\/vbaProject\.bin$/i, 'macros (VBA)'],
  [/^xl\/externalLinks\//, 'links to other workbooks'],
  [/^xl\/slicers\//, 'slicers'],
  [/^xl\/slicerCaches\//, 'slicers'],
  [/^xl\/timelines\//, 'timelines'],
  [/^xl\/timelineCaches\//, 'timelines'],
  [/^xl\/drawings\//, 'drawings, shapes or pictures'],
  [/^xl\/ctrlProps\//, 'form controls'],
  [/^xl\/activeX\//, 'ActiveX controls'],
  [/^xl\/embeddings\//, 'embedded objects'],
  [/^xl\/threadedComments\//, 'threaded comments'],
  [/^xl\/model\//, 'a data model'],
  [/^xl\/queryTables\//, 'external data queries'],
  [/^xl\/connections\.xml$/, 'external data connections'],
  [/^xl\/tables\//, 'Excel tables (Format as Table)'],
  [/^xl\/metadata\.xml$/, 'dynamic array formulas'],
  [/^xl\/richData\//, 'rich data types'],
  [/^xl\/customProperty\d*\.bin$/i, 'custom sheet properties'],
]

/** Parts that are lost but carry no workbook data. Shown, not refused. */
const COSMETIC_PARTS = [
  [/^customXml\//, 'SharePoint document properties'],
  [/^docProps\/custom\.xml$/, 'custom document properties'],
  [/^xl\/printerSettings\//, 'printer settings'],
]

/**
 * Inside a worksheet's own XML. A part-name check cannot see these: sparklines,
 * for instance, live in the sheet's extLst, and ExcelJS drops them without a
 * word — and the cell-by-cell check after a write compares two parses, so
 * whatever the parser discarded is invisible to it. So the top-level elements
 * of every worksheet are checked against what ExcelJS reads and writes back;
 * anything else is either harmless to lose (shown) or makes the workbook
 * read-only, including any element nobody has listed yet.
 */
const SHEET_KEPT = new Set([
  'sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetProtection',
  'autoFilter', 'mergeCells', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions',
  'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'legacyDrawing', 'picture',
  // Their parts are refused above; listed so they are not reported twice.
  'drawing', 'tableParts',
])
const SHEET_COSMETIC = {
  ignoredErrors: 'suppressed error markers',
  phoneticPr: 'phonetic guide settings',
  customSheetViews: 'custom views',
  sheetCalcPr: 'sheet calculation settings',
  colBreaks: 'column page breaks',
  sortState: 'saved sort settings',
}
const SHEET_LOST = {
  extLst: 'Excel 2010+ sheet features (such as sparklines, or extended conditional formatting or validation)',
  AlternateContent: 'Excel content saved for newer versions',
  scenarios: 'what-if scenarios',
  protectedRanges: 'protected ranges',
  dataConsolidate: 'data consolidation',
  smartTags: 'smart tags',
  cellWatches: 'cell watches',
  oleObjects: 'embedded objects',
  controls: 'form controls',
  webPublishItems: 'web publishing settings',
  customProperties: 'custom sheet properties',
}

/** The local names of the top-level elements of a worksheet's XML. */
export function sheetElements(xml) {
  // The cells are most of the file and none of them are top-level; skip them.
  const start = xml.indexOf('<sheetData')
  const end = xml.indexOf('</sheetData>')
  const body = start >= 0 && end > start ? xml.slice(0, start) + '<sheetData/>' + xml.slice(end + 12) : xml
  const names = new Set()
  let depth = 0
  for (const m of body.matchAll(/<(\/?)([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)[^>]*?(\/?)>/g)) {
    const [, close, , name, selfClose] = m
    if (close) depth--
    else {
      if (depth === 1) names.add(name)
      if (!selfClose) depth++
    }
  }
  return names
}

const MACRO_CONTENT = /application\/vnd\.ms-excel\.(sheet|template)\.macroEnabled/i
const BINARY_CONTENT = /application\/vnd\.ms-excel\.sheet\.binary/i

/**
 * Looks inside the package before anything parses it.
 * @param {Uint8Array} bytes
 * @returns {Promise<{ blockers: string[], warnings: string[] }>}
 */
export async function inspectPackage(bytes) {
  if (!bytes || !bytes.length) throw new WorkbookError('malformed', 'The file is empty.')
  if (bytes.length > MAX_WORKBOOK_BYTES) {
    throw new WorkbookError('too_large', `The workbook is larger than ${MAX_WORKBOOK_BYTES / 1024 / 1024} MB.`)
  }
  // An OLE compound file: either a legacy .xls or a password-protected .xlsx
  // (Excel encrypts the whole package into one).
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new WorkbookError(
      'encrypted',
      'This is a password-protected workbook or an old .xls file. Save it in Excel as an unprotected .xlsx workbook and import that.',
    )
  }
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    throw new WorkbookError('malformed', 'This is not an Excel workbook (.xlsx).')
  }
  let zip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new WorkbookError('malformed', 'The workbook is damaged and could not be opened.')
  }
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  let unpacked = 0
  for (const n of names) unpacked += zip.files[n]._data?.uncompressedSize ?? 0
  if (unpacked > MAX_UNPACKED_BYTES) throw new WorkbookError('too_large', 'The workbook expands to more data than JARVIS will open.')
  if (!zip.file('[Content_Types].xml') || !zip.file('xl/workbook.xml')) {
    throw new WorkbookError('malformed', 'This file is not an Excel workbook (it may be another Office document).')
  }
  const types = await zip.file('[Content_Types].xml').async('string')
  if (BINARY_CONTENT.test(types)) throw new WorkbookError('unsupported', 'Binary workbooks (.xlsb) are not supported. Save it as .xlsx.')

  const blockers = new Set()
  const warnings = new Set()
  if (MACRO_CONTENT.test(types)) blockers.add('macros (this is a macro-enabled workbook)')
  for (const n of names) {
    for (const [re, what] of LOSSY_PARTS) if (re.test(n)) blockers.add(what)
    for (const [re, what] of COSMETIC_PARTS) if (re.test(n)) warnings.add(`${what} will not be kept in JARVIS's copy`)
  }
  for (const n of names.filter((x) => /^xl\/worksheets\/[^/]+\.xml$/i.test(x))) {
    for (const el of sheetElements(await zip.file(n).async('string'))) {
      if (SHEET_KEPT.has(el)) continue
      if (SHEET_COSMETIC[el]) warnings.add(`${SHEET_COSMETIC[el]} will not be kept in JARVIS's copy`)
      else blockers.add(SHEET_LOST[el] ?? `sheet content JARVIS cannot keep (${el.slice(0, 40)})`)
    }
  }
  const book = await zip.file('xl/workbook.xml').async('string')
  if (/<workbookProtection\b[^>]*lockStructure="(1|true)"/.test(book)) blockers.add('workbook structure protection')
  return { blockers: [...blockers], warnings: [...warnings] }
}

/** Header row is always row 1 of a garage sheet. */
const HEADER_ROW = 1

function findSheet(wb, name) {
  const want = name.toLowerCase()
  return wb.worksheets.find((ws) => ws.name.trim().toLowerCase() === want) ?? null
}

function mapHeaders(ws, type) {
  /** @type {Map<string, number>} */
  const cols = new Map()
  const seen = new Map()
  const duplicates = []
  const row = ws.getRow(HEADER_ROW)
  row.eachCell({ includeEmpty: false }, (cell, col) => {
    const key = headerKey(cellText(cell.value))
    if (!key) return
    const def = SHEETS[type].columns.find(
      (c) => headerKey(c.header) === key || (c.aliases ?? []).some((a) => headerKey(a) === key),
    )
    if (!def) return
    // The exact header wins over an alias ("Customer ID" over "ID").
    const exact = headerKey(def.header) === key
    if (cols.has(def.key)) {
      if (exact && !seen.get(def.key)) {
        cols.set(def.key, col)
        seen.set(def.key, true)
      } else duplicates.push(def.header)
      return
    }
    cols.set(def.key, col)
    seen.set(def.key, exact)
  })
  return { cols, duplicates }
}

/**
 * @typedef {object} Table
 * @property {import('exceljs').Worksheet} ws
 * @property {Map<string, number>} cols   field key -> 1-based column
 * @property {string[]} missing            optional columns absent from the sheet
 */

/**
 * Parses a workbook and locates the garage sheets in it.
 * @param {Uint8Array} bytes
 */
export async function openWorkbook(bytes) {
  const inspection = await inspectPackage(bytes)
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(bytes, { ignoreNodes: [] })
  } catch (err) {
    throw new WorkbookError('malformed', `The workbook could not be read (${String(err?.message ?? err).slice(0, 120)}).`)
  }
  /** @type {Record<string, Table|null>} */
  const tables = {}
  const problems = []
  for (const type of RECORD_TYPES) {
    const ws = findSheet(wb, SHEETS[type].sheet)
    if (!ws) {
      tables[type] = null
      continue
    }
    if (ws.rowCount > MAX_ROWS) throw new WorkbookError('too_large', `The ${ws.name} sheet has more than ${MAX_ROWS} rows.`)
    const { cols, duplicates } = mapHeaders(ws, type)
    if (duplicates.length) problems.push(`${ws.name} has more than one "${duplicates[0]}" column.`)
    const lacking = REQUIRED[type].filter((k) => !cols.has(k))
    if (lacking.length) {
      problems.push(
        `${ws.name} has no ${lacking.map((k) => `"${SHEETS[type].columns.find((c) => c.key === k).header}"`).join(' or ')} column in row 1.`,
      )
    }
    if (ws.sheetProtection?.sheet) inspection.blockers.push(`protection on the ${ws.name} sheet`)
    const missing = SHEETS[type].columns.filter((c) => !cols.has(c.key)).map((c) => c.key)
    tables[type] = { ws, cols, missing }
  }
  if (!tables.customer) problems.push('There is no "Customers" sheet.')
  return { wb, tables, blockers: inspection.blockers, warnings: inspection.warnings, problems }
}

/** The display text of any ExcelJS cell value. */
export function cellText(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result)
    if ('richText' in v) return v.richText.map((r) => r.text).join('')
    if ('text' in v) return cellText(v.text)
    if ('error' in v) return ''
  }
  return ''
}

const isFormula = (v) => v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)

/** Excel's day 0 is 1899-12-30 (it believes 1900 was a leap year). */
const serialToIso = (n) => new Date(Math.round((n - 25569) * 86_400_000)).toISOString().slice(0, 10)

/**
 * One cell, read into a record field. Lenient — a workbook made by hand is
 * full of things written slightly differently — but never inventive: a value
 * that cannot be read is reported and left out, not guessed.
 * @returns {{ value: any, issue?: string }}
 */
export function readCell(kind, raw) {
  const v = isFormula(raw) ? raw.result : raw
  if (v === null || v === undefined || v === '' || (typeof v === 'object' && v && 'error' in v)) return { value: kind === 'money' || kind === 'int' || kind === 'year' ? null : '' }
  switch (kind) {
    case 'money': {
      if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? { value: Math.round(v * 100) } : { value: null, issue: 'not an amount' }
      const t = cellText(v).replace(/[£,\s]/g, '')
      return /^\d+(\.\d{1,2})?$/.test(t) ? { value: Math.round(Number(t) * 100) } : { value: null, issue: 'not an amount' }
    }
    case 'int':
    case 'year': {
      const n = typeof v === 'number' ? v : Number(cellText(v).replace(/,/g, ''))
      return Number.isFinite(n) ? { value: Math.round(n) } : { value: null, issue: 'not a number' }
    }
    case 'date': {
      if (v instanceof Date) return { value: v.toISOString().slice(0, 10) }
      if (typeof v === 'number') return { value: serialToIso(v) }
      const t = cellText(v).trim()
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
      if (iso) return { value: iso[0] }
      const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t)
      if (uk) return { value: `${uk[3]}-${uk[2].padStart(2, '0')}-${uk[1].padStart(2, '0')}` }
      return { value: '', issue: 'not a date' }
    }
    case 'timestamp':
      return { value: v instanceof Date ? v.toISOString() : cellText(v).trim() }
    case 'phone':
      // A phone number Excel turned into a number has already lost its
      // leading zero. Say so rather than putting one back on a guess.
      if (typeof v === 'number') return { value: String(v), issue: 'stored as a number; a leading zero may have been lost' }
      return { value: cellText(v).trim() }
    default:
      return { value: cellText(v).trim() }
  }
}

/**
 * Every record in one garage sheet.
 * @returns {{ records: any[], issues: { row: number, message: string }[] }}
 */
export function readTable(model, type) {
  const table = model.tables[type]
  if (!table) return { records: [], issues: [] }
  const records = []
  const issues = []
  const defs = SHEETS[type].columns.filter((c) => table.cols.has(c.key))
  const ids = new Set()
  table.ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n <= HEADER_ROW) return
    const rec = { _row: n }
    let any = false
    for (const c of defs) {
      const cell = row.getCell(table.cols.get(c.key))
      const { value, issue } = readCell(c.kind, cell.value)
      rec[c.key] = value
      if (value !== '' && value !== null) any = true
      if (issue) issues.push({ row: n, message: `${c.header}: ${issue}` })
    }
    if (!any) return
    for (const c of SHEETS[type].columns) if (!(c.key in rec)) rec[c.key] = c.kind === 'money' || c.kind === 'int' || c.kind === 'year' ? null : ''
    if (!rec.id) {
      issues.push({ row: n, message: 'has no ID, so JARVIS will not change it' })
      rec._noId = true
    } else if (ids.has(rec.id)) {
      issues.push({ row: n, message: `repeats the ID ${rec.id}, so JARVIS will not change either row` })
      rec._duplicateId = true
      const first = records.find((r) => r.id === rec.id)
      if (first) first._duplicateId = true
    } else ids.add(rec.id)
    if (type !== 'activity' && !rec.status) rec.status = 'Active'
    records.push(rec)
  })
  return { records, issues }
}

/* ------------------------------------------------------------------ writing */

const NUMFMT = {
  money: '£#,##0.00',
  date: 'dd/mm/yyyy',
  int: '#,##0',
  year: '0',
}

/** The cell value for a record field, in the form ExcelJS writes. */
function toCell(kind, value) {
  if (value === null || value === undefined || value === '') return null
  switch (kind) {
    case 'money':
      return Math.round(value) / 100
    case 'int':
    case 'year':
      return Number(value)
    case 'date': {
      const [y, m, d] = String(value).split('-').map(Number)
      return new Date(Date.UTC(y, m - 1, d))
    }
    default:
      // Always a plain string: a string cell is never evaluated, whatever it
      // starts with.
      return String(value)
  }
}

function setCell(cell, kind, value) {
  cell.value = toCell(kind, value)
  // Text columns are formatted as Text so Excel itself keeps leading zeros
  // when someone types into them later. A fresh style object, because ExcelJS
  // shares one between cells and assigning through it would restyle them all.
  cell.style = { ...cell.style, numFmt: NUMFMT[kind] ?? '@' }
}

const addr = (ws, row, col) => `${ws.name}!${row}:${col}`

/** The last row with anything in it, styled-but-empty rows not counted. */
function lastUsedRow(ws) {
  let last = HEADER_ROW
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (row.hasValues && n > last) last = n
  })
  return last
}

/**
 * Adds any garage sheet or column the workbook is missing. Columns go after
 * the last used header cell; sheets go at the end. Returns the cells touched.
 */
export function ensureLayout(model) {
  const touched = new Set()
  const added = []
  for (const type of RECORD_TYPES) {
    let table = model.tables[type]
    if (!table) {
      const ws = model.wb.addWorksheet(SHEETS[type].sheet, { views: [{ state: 'frozen', ySplit: 1 }] })
      table = { ws, cols: new Map(), missing: SHEETS[type].columns.map((c) => c.key) }
      model.tables[type] = table
      added.push(ws.name)
    }
    if (!table.missing.length) continue
    let col = 0
    table.ws.getRow(HEADER_ROW).eachCell({ includeEmpty: false }, (_c, n) => (col = Math.max(col, n)))
    for (const key of table.missing) {
      const def = SHEETS[type].columns.find((c) => c.key === key)
      col += 1
      const cell = table.ws.getCell(HEADER_ROW, col)
      cell.value = def.header
      styleHeader(cell)
      table.ws.getColumn(col).width = def.width
      table.cols.set(key, col)
      touched.add(addr(table.ws, HEADER_ROW, col))
    }
    table.missing = []
  }
  return { touched, added }
}

/** Appends a record as a new row. Returns the cells touched. */
export function insertRecord(model, type, record) {
  const table = model.tables[type]
  if (!table) throw new WorkbookError('layout', `The workbook has no ${SHEETS[type].sheet} sheet.`)
  const row = lastUsedRow(table.ws) + 1
  if (row > MAX_ROWS) throw new WorkbookError('too_large', `${table.ws.name} is full.`)
  const touched = new Set()
  for (const def of SHEETS[type].columns) {
    const col = table.cols.get(def.key)
    if (!col) continue
    setCell(table.ws.getCell(row, col), def.kind, record[def.key])
    touched.add(addr(table.ws, row, col))
  }
  return { row, touched }
}

/**
 * Changes fields of the record on `row`. Refuses — before changing anything —
 * if any of the target cells holds a formula.
 */
export function updateRecord(model, type, row, fields) {
  const table = model.tables[type]
  if (!table) throw new WorkbookError('layout', `The workbook has no ${SHEETS[type].sheet} sheet.`)
  const plan = []
  for (const [key, value] of Object.entries(fields)) {
    const def = SHEETS[type].columns.find((c) => c.key === key)
    const col = table.cols.get(key)
    if (!def || !col) throw new WorkbookError('layout', `${table.ws.name} has no column for ${key}.`)
    const cell = table.ws.getCell(row, col)
    if (isFormula(cell.value)) {
      throw new WorkbookError('formula', `${table.ws.name} ${cell.address} holds a formula, so JARVIS will not overwrite it.`)
    }
    plan.push([cell, def.kind, value, col])
  }
  const touched = new Set()
  for (const [cell, kind, value, col] of plan) {
    setCell(cell, kind, value)
    touched.add(addr(table.ws, row, col))
  }
  return { touched }
}

export async function toBytes(wb) {
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

/* ------------------------------------------------------------- verification */

/**
 * A canonical text form of a value, for comparison: object keys in sorted
 * order, because the same style read from Excel's file and from the
 * library's own lists its properties in a different order.
 */
function sig(value) {
  return JSON.stringify(canonical(value))
}

function canonical(v) {
  if (v instanceof Date) return `D:${v.toISOString()}`
  if (Array.isArray(v)) return v.map(canonical)
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = canonical(v[k])
    return out
  }
  return v
}

/**
 * Everything about a workbook that a write must not disturb: every cell's
 * value, formula and style, every sheet in order, merges, and defined names.
 */
export function fingerprint(wb) {
  const cells = new Map()
  const sheets = []
  for (const ws of wb.worksheets) {
    sheets.push(`${ws.name}|${ws.state ?? 'visible'}`)
    ws.eachRow({ includeEmpty: true }, (row, r) => {
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        const v = cell.value
        if ((v === null || v === undefined) && !cell.style?.numFmt && !cell.style?.font && !cell.style?.fill && !cell.style?.border) return
        cells.set(`${ws.name}!${r}:${c}`, `${sig(v)}|${sig(cell.style ?? null)}`)
      })
    })
    cells.set(`${ws.name}!merges`, sig(Object.keys(ws._merges ?? {}).sort()))
    cells.set(`${ws.name}!validations`, sig(ws.dataValidations?.model ?? null))
  }
  let names = []
  try {
    names = wb.definedNames.model ?? []
  } catch {
    names = []
  }
  return { sheets, cells, names: sig(names) }
}

/**
 * Parses the bytes about to be written and checks that the only differences
 * from `before` are the cells in `touched` and the sheets in `added`.
 */
export async function verifyWrite(before, bytes, touched, added = []) {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(bytes)
  } catch (err) {
    throw new WorkbookError('verify', `The updated workbook could not be read back (${err?.message ?? err}); nothing was saved.`)
  }
  const after = fingerprint(wb)
  const fresh = new Set(added)
  const expectSheets = [...before.sheets, ...added.map((n) => `${n}|visible`)]
  if (sig(after.sheets) !== sig(expectSheets)) {
    throw new WorkbookError('verify', 'The sheets in the workbook would have changed; nothing was saved.')
  }
  if (after.names !== before.names) throw new WorkbookError('verify', 'Named ranges would have changed; nothing was saved.')
  const inAdded = (k) => fresh.has(k.slice(0, k.lastIndexOf('!')))
  for (const [k, v] of before.cells) {
    if (touched.has(k) || inAdded(k)) continue
    if (after.cells.get(k) !== v) {
      throw new WorkbookError('verify', `Cell ${k.replace(/!(\d+):(\d+)$/, ' row $1 column $2')} would have changed unexpectedly; nothing was saved.`)
    }
  }
  for (const k of after.cells.keys()) {
    if (before.cells.has(k) || touched.has(k) || inAdded(k)) continue
    throw new WorkbookError('verify', `An unexpected cell (${k}) would have been added; nothing was saved.`)
  }
  return wb
}

/* ----------------------------------------------------------------- template */

function styleHeader(cell) {
  cell.style = {
    ...cell.style,
    font: { bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E5F' } },
    alignment: { vertical: 'middle' },
  }
}

/** A new, empty garage workbook. */
export async function createTemplate(title = 'Garage Records') {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'JARVIS Automotive'
  wb.title = title
  wb.created = new Date()
  for (const type of RECORD_TYPES) {
    const def = SHEETS[type]
    const ws = wb.addWorksheet(def.sheet, { views: [{ state: 'frozen', ySplit: 1 }] })
    def.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1)
      col.width = c.width
      const cell = ws.getCell(1, i + 1)
      cell.value = c.header
      styleHeader(cell)
    })
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: def.columns.length } }
  }
  return toBytes(wb)
}
