import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseNumber, parseRows, rowsFromCsv } from './parse'
import { linesFromPieces, type TextPiece } from './pdfLines'
import { checkFile, decodeText } from './validate'
import { importBytes, ImportError } from './importer'
import { maskVin, scrub } from './privacy'
import { evidence, scanContext } from './context'
import { customerReport } from './report'
import {
  addThread,
  CASES_KEY,
  createCase,
  loadCases,
  newFinding,
  newTest,
  saveCases,
  setFinding,
  upsert,
  vehicles,
} from './cases'
import type { Row, ScanReport } from './types'

const SAMPLES = new URL('../../../public/samples/', import.meta.url)
const csvBytes = () => new Uint8Array(readFileSync(new URL('xtool-ip919-sample-livedata.csv', SAMPLES)))
const pdfBytes = () => new Uint8Array(readFileSync(new URL('xtool-ip919-sample-report.pdf', SAMPLES)))

/** The browser path, with pdf.js's Node build standing in for the worker. */
async function pdfReport(bytes: Uint8Array): Promise<ScanReport> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0 })
  const doc = await task.promise
  const rows: Row[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent()
    rows.push(...linesFromPieces(content.items as TextPiece[], p))
  }
  await task.destroy()
  return parseRows({ fileName: 'xtool-ip919-sample-report.pdf', kind: 'pdf', rows })
}

const csv = (text: string) => parseRows({ fileName: 't.csv', kind: 'csv', rows: rowsFromCsv(text) })

// ------------------------------------------------------------------ PDF

test('sample PDF: vehicle, codes with status and module, and their page/line', async () => {
  const r = await pdfReport(pdfBytes())
  assert.equal(r.sample, true, 'the SAMPLE label in the file is honoured')
  assert.equal(r.vehicle.vin, 'WBA0SAMPLE0000001')
  assert.equal(r.vehicle.make, 'BMW')
  assert.equal(r.vehicle.model, '320d (F30)')
  assert.equal(r.vehicle.mileage, '98,450 mi')
  assert.equal(r.vehicle.engine, 'N47D20C 2.0 Diesel')
  assert.deepEqual(
    r.dtcs.map((d) => [d.code, d.status, d.module]),
    [
      ['P0299', 'current', 'Engine Control Module (DDE)'],
      ['P0401', 'stored', 'Engine Control Module (DDE)'],
    ],
  )
  assert.equal(r.dtcs[0].description, 'Turbocharger/Supercharger "A" Underboost Condition')
  assert.equal(r.dtcs[0].source.page, 2)
  assert.match(r.dtcs[0].source.raw, /P0299/)
  assert.deepEqual(
    r.clearSystems.map((s) => s.module),
    ['Transmission (EGS)', 'ABS / DSC', 'Airbag (ACSM)'],
  )
})

test('sample PDF: readings keep the file’s units and ranges', async () => {
  const r = await pdfReport(pdfBytes())
  const by = Object.fromEntries(r.measurements.map((m) => [m.name, m]))
  assert.equal(r.measurements.length, 9)
  assert.equal(by['Coolant temperature'].unit, '°C')
  assert.equal(by['Coolant temperature'].numeric, 88)
  assert.deepEqual(by['Coolant temperature'].range, { min: 80, max: 105, raw: '80-105' })
  assert.equal(by['Coolant temperature'].outOfRange, false)
  assert.equal(by['Mass air flow'].unit, 'mg/stroke')
  assert.equal(by['Boost pressure (actual)'].unit, 'hPa', '"(actual)" is part of the name, not a unit')
  // No range in the file -> no verdict, rather than one of ours.
  assert.equal(by['Boost pressure (actual)'].outOfRange, null)
  assert.equal(by['Rail pressure'].source.page, 2)
})

test('sample PDF: customer details are captured locally', async () => {
  const r = await pdfReport(pdfBytes())
  assert.equal(r.customer.name, 'Sample Customer')
  assert.equal(r.customer.phone, '07700 900123')
  assert.equal(r.customer.registration, 'AB15 CDE')
})

test('pdf lines: pieces on one baseline split into cells at column gaps', () => {
  const p = (str: string, x: number, y: number, width: number): TextPiece => ({
    str, transform: [10, 0, 0, 10, x, y], width, height: 10,
  })
  const rows = linesFromPieces(
    [p('88', 290, 700, 11), p('Coolant', 50, 700, 36), p('temperature', 89, 700, 55), p('°C', 360, 700, 11), p('Live Data', 50, 720, 45)],
    3,
  )
  assert.deepEqual(rows, [
    { page: 3, line: 1, cells: ['Live Data'] },
    { page: 3, line: 2, cells: ['Coolant temperature', '88', '°C'] },
  ])
})

// ------------------------------------------------------------------ CSV

test('sample CSV: time-series live data becomes one reading per channel with its spread', () => {
  const r = parseRows({ fileName: 'x.csv', kind: 'csv', rows: rowsFromCsv(decodeText(csvBytes())) })
  assert.equal(r.sample, true)
  assert.equal(r.vehicle.vin, 'WBA0SAMPLE0000001')
  assert.equal(r.customer.registration, 'AB15 CDE')
  assert.deepEqual(r.dtcs.map((d) => [d.code, d.status, d.module]), [['P0299', 'current', 'DDE (Engine)']])
  const boost = r.measurements.find((m) => m.name === 'Boost pressure actual')!
  assert.equal(boost.unit, 'hPa')
  assert.deepEqual(boost.samples, { count: 10, min: 1012, max: 1431 })
  assert.equal(boost.value, '1080', 'the value shown is the last sample, as the source note says')
  assert.match(boost.source.raw, /10 samples, rows 15–24/)
  assert.equal(r.measurements.find((m) => m.name === 'Accelerator pedal')?.unit, '%')
})

test('csv: quoted cells, semicolons and decimal commas', () => {
  const r = csv('Name;Value;Unit;Min;Max\n"Battery; main";12,4;V;12,0;14,8\nIntake air temp;31;°C;;\n')
  assert.equal(r.measurements[0].name, 'Battery; main')
  assert.equal(r.measurements[0].numeric, 12.4)
  assert.equal(r.measurements[0].value, '12,4', 'the printed value is kept as printed')
  // Min/max with decimal commas are not a parseable range: none rather than a wrong one.
  assert.equal(r.measurements[1].unit, '°C')
})

test('csv: a range from the file flags an out-of-range value; no range, no flag', () => {
  const r = csv('Parameter,Value,Unit,Range\nBattery voltage,11.1,V,12.0-14.8\nBoost,900,hPa,\n')
  assert.equal(r.measurements[0].outOfRange, true)
  assert.equal(r.measurements[1].outOfRange, null)
})

test('codes: full codes with failure-type bytes, status words split out, repeats merged', () => {
  const r = csv('U0100-87 Lost communication with ECM/PCM (Intermittent)\n1. P0300 Random misfire detected\nP0300 Random misfire detected\n')
  assert.deepEqual(r.dtcs.map((d) => [d.code, d.status, d.description]), [
    ['U0100-87', 'intermittent', 'Lost communication with ECM/PCM'],
    ['P0300', 'unknown', 'Random misfire detected'],
  ])
  assert.ok(r.warnings.some((w) => /1 repeated fault code line was merged/.test(w)))
})

test('codes: a code mentioned mid-sentence is not taken as a reported code', () => {
  const r = csv('Note,see P0299 guidance in manual\n')
  assert.equal(r.dtcs.length, 0)
})

test('live data: "OK" is a reading, not a fault-free system', () => {
  const r = csv('Live Data\nBrake light switch,OK\nClutch switch,Released\n')
  assert.equal(r.clearSystems.length, 0)
  assert.deepEqual(r.measurements.map((m) => [m.name, m.value, m.numeric]), [
    ['Brake light switch', 'OK', null],
    ['Clutch switch', 'Released', null],
  ])
})

test('missing information is reported, not filled in', () => {
  const r = csv('Code,Description\nP0420,\n')
  assert.equal(r.dtcs[0].description, '')
  assert.ok(r.warnings.includes('No VIN was found in the file.'))
  assert.ok(r.warnings.includes('The make and model were not stated in the file.'))
  assert.ok(r.warnings.includes('No live data or sensor readings were found.'))
})

test('an invalid VIN is refused with a warning', () => {
  const r = csv('VIN,WBA123\nP0101 MAF range\n')
  assert.equal(r.vehicle.vin, undefined)
  assert.ok(r.warnings.some((w) => /not a valid 17-character VIN/.test(w)))
})

test('numbers are read without guessing the locale', () => {
  assert.equal(parseNumber('98,450'), 98450)
  assert.equal(parseNumber('1,25'), 1.25)
  assert.equal(parseNumber('-3.5'), -3.5)
  assert.equal(parseNumber('ON'), null)
})

// --------------------------------------------------------------- import

test('import: wrong, empty and unreadable files are refused with a reason', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])
  assert.match((checkFile('scan.pdf', 8, png) as { error: string }).error, /photo/)
  assert.match((checkFile('scan.csv', 4, new Uint8Array([0x50, 0x4b, 3, 4]))).ok ? '' : 'workbook', /workbook/)
  assert.match((checkFile('a.pdf', 0, new Uint8Array()) as { error: string }).error, /empty/)
  assert.match((checkFile('a.docx', 10, new Uint8Array(10)) as { error: string }).error, /not a PDF or CSV/)
  assert.equal(checkFile('report.PDF', 10, new TextEncoder().encode('%PDF-1.7')).ok, true)

  await assert.rejects(importBytes('blank.csv', new TextEncoder().encode('hello,world\nfoo,bar\n')), ImportError)
  await assert.rejects(importBytes('fake.pdf', new TextEncoder().encode('not a pdf')), /not a PDF file/)
})

test('import: the sample CSV imports through the same path the browser uses', async () => {
  const r = await importBytes('xtool-ip919-sample-livedata.csv', csvBytes())
  assert.equal(r.kind, 'csv')
  assert.equal(r.dtcs[0].code, 'P0299')
})

test('import: Windows-1252 degree signs survive', () => {
  const bytes = new Uint8Array([...new TextEncoder().encode('Name,Value,Unit\nCoolant,90,'), 0xb0, 0x43, 0x0a])
  assert.equal(csv(decodeText(bytes)).measurements[0].unit, '°C')
})

// -------------------------------------------------------------- privacy

test('privacy: personal details are scrubbed from free text', () => {
  const out = scrub('Rang Sample Customer on 07700 900123, mail a@b.co.uk, reg ab15cde, VIN WBA0SAMPLE0000001, SW1A 1AA', {
    name: 'Sample Customer',
  })
  assert.doesNotMatch(out, /Sample Customer|07700|a@b|ab15cde|0000001|SW1A/)
  assert.match(out, /WBA0SAMPLE0\*{6}/)
  // Things a diagnosis needs survive.
  assert.equal(scrub('P0299 at 98,450 mi on 2026-10-20, boost 1420 hPa, N47 2nd gear'), 'P0299 at 98,450 mi on 2026-10-20, boost 1420 hPa, N47 2nd gear')
  assert.equal(maskVin('WBA0SAMPLE0000001'), 'WBA0SAMPLE0******')
})

test('privacy: the AI context carries the scan but never the customer', async () => {
  const r = await pdfReport(pdfBytes())
  let c = createCase(r, 'conv-1')
  c = { ...c, notes: 'Customer Sample Customer says it goes into limp mode. Call 07700 900123.' }
  c = { ...c, tests: [newTest('Smoke test intake', 'Leak found at intercooler hose')] }
  const ctx = scanContext(c)
  assert.doesNotMatch(ctx, /Sample Customer|07700|AB15 CDE|WBA0SAMPLE0000001|xtool-ip919-sample-report/)
  assert.match(ctx, /SAMPLE DATA/)
  assert.match(ctx, /VIN WBA0SAMPLE0\*{6}/)
  assert.match(ctx, /P0299 \[current\] Engine Control Module \(DDE\): Turbocharger/)
  assert.match(ctx, /Coolant temperature \[Engine Control Module \(DDE\)\]: 88 °C, report range 80-105 \(p2 L\d+\)/)
  assert.match(ctx, /never say a component is faulty/)
  assert.match(ctx, /Smoke test intake: Leak found at intercooler hose/)
  assert.match(ctx, /limp mode/)
})

// ------------------------------------------------------- report + cases

test('customer report: nothing is called confirmed without recorded evidence', async () => {
  const r = await pdfReport(pdfBytes())
  let c = createCase(r, 'conv-1')
  let text = customerReport(c)
  assert.match(text, /DRAFT/)
  assert.match(text, /SAMPLE DATA/)
  assert.match(text, /No fault has been confirmed by testing yet/)
  assert.match(text, /P0299 — Turbocharger\/Supercharger "A" Underboost Condition \(active at the time of the scan\)/)
  assert.doesNotMatch(text, /faulty|failed part has/i)

  const refused = setFinding(c, newFinding('Split intercooler hose', 'confirmed', ''))
  assert.ok(refused.error)
  assert.equal(refused.case.findings.length, 0)

  c = setFinding(c, newFinding('Split intercooler hose', 'confirmed', 'Smoke test showed a leak at the hose.')).case
  c = setFinding(c, newFinding('EGR valve sticking', 'suspected', '')).case
  text = customerReport(c)
  assert.match(text, /Confirmed by testing: Split intercooler hose\. Smoke test showed a leak/)
  assert.match(text, /Still being investigated: EGR valve sticking/)
})

test('cases: saved, reloaded, and grouped by vehicle across files', async () => {
  const mem = new Map<string, string>()
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
  const pdf = createCase(await pdfReport(pdfBytes()), 'conv-1', 1000)
  const fromCsv = createCase(await importBytes('x.csv', csvBytes()), 'conv-2', 2000)
  let list = upsert(upsert([], pdf, 1000), fromCsv, 2000)
  list = upsert(list, addThread(list[0], { at: 3000, role: 'user', text: 'Why underboost?', conversationId: 'conv-3' }), 3000)
  assert.equal(saveCases(store, list), null)

  const back = loadCases(store)
  assert.equal(back.error, null)
  assert.equal(back.cases.length, 2)
  assert.deepEqual(back.cases[0].conversationIds, ['conv-1', 'conv-3'])
  assert.equal(back.cases[0].thread[0].text, 'Why underboost?')
  const v = vehicles(back.cases)
  assert.equal(v.length, 1, 'both files are the same VIN')
  assert.equal(v[0].count, 2)
  assert.equal(v[0].label, 'BMW 320d (F30)')
  assert.equal(v[0].latest.id, pdf.id, 'the most recently updated case is the one to reopen')
})

test('cases: full or broken storage is reported, not thrown', () => {
  const full = { getItem: () => '{nope', setItem: () => { throw new Error('QuotaExceeded') } }
  assert.match(saveCases(full, [])!, /could not be saved/)
  assert.match(loadCases(full).error!, /could not be read/)
  assert.equal(loadCases({ getItem: (k: string) => (k === CASES_KEY ? '[{"id":1}]' : null), setItem: () => {} }).cases.length, 0)
})

test('privacy: customer rows after a live-data table are not readings, and never reach the AI', () => {
  const r = csv(
    'Parameter,Value,Unit\nEngine speed,800,rpm\nCustomer,Jane Smith\nPhone,07700 900123\nEmail,jane@example.com\nVIN,WBA0SAMPLE0000009\n',
  )
  assert.deepEqual(r.measurements.map((m) => m.name), ['Engine speed'])
  assert.equal(r.customer.name, 'Jane Smith')
  assert.equal(r.customer.email, 'jane@example.com')
  assert.equal(r.vehicle.vin, 'WBA0SAMPLE0000009')
  const ctx = scanContext(createCase(r, 'conv-1'))
  assert.doesNotMatch(ctx, /Jane|07700|jane@|WBA0SAMPLE0000009/)
})

test('privacy: personal details anywhere in imported text are scrubbed at the AI boundary', () => {
  // A reading and a code description carrying details the parser cannot know are personal.
  const r = csv('Code,Description\nP0420,Call owner on 07700 900456 re cat\n\nName,Value\nNote for jo@x.co.uk,1\n')
  const ctx = scanContext(createCase(r, 'conv-1'))
  assert.doesNotMatch(ctx, /07700|jo@x/)
  assert.match(ctx, /P0420 \[status not stated\] Call owner on \[phone withheld\] re cat/)
})

test('privacy: customer rows in indexed or module-prefixed tables are still recognised', () => {
  const r = csv('No,Parameter,Value\n1,Engine speed,800\n2,Customer,Jane Smith\n3,Address,12 High Street\nDDE,Owner,J Smith\n')
  assert.deepEqual(r.measurements.map((m) => m.name), ['Engine speed'])
  assert.equal(r.customer.name, 'Jane Smith')
  assert.equal(r.customer.address, '12 High Street')
  const ctx = scanContext(createCase(r, 'conv-1'))
  assert.doesNotMatch(ctx, /Jane|High Street|J Smith/)
})

test('privacy: several customer fields on one row are split, so each can be redacted', () => {
  for (const prefix of ['', '4,', 'DDE,']) {
    const head = prefix ? 'No,Parameter,Value,Unit\n' : 'Parameter,Value,Unit\n'
    const r = csv(
      `${head}${prefix}Engine speed,800,rpm\n${prefix}Customer,Jane Smith,Registration,AB15 CDE\n${prefix}Owner note,Jane Smith reported rough idle,\n`,
    )
    assert.equal(r.customer.name, 'Jane Smith', prefix)
    assert.equal(r.customer.registration, 'AB15 CDE', prefix)
    const c = { ...createCase(r, 'conv-1'), notes: 'Jane Smith says it idles rough' }
    const ctx = scanContext(c)
    assert.doesNotMatch(ctx, /Jane Smith|AB15/, prefix)
  }
  // Outside a table the same row is fields too, never a reading.
  const free = csv('Live Data\nCustomer,Jane Smith,Phone,07700 900123\nBoost,1400,hPa\n')
  assert.deepEqual(free.measurements.map((m) => m.name), ['Boost'])
  assert.equal(free.customer.phone, '07700 900123')
})

test('privacy: mixed standalone and inline labels on a customer row split into clean fields', () => {
  const r = csv('Parameter,Value,Unit\nEngine speed,800,rpm\nCustomer,Jane Smith,Registration: AB15 CDE\nOwner note,Jane Smith reported rough idle,\n')
  assert.equal(r.customer.name, 'Jane Smith')
  assert.equal(r.customer.registration, 'AB15 CDE')
  const r2 = csv('Parameter,Value,Unit\nEngine speed,800,rpm\nCustomer,Jane Smith,Make,BMW\nOwner note,Jane Smith reported rough idle,\n')
  assert.equal(r2.customer.name, 'Jane Smith')
  assert.equal(r2.vehicle.make, 'BMW')
  for (const x of [r, r2]) {
    const ctx = scanContext({ ...createCase(x, 'conv-1'), notes: 'Jane Smith called' })
    assert.doesNotMatch(ctx, /Jane Smith|AB15/)
  }
})

test('privacy: every labelled personal value is redacted, not just the first per field', () => {
  const r = csv('Customer,Jane Smith\nOwner,John Brown\nCode,Description,Status\nP0299,John Brown reports loss of power,Current\n')
  assert.equal(r.customer.name, 'Jane Smith')
  assert.deepEqual(r.redact, ['Jane Smith', 'John Brown'])
  const ctx = scanContext({ ...createCase(r, 'conv-1'), notes: 'Spoke to John Brown and Jane Smith' })
  assert.doesNotMatch(ctx, /John Brown|Jane Smith/)
  assert.match(ctx, /P0299 \[current\] \[withheld\] reports loss of power/)
})

test('privacy: short labelled names are redacted, as whole words only', () => {
  const r = csv('Customer,李雷\nCode,Description\nP0299,李雷 reports loss of power\n')
  assert.doesNotMatch(scanContext(createCase(r, 'c')), /李雷/)
  assert.equal(scrub('Al says the manual gearbox is fine', ['Al']), '[withheld] says the manual gearbox is fine')
})

test('privacy: a labelled customer row inside a time series is not a sample', () => {
  const r = csv('Time,Engine speed (rpm)\n0,800\n1,Customer,Jane Smith\n2,900\n\nCode,Description\nP0299,Jane Smith reports loss of power\n')
  assert.equal(r.customer.name, 'Jane Smith')
  assert.deepEqual(r.measurements[0].samples, { count: 2, min: 800, max: 900 })
  assert.doesNotMatch(scanContext(createCase(r, 'c')), /Jane Smith/)
})

const fixture = (name: string) =>
  readFileSync(new URL(`../../../evals/cases/${name}`, import.meta.url), 'utf8')

test('evidence: freeze frame is told apart from live data, and a complete case asks only for tests and symptoms', () => {
  const r = csv(fixture('case-a-complete.csv'))
  const freeze = r.measurements.filter((m) => m.frame === 'freeze').map((m) => m.name)
  assert.deepEqual(freeze, ['Engine speed', 'Boost pressure actual', 'Boost pressure specified', 'Coolant temperature', 'Vehicle speed'])
  const c = createCase(r, 'conv')
  const ev = evidence(c)
  assert.ok(ev.scanner.some((x) => /5 freeze-frame values/.test(x)), ev.scanner.join(' | '))
  assert.ok(ev.scanner.some((x) => /recorded over time/.test(x)))
  assert.ok(!ev.missing.some((x) => /freeze-frame|live data|make and model|engine code/.test(x)), ev.missing.join(' | '))
  assert.ok(ev.missing.some((x) => /technician test results/.test(x)))
  const ctx = scanContext(c)
  assert.match(ctx, /Boost pressure actual \[freeze frame — when the code set\]: 1398 hPa/)
  assert.match(ctx, /Never claim it is everything the scan tool recorded/)
  // A recorded test is the mechanic's evidence, and stops being missing.
  const tested = { ...c, tests: [newTest('Smoke test', 'Leak at intercooler hose')] }
  assert.ok(!evidence(tested).missing.some((x) => /test results/.test(x)))
  assert.ok(evidence(tested).mechanic.includes('1 test result'))
})

test('evidence: a codes-only export asks for live data, freeze frame and the engine, and invents none of them', () => {
  const c = createCase(csv(fixture('case-b-codes-only.csv')), 'conv')
  const ev = evidence(c)
  for (const want of [/freeze-frame/, /live-data recording \(CSV\)/, /engine code/, /mileage/, /model year/]) {
    assert.ok(ev.missing.some((x) => want.test(x)), String(want))
  }
  const ctx = scanContext(c)
  assert.match(ctx, /Readings: none were extracted from the file/)
  assert.match(ctx, /From the scan file: 2 fault codes\./)
  const bare = evidence(createCase(csv(fixture('case-c-bare.csv')), 'conv'))
  assert.ok(bare.scanner[0].includes('no status stated') && bare.scanner[0].includes('no description'), bare.scanner[0])
  assert.ok(bare.missing.some((x) => /make and model/.test(x)))
})

test('cases: no saved case is dropped to make room, however many there are', () => {
  const mem = new Map<string, string>()
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
  const r = csv('Code,Description\nP0299,Underboost')
  const many = Array.from({ length: 320 }, (_, i) => createCase(r, 'conv', 1000 + i))
  assert.equal(saveCases(store, many), null)
  assert.equal(loadCases(store).cases.length, 320)
  assert.equal(loadCases(store).cases[0].id, many[0].id)
})
