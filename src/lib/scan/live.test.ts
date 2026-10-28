import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseRows, rowsFromCsv } from './parse'
import { decodeText } from './validate'
import { importBytes } from './importer'
import { MAX_CELLS, parseHeading, parseStamp } from './series'
import {
  analyse,
  compare,
  correlation,
  DEFAULT_SETTINGS,
  movesOf,
  pairs,
  spikesOf,
  trendOf,
  type Point,
} from './analysis'
import { liveContext, MAX_TABLE_CELLS } from './liveContext'
import { scanContext } from './context'
import { attachRecording, CASES_KEY, createCase, loadCases, saveCases } from './cases'
import type { Recording, ScanReport } from './types'

/**
 * Live-data import and analysis, checked against numbers worked out by hand
 * from the fixtures — no model involved. The fixtures are SAMPLE DATA: the
 * Ford Focus file is our own simulated test recording, and the files in
 * evals/cases/live are synthetic. None is a real XTOOL export.
 */

const SAMPLES = new URL('../../../public/samples/', import.meta.url)
const LIVE = new URL('../../../evals/cases/live/', import.meta.url)
const read = (dir: URL, name: string) => decodeText(new Uint8Array(readFileSync(new URL(name, dir))))
const csv = (text: string, fileName = 't.csv') => parseRows({ fileName, kind: 'csv', rows: rowsFromCsv(text) })
const only = (r: ScanReport): Recording => {
  assert.equal(r.recordings?.length, 1, 'one recording')
  return r.recordings![0]
}
const ch = (rec: Recording, name: string) => {
  const c = rec.channels.find((x) => x.name === name)
  assert.ok(c, `channel ${name} in ${rec.channels.map((x) => x.name).join(', ')}`)
  return c!
}
const sum = (rec: Recording, name: string) => analyse(rec).channels.find((s) => s.name === name)!

// --------------------------------------------------------------- headings

test('headings: name, unit and absolute/gauge, from brackets, underscores and spaces', () => {
  const cases: [string, string, string, string, string?][] = [
    ['MAP_Actual_mbar_abs', 'MAP Actual', 'mbar', 'pressure', 'absolute'],
    ['Boost pressure actual (hPa)', 'Boost pressure actual', 'hPa', 'pressure', 'unstated'],
    ['Boost [kPa abs]', 'Boost', 'kPa', 'pressure', 'absolute'],
    ['Boost_Gauge_bar_gauge', 'Boost Gauge', 'bar', 'pressure', 'gauge'],
    ['Boost_psig', 'Boost', 'psi', 'pressure', 'gauge'],
    ['Fuel_Rail_Commanded_bar', 'Fuel Rail Commanded', 'bar', 'pressure', 'unstated'],
    ['Engine_RPM', 'Engine RPM', 'rpm', 'rotation'],
    ['RPM', 'RPM', 'rpm', 'rotation'],
    ['Vehicle_Speed_kmh', 'Vehicle Speed', 'km/h', 'speed'],
    ['Accelerator_Pedal_pct', 'Accelerator Pedal', '%', 'percent'],
    ['Coolant_Temp_C', 'Coolant Temp', '°C', 'temperature'],
    ['Intake air temp °C', 'Intake air temp', '°C', 'temperature'],
    ['MAF_g_per_s', 'MAF', 'g/s', 'flow'],
    ['Battery_V', 'Battery', 'V', 'voltage'],
    ['Boost kPa', 'Boost', 'kPa', 'pressure', 'unstated'],
  ]
  for (const [h, name, unit, quantity, ref] of cases) {
    const p = parseHeading(h)
    assert.deepEqual([p.name, p.unit, p.quantity], [name, unit, quantity], h)
    assert.equal(p.pressure?.ref, ref, `${h}: pressure reference`)
  }
})

test('headings: a word that only might be a unit is not taken as one', () => {
  for (const h of ['Sensor_A', 'Bank_C', 'Throttle A', 'Lambda_Bank1', 'Vehicle speed (actual)', 'Misfire_Count_Cyl2_cumulative']) {
    assert.equal(parseHeading(h).unit, '', h)
  }
  assert.equal(parseHeading('Vehicle speed (actual)').name, 'Vehicle speed (actual)', '"(actual)" stays in the name')
  assert.equal(parseHeading('Lambda_Bank1').quantity, 'lambda')
  assert.equal(parseHeading('Misfire_Count_Cyl2_cumulative').quantity, 'count')
})

test('timestamps: elapsed numbers, clock times and dates', () => {
  assert.deepEqual(parseStamp('12.5'), { kind: 'number', n: 12.5 })
  assert.deepEqual(parseStamp('14:05:01.250'), { kind: 'clock', sec: 14 * 3600 + 5 * 60 + 1.25, abs: false, day: '' })
  assert.deepEqual(parseStamp('01:05.5'), { kind: 'clock', sec: 65.5, abs: false, day: '' }, 'mm:ss.f')
  const iso = parseStamp('2026-10-21T14:05:01Z')
  assert.equal(iso?.kind, 'clock')
  assert.equal(parseStamp('21/10/2026 14:05:01')?.kind, 'clock')
  assert.equal(parseStamp('25:61:00'), null, 'not a time')
  assert.equal(parseStamp('n/a'), null)
  assert.equal(parseStamp(''), null)
})

// -------------------------------------------------------- the Ford file

test('Ford Focus test file: every channel, unit and sample read as printed', async () => {
  const r = await importBytes('ford-focus-livedata-test.csv', new Uint8Array(readFileSync(new URL('ford-focus-livedata-test.csv', SAMPLES))))
  const rec = only(r)
  assert.equal(rec.time.header, 'Time_s')
  assert.equal(rec.time.unit, 's')
  assert.equal(rec.t.length, 19)
  assert.deepEqual(rec.t.slice(0, 3), [0, 1, 2])
  assert.equal(rec.lines[0], 2)
  assert.equal(rec.lines[18], 20)
  assert.equal(rec.channels.length, 14)
  assert.deepEqual(rec.issues, [])
  const units = Object.fromEntries(rec.channels.map((c) => [c.name, c.unit]))
  assert.deepEqual(units, {
    'Engine RPM': 'rpm',
    'Vehicle Speed': 'km/h',
    'Accelerator Pedal': '%',
    'Coolant Temp': '°C',
    'Intake Air Temp': '°C',
    'MAP Requested': 'mbar',
    'MAP Actual': 'mbar',
    'STFT Bank1': '%',
    'LTFT Bank1': '%',
    'Lambda Bank1': '',
    'Fuel Rail Commanded': 'bar',
    'Fuel Rail Actual': 'bar',
    MAF: 'g/s',
    'Misfire Count Cyl2 cumulative': '',
  })
  assert.equal(ch(rec, 'MAP Actual').pressure?.ref, 'absolute', 'the heading says _abs')
  assert.equal(ch(rec, 'Fuel Rail Actual').pressure?.ref, 'unstated', 'nothing in the heading says absolute or gauge')
  assert.deepEqual(ch(rec, 'MAP Actual').values.slice(0, 4), [595, 645, 737, 855])
  assert.deepEqual(ch(rec, 'Lambda Bank1').values.slice(-3), [1.0, 1.0, 1.0])
  // The importer's one-line summaries are unchanged in shape.
  const map = r.measurements.find((m) => m.name === 'MAP Actual')!
  assert.deepEqual(map.samples, { count: 19, min: 595, max: 1620 })
  assert.equal(map.value, '613', 'last sample, as printed')
  // The file name is not evidence of the vehicle.
  assert.equal(r.vehicle.make, undefined)
  assert.equal(r.vehicle.model, undefined)
})

test('Ford Focus test file: comparisons, rises and counts by hand', () => {
  const rec = only(csv(read(SAMPLES, 'ford-focus-livedata-test.csv'), 'ford.csv'))
  const a = analyse(rec)
  assert.deepEqual(
    a.comparisons.map((c) => [c.reference.name, c.measured.name]),
    [
      ['MAP Requested', 'MAP Actual'],
      ['Fuel Rail Commanded', 'Fuel Rail Actual'],
    ],
  )
  const [map, rail] = a.comparisons
  // Row 10 (8 s): MAP 1560 actual against 1640 requested; rail 109 against 117.
  assert.equal(map.worstBelow?.diff, -80)
  assert.equal(map.worstBelow?.at.line, 10)
  assert.equal(map.worstBelow?.at.t, 8)
  assert.ok(Math.abs(map.worstBelow!.pct! + 4.878) < 0.01)
  assert.equal(rail.worstBelow?.diff, -8)
  assert.equal(rail.worstBelow?.at.line, 10)
  // At the default 10% neither stays out of line; at 5% the rail does, 6–8 s.
  assert.deepEqual([map.runs.length, rail.runs.length], [0, 0])
  const at5 = compare(rec, rail.reference, rail.measured, { deviationPct: 5, minDuration: 1 })
  assert.equal(at5.runs.length, 1)
  assert.deepEqual([at5.runs[0].from.t, at5.runs[0].to.t, at5.runs[0].from.line, at5.runs[0].to.line], [6, 8, 8, 10])
  assert.equal(compare(rec, map.reference, map.measured, { deviationPct: 5, minDuration: 1 }).runs.length, 0, 'MAP peaks at 4.88%')

  // RPM rises 1450 → 2570 over rows 2–12, then falls.
  assert.equal(a.rpm?.name, 'Engine RPM')
  assert.equal(a.duringRpmRise.length, 1)
  const w = a.duringRpmRise[0]
  assert.deepEqual([w.move.from.v, w.move.to.v, w.move.from.line, w.move.to.line], [1450, 2570, 2, 12])
  const change = (n: string) => w.changes.find((c) => c.channel.name === n)!.change
  assert.equal(change('MAP Actual'), 950)
  assert.equal(change('STFT Bank1'), 22)
  assert.equal(change('Misfire Count Cyl2 cumulative'), 10)

  assert.deepEqual(sum(rec, 'Misfire Count Cyl2 cumulative').increments!.map((p) => p.t), [4, 6, 7, 8, 9, 10, 11])
  assert.equal(sum(rec, 'LTFT Bank1').trend.kind, 'constant')
  assert.deepEqual(sum(rec, 'Coolant Temp').moves, [], 'one step of its resolution is not a rise')
  assert.deepEqual(a.gaps, [])
  assert.ok(a.suggestions.some((x) => /Barometric/.test(x) && /Fuel Rail/.test(x) && !/MAP/.test(x)))
})

test('Ford Focus test file: what Claude is given', () => {
  const r = csv(read(SAMPLES, 'ford-focus-livedata-test.csv'), 'ford-focus-livedata-test.csv')
  const text = scanContext(createCase(r, 'c'))
  assert.match(text, /\[LIVE DATA ANALYSIS/)
  assert.match(text, /MEASURED ABNORMALITY at most, never a confirmed mechanical fault/)
  assert.match(text, /not manufacturer specifications/)
  assert.match(text, /MAP Actual \[mbar, absolute \(heading says "abs"\)\]/)
  assert.match(text, /Fuel Rail Actual \[bar, absolute or gauge NOT stated in the file\]/)
  assert.match(text, /actual below requested by up to 80 mbar \(4\.88% of requested\) at 8s \(row 10\)/)
  assert.match(text, /Samples — all 19 rows/)
  assert.match(text, /\n10,8,2450,52,33,91,28,1640,1560,24,12,1\.06,117,109,35\.9,7\n/, 'row 10 exactly as recorded')
  assert.match(text, /Vehicle: (?!.*Ford)/, 'the file name is not taken as the vehicle')
  assert.doesNotMatch(text, /barometric pressure (?:was|is) \d/i, 'no value for a channel that was not recorded')
})

// ---------------------------------------------------------- the BMW sample

test('BMW sample CSV: the specified/actual boost shortfall, by hand', () => {
  const rec = only(csv(read(SAMPLES, 'xtool-ip919-sample-livedata.csv')))
  const [c] = analyse(rec).comparisons
  assert.deepEqual([c.reference.name, c.measured.name], ['Boost pressure specified', 'Boost pressure actual'])
  assert.equal(c.runs.length, 1)
  const run = c.runs[0]
  // 1.0 s (row 17, 1180 vs 1320, 10.6%) to 4.0 s (row 23, 1350 vs 1700); 4.5 s is 1.8%.
  assert.deepEqual([run.from.t, run.to.t, run.from.line, run.to.line, run.samples], [1, 4, 17, 23, 7])
  assert.equal(run.worst.diff, -732)
  assert.equal(run.worst.at.line, 22)
  assert.equal(sum(rec, 'Boost pressure actual').moves.at(-1)?.dir, 'drop')
  assert.deepEqual(
    sum(rec, 'Boost pressure actual').moves.map((m) => [m.dir, m.from.v, m.to.v]),
    [
      ['rise', 1012, 1431],
      ['drop', 1431, 1080],
    ],
  )
})

// -------------------------------------------------------- synthetic files

test('normal recording: boost follows the request, nothing is flagged', () => {
  const rec = only(csv(read(LIVE, 'live-normal-boost.csv')))
  const a = analyse(rec)
  assert.equal(ch(rec, 'Boost pressure actual').pressure?.ref, 'absolute')
  assert.equal(a.comparisons.length, 1)
  assert.equal(a.comparisons[0].runs.length, 0)
  assert.equal(a.comparisons[0].worstBelow?.diff, -4)
  assert.ok(a.channels.every((s) => s.spikes.length === 0), 'no spikes')
  assert.ok(a.channels.every((s) => s.missing === 0))
  assert.deepEqual(a.gaps, [])
  assert.ok(!a.suggestions.some((x) => /Barometric/.test(x)), 'both pressures say absolute')
})

test('abnormal recording: underboost, a spike, missing samples, a gap, a gauge reading', () => {
  const r = csv(read(LIVE, 'live-abnormal-underboost.csv'))
  const rec = only(r)
  const a = analyse(rec)

  const [boost] = a.comparisons
  assert.equal(boost.runs.length, 1)
  const run = boost.runs[0]
  assert.deepEqual([run.dir, run.from.t, run.to.t, run.from.line, run.to.line, run.samples], ['below', 2, 5, 7, 13, 7])
  assert.deepEqual([run.worst.diff, run.worst.at.line], [-50, 10])

  const maf = sum(rec, 'Mass air flow')
  assert.equal(maf.spikes.length, 1)
  assert.deepEqual([maf.spikes[0].at.v, maf.spikes[0].at.line, maf.spikes[0].at.t], [60, 5, 1])
  assert.ok(Math.abs(maf.spikes[0].deviation - 47.8) < 1e-9)

  const coolant = sum(rec, 'Coolant temperature')
  assert.deepEqual([coolant.missing, coolant.missingLines], [2, [9, 10]])

  assert.equal(a.gaps.length, 1)
  assert.deepEqual([a.gaps[0].fromLine, a.gaps[0].toLine, a.gaps[0].dt], [14, 15, 2.5])

  const gauge = ch(rec, 'Boost Gauge')
  assert.equal(gauge.pressure?.ref, 'gauge')
  assert.equal(gauge.values[0], -0.01, 'negative gauge pressure kept as printed')

  // Absolute against gauge is refused, not subtracted.
  const mixed = compare(rec, ch(rec, 'Boost pressure actual'), gauge)
  assert.equal(mixed.comparable, false)
  assert.match(mixed.reason, /absolute and the other gauge/)

  const text = liveContext(r, (x) => x).join('\n')
  assert.match(text, /SUSTAINED DEVIATION: actual below requested from 2s \(row 7\) to 5s \(row 13\), 3s, 7 samples; worst -50 kPa/)
  assert.match(text, /SPIKE 60 g\/s at 1s \(row 5\)/)
  assert.match(text, /Coolant temperature .*2 MISSING \(rows 9, 10\)/)
  assert.match(text, /Timing gaps .*5\.5–8s \(rows 14–15, 2\.5s\)/)
  assert.match(text, /\n9,3,2900,210,162,28,,0\.61\n/, 'a missing cell stays empty, not filled in')
})

test('incomplete export: imports what is sound and says what it lost', async () => {
  const r = await importBytes('live-incomplete.csv', new Uint8Array(readFileSync(new URL('live-incomplete.csv', LIVE))))
  const rec = only(r)
  assert.equal(rec.time.unit, '', 'bare numbers: unit not assumed to be seconds')
  assert.deepEqual(rec.t, [0, 1, 2, 4, 5])
  assert.deepEqual(rec.lines, [3, 4, 5, 7, 8])
  assert.deepEqual(ch(rec, 'Engine speed').values, [780, 790, null, 1500, 2100])
  assert.equal(ch(rec, 'Engine speed').invalid, 1)
  assert.deepEqual(ch(rec, 'Intake manifold pressure').values, [35, 34, 35, 60, null])
  assert.deepEqual(ch(rec, 'Battery voltage').values, [14.1, 14.1, 14.0, 13.9, null])
  const issues = rec.issues.join('\n')
  assert.match(issues, /gives no unit, so times are kept as printed/)
  assert.match(issues, /1 row had no readable timestamp and was left out \(row 6\)/)
  assert.match(issues, /1 row has fewer cells than the headings \(row 8\).*cut short/)
  assert.match(issues, /Engine speed: 1 cell held text that is not a number/)
  assert.ok(r.warnings.some((w) => /^Live data \(rows 3–8\): 1 row had no readable timestamp/.test(w)), 'issues reach the extraction notes')
  assert.ok(analyse(rec).suggestions.some((x) => /time column in seconds/.test(x)))
  assert.match(liveContext(r, (x) => x).join('\n'), /no unit in the file; times are as printed/)
})

test('long-format export with clock times becomes channels', () => {
  const rec = only(csv(read(LIVE, 'live-long-clock.csv')))
  assert.equal(rec.time.format, 'clock')
  assert.equal(rec.time.first, '14:05:01.000')
  assert.deepEqual(rec.t, [0, 0.5, 1, 1.5])
  assert.deepEqual(rec.lines, [3, 5, 7, 8])
  assert.equal(ch(rec, 'Engine speed').unit, 'rpm')
  assert.deepEqual(ch(rec, 'Engine speed').values, [800, 1200, 1800, 2200])
  assert.deepEqual(ch(rec, 'Coolant temperature').values, [85, 85, null, 86], 'no reading at 14:05:02 is a missing sample')
  assert.match(rec.issues[0], /long-format table: 7 readings of 2 parameters at 4 timestamps/)
})

test('layouts: units on their own row, milliseconds, ISO times, midnight', () => {
  const units = only(csv('Time,Engine speed,Boost\ns,rpm,kPa abs\n0,800,100\n1,900,110\n'))
  assert.equal(units.time.unit, 's')
  assert.deepEqual(units.channels.map((c) => [c.name, c.unit, c.pressure?.ref]), [
    ['Engine speed', 'rpm', undefined],
    ['Boost', 'kPa', 'absolute'],
  ])
  assert.deepEqual(units.lines, [3, 4])

  assert.deepEqual(only(csv('Time_ms,Engine_RPM\n0,800\n250,820\n500,830\n')).t, [0, 0.25, 0.5])
  assert.deepEqual(only(csv('Timestamp,RPM\n2026-10-21T14:05:01.250Z,800\n2026-10-21T14:05:02.000Z,900\n')).t, [0, 0.75])
  const night = only(csv('Time,RPM\n23:59:59,800\n00:00:01,900\n'))
  assert.deepEqual(night.t, [0, 2])
  assert.match(night.issues.join(' '), /passes midnight at row 3/)
  assert.equal(night.channels[0].unit, 'rpm', 'a heading that is only a unit')
})

test('a recording too long to keep is cut and says so', () => {
  const chans = 49
  const rows = Math.ceil(MAX_CELLS / (chans + 1)) + 100
  const head = ['Time (s)', ...Array.from({ length: chans }, (_, k) => `Ch${k} (V)`)].join(',')
  const body = Array.from({ length: rows }, (_, i) => [i, ...Array.from({ length: chans }, () => 1)].join(',')).join('\n')
  const rec = only(csv(`${head}\n${body}\n`))
  assert.ok(rec.truncated && rec.truncated.total === rows && rec.truncated.kept < rows)
  assert.equal(rec.t.length, rec.truncated!.kept)
  assert.match(rec.issues.join(' '), new RegExp(`has ${rows} samples; only the first ${rec.truncated!.kept}`))
  // The text for Claude thins rows and says so, rather than sending all of them.
  const text = liveContext({ recordings: [rec] } as ScanReport, (x) => x).join('\n')
  const shown = text.split('\n').filter((l) => /^\d+,/.test(l)).length
  assert.ok(shown * (chans + 2) <= MAX_TABLE_CELLS + 10 * (chans + 2), `${shown} rows`)
  assert.match(text, /Samples — every \d+th of \d+ rows/)
})

// ------------------------------------------------- calculations on their own

const pts = (vs: (number | null)[], dt = 1): Point[] =>
  vs.flatMap((v, i) => (v == null ? [] : [{ i, t: i * dt, v, line: i + 2 }]))

test('calculations: spikes need both neighbours and must clear the threshold', () => {
  // Flat with one wild sample: caught.
  const flat = pts([10, 10.1, 9.9, 10, 40, 10, 10.1, 9.9])
  const s = spikesOf(flat, 1.4826 * 0.1, 30.1)
  assert.equal(s.length, 1)
  assert.equal(s[0].at.v, 40)
  // A step that stays is not a spike.
  assert.equal(spikesOf(pts([10, 10, 10, 40, 40, 40]), 0, 30).length, 0)
  // A sample next to a missing one has no pair of neighbours.
  assert.equal(spikesOf(pts([10, null, 40, 10, 10]), 0, 30).length, 0)
  // Ordinary noise is not a spike.
  assert.equal(spikesOf(pts([1.0, 1.01, 0.99, 1.0, 1.01, 0.99]), 1.4826 * 0.01, 0.02).length, 0)
})

test('calculations: rises and drops ignore small wobbles', () => {
  const m = movesOf(pts([0, 10, 9, 20, 30, 28, 10, 0, 1]), 30)
  assert.deepEqual(
    m.map((x) => [x.dir, x.from.v, x.to.v]),
    [
      ['rise', 0, 30],
      ['drop', 30, 0],
    ],
  )
})

test('calculations: trend, correlation and unit conversion', () => {
  assert.equal(trendOf(pts([0, 1, 2, 3, 4, 5])).kind, 'rising')
  assert.equal(trendOf(pts([5, 4, 3, 2, 1, 0])).kind, 'falling')
  assert.equal(trendOf(pts([0, 5, 10, 5, 0])).kind, 'none', 'a hump is not a trend')
  assert.equal(trendOf(pts([3, 3, 3])).kind, 'constant')

  const rec = only(csv('Time (s),Boost requested (kPa),Boost actual (hPa),RPM\n0,100,1000,800\n1,150,1400,1500\n2,200,1500,2500\n3,200,1600,2600\n4,100,1000,900\n'))
  const [p] = pairs(rec)
  const c = compare(rec, p.reference, p.measured, DEFAULT_SETTINGS)
  assert.equal(c.unit, 'kPa')
  assert.match(c.conversion, /hPa to kPa/)
  assert.equal(c.worstBelow?.diff, -50, '1500 hPa = 150 kPa against 200 requested')
  assert.equal(c.runs.length, 1)

  const r = correlation(rec.channels[2], rec.channels[0])!
  assert.ok(r.r > 0.9 && r.n === 5)
  const nope = compare(rec, rec.channels[2], rec.channels[0])
  assert.equal(nope.comparable, false, 'rpm against kPa does not convert')
})

test('calculations: a missing sample breaks a sustained run', () => {
  const rec = only(csv('Time (s),Boost requested (kPa),Boost actual (kPa)\n0,200,150\n1,200,150\n2,200,\n3,200,150\n4,200,150\n'))
  const [p] = pairs(rec)
  const c = compare(rec, p.reference, p.measured, { deviationPct: 10, minDuration: 1 })
  assert.deepEqual(c.runs.map((r) => [r.from.t, r.to.t]), [
    [0, 1],
    [3, 4],
  ])
})

// ---------------------------------------------------------------- cases

test('cases: a recording joins its vehicle’s case, and a different VIN is refused', () => {
  const base = createCase(csv('VIN,WBA0SAMPLE0000001\nCode,Description\nP0299,Underboost\n', 'scan.csv'), 'c')
  const same = csv('VIN,WBA0SAMPLE0000001\nCustomer,Jane Smith\n\nTime (s),Boost requested (kPa),Boost actual (kPa)\n0,100,100\n1,200,150\n', 'live.csv')
  const res = attachRecording(base, same)
  assert.equal(res.error, null)
  assert.equal(res.case.report.recordings?.length, 1)
  assert.equal(res.case.report.dtcs.length, 1, 'codes not duplicated')
  assert.ok(res.case.report.measurements.some((m) => m.source.file === 'live.csv' && m.samples))
  assert.ok(res.case.report.redact?.includes('Jane Smith'), 'the new file’s personal details are redacted too')
  assert.doesNotMatch(scanContext(res.case), /Jane Smith/)
  assert.match(scanContext(res.case), /\(live\.csv row \d+\)/, 'readings from the added file name it')

  assert.match(attachRecording(res.case, same).error ?? '', /already in this case/)
  const other = csv('VIN,WBA0SAMPLE0000009\nTime (s),RPM\n0,800\n1,900\n', 'other.csv')
  assert.match(attachRecording(base, other).error ?? '', /different vehicle/)
  assert.match(attachRecording(base, csv('Code,Description\nP0101,MAF\n', 'codes.csv')).error ?? '', /no live-data recording/)
})

test('cases: recordings survive saving and reloading, missing samples included', () => {
  const c = createCase(csv(read(LIVE, 'live-abnormal-underboost.csv')), 'c')
  const mem = new Map<string, string>()
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
  assert.equal(saveCases(store, [c]), null)
  assert.ok(mem.get(CASES_KEY))
  const back = loadCases(store).cases[0].report.recordings![0]
  assert.deepEqual(back, c.report.recordings![0])
  assert.equal(back.channels.find((x) => x.name === 'Coolant temperature')!.values[6], null)
})

test('cases: a case saved before recordings existed still loads and has none', () => {
  const r = csv(read(SAMPLES, 'xtool-ip919-sample-livedata.csv'))
  delete r.recordings
  const c = createCase(r, 'c')
  assert.doesNotThrow(() => scanContext(c))
  assert.doesNotMatch(scanContext(c), /LIVE DATA ANALYSIS/)
})

// ------------------------------------------- review findings (Codex), pinned

test('review: channel names from headings are scrubbed in comparisons too', () => {
  const r = csv('Customer,Jane Smith\nTime (s),Jane Smith requested (kPa),Jane Smith actual (kPa)\n0,100,80\n1,100,80\n')
  assert.doesNotMatch(scanContext(createCase(r, 'c')), /Jane Smith/)
})

test('review: a cell in a different unit from the heading is converted, never mixed in as printed', () => {
  const rec = only(csv('Time (s),Boost (kPa)\n0,100 kPa\n1,1000 mbar\n'))
  assert.deepEqual(rec.channels[0].values, [100, 100])
  assert.equal(rec.channels[0].unit, 'kPa')
  assert.deepEqual(rec.channels[0].original, { 1: '1000 mbar' })
  assert.match(rec.issues.join(' '), /Boost: 1 reading printed in mbar was converted to kPa \(1 mbar = 0\.1 kPa\)/)
})

// ------------------------------------------------- units within a channel

const long = (rows: string[]) => only(csv(`Time (s),Parameter,Value,Unit\n${rows.join('\n')}\n`))
const near = (a: (number | null)[], b: (number | null)[]) =>
  assert.deepEqual(a.map((v) => (v == null ? v : Number(v.toFixed(6)))), b)

test('units: a long-format reading in another unit is converted, not shown as a false drop', () => {
  const r = csv('Time (s),Parameter,Value,Unit\n0,Boost,100,kPa\n1,Boost,1,bar\n2,Boost,1.5,bar\n2,RPM,800,rpm\n')
  const rec = only(r)
  const boost = ch(rec, 'Boost')
  assert.equal(boost.unit, 'kPa', 'the first unit the readings give')
  near(boost.values, [100, 100, 150])
  assert.deepEqual(boost.original, { 1: '1 bar', 2: '1.5 bar' }, 'readings as printed are kept')
  assert.deepEqual(rec.t, [0, 1, 2], 'timestamps kept')
  assert.deepEqual(rec.lines, [2, 3, 4])
  assert.equal(ch(rec, 'RPM').original, undefined, 'a channel in one unit is untouched')
  assert.match(rec.issues.join(' '), /Boost: 2 readings printed in bar were converted to kPa \(1 bar = 100 kPa\); the readings as printed are kept/)
  const m = r.measurements.find((x) => x.name === 'Boost')!
  assert.equal(m.unit, 'kPa')
  assert.deepEqual(m.samples, { count: 3, min: 100, max: 150 }, 'the summary is in kPa too')
  assert.equal(m.value, '150')
  // The graph and analysis see one scale: no drop where the unit changed.
  assert.equal(analyse(rec).channels.find((x) => x.name === 'Boost')!.moves.length, 0)
})

test('units: wide cells, temperature, speed and a heading that gives no unit', () => {
  const rec = only(csv('Time (s),Coolant,Speed (km/h)\n0,86 °C,50\n1,190.4 °F,25 mph\n2,90 °C,80 km/h\n'))
  const cool = ch(rec, 'Coolant')
  assert.equal(cool.unit, '°C')
  near(cool.values, [86, 88, 90])
  assert.deepEqual(cool.original, { 1: '190.4 °F' })
  near(ch(rec, 'Speed').values, [50, 40.2336, 80])
  assert.match(rec.issues.join(' '), /°C = \(°F − 32\) × 5\/9/)
})

test('units: absolute and gauge pressure are never put on one scale', () => {
  const rec = long(['0,MAP,180,kPa abs', '1,MAP,0.8,bar gauge', '2,MAP,1.9,bar abs', '3,MAP,12,psig'])
  const map = ch(rec, 'MAP')
  assert.equal(map.unit, 'kPa')
  assert.equal(map.pressure?.ref, 'absolute')
  near(map.values, [180, null, 190, null])
  assert.deepEqual(map.original, { 1: '0.8 bar gauge', 2: '1.9 bar abs', 3: '12 psig' })
  const issues = rec.issues.join(' ')
  assert.match(issues, /MAP: 1 reading printed in bar gauge was left off the graph and counted as missing — absolute and gauge pressure differ by the atmospheric pressure/)
  assert.match(issues, /MAP: 1 reading printed in psi gauge was left off/)
  assert.match(issues, /1 reading printed in bar abs was converted to kPa/)
})

test('units: a stated reference against none is not assumed to match', () => {
  const stated = long(['0,MAP,180,kPa abs', '1,MAP,1.1,bar'])
  near(ch(stated, 'MAP').values, [180, null])
  assert.match(stated.issues.join(' '), /states absolute pressure for the channel and no reference for these, so they may not be on the same scale/)
  // A wide heading's reference covers the cells under it.
  const headed = only(csv('Time (s),MAP (kPa abs)\n0,180\n1,1.1 bar\n2,17 psig\n'))
  near(headed.channels[0].values, [180, 110, null])
  assert.match(headed.issues.join(' '), /psi gauge was left off the graph and counted as missing — absolute and gauge/)
  // Neither states one: a plain change of unit, as comparisons already treat it.
  near(ch(long(['0,Boost,100,kPa', '1,Boost,1000,mbar']), 'Boost').values, [100, 100])
})

test('units: units that do not convert are left out with a warning, not graphed', () => {
  const rec = long(['0,Mixture,1.00,lambda', '1,Mixture,14.7,AFR', '0,Fuel,12,mg/stroke', '1,Fuel,3,g/s', '0,Valve,40,%', '1,Valve,12,steps'])
  near(ch(rec, 'Mixture').values, [1, null])
  near(ch(rec, 'Fuel').values, [12, null])
  near(ch(rec, 'Valve').values, [40, null])
  assert.deepEqual(ch(rec, 'Valve').original, { 1: '12 steps' })
  const issues = rec.issues.join(' ')
  assert.match(issues, /Mixture: 1 reading printed in AFR was left off the graph and counted as missing — AFR does not convert to lambda/)
  assert.match(issues, /Fuel: 1 reading printed in g\/s .*g\/s does not convert to mg\/stroke/)
  assert.match(issues, /Valve: .*"steps" is not a unit JARVIS recognises/)
})

test('units: readings with no unit beside readings with one', () => {
  // Only one unit given elsewhere: read as that, and said so.
  const one = long(['0,Boost,100,kPa', '1,Boost,110,', '2,Boost,120,kPa'])
  near(ch(one, 'Boost').values, [100, 110, 120])
  assert.equal(ch(one, 'Boost').unit, 'kPa')
  assert.match(one.issues.join(' '), /Boost: 1 reading gives no unit and is read as kPa, the unit the other readings give/)
  // Two units given elsewhere: which one a bare number is in is unknown.
  const two = long(['0,Boost,100,kPa', '1,Boost,1.1,', '2,Boost,1.2,bar'])
  near(ch(two, 'Boost').values, [100, null, 120])
  assert.deepEqual(ch(two, 'Boost').original, { 1: '1.1', 2: '1.2 bar' })
  assert.match(two.issues.join(' '), /Boost: 1 reading with no unit was left off the graph and counted as missing — the others give kPa and bar/)
  // No unit anywhere: kept as printed, as before.
  const none = long(['0,Count,1,', '1,Count,2,'])
  near(ch(none, 'Count').values, [1, 2])
  assert.equal(ch(none, 'Count').unit, '')
})

test('units: a reading with no unit is never read as one of several printed units', () => {
  // An unrecognised unit beside a known one: still two scales.
  const unknown = long(['0,Boost,100,kPa', '1,Boost,12,steps', '2,Boost,1,'])
  near(ch(unknown, 'Boost').values, [100, null, null])
  assert.match(unknown.issues.join(' '), /Boost: 1 reading with no unit was left off the graph and counted as missing — the others give kPa and "steps"/)
  // The same unit on two references: which reference is unknown.
  const refs = long(['0,MAP,100,kPa abs', '1,MAP,20,kPa gauge', '2,MAP,101,'])
  near(ch(refs, 'MAP').values, [100, null, null])
  assert.match(refs.issues.join(' '), /the others give kPa abs and kPa gauge/)
})

test('units: a parameter always in one unrecognised unit keeps its readings, on its one scale', () => {
  const rec = long(['0,Valve,10,steps', '1,Valve,12,steps'])
  const valve = rec.channels[0]
  near(valve.values, [10, 12])
  assert.equal(valve.name, 'Valve (steps)', 'the unit stays visible in the name, as with a wide heading')
  assert.equal(valve.unit, '')
  assert.equal(valve.original, undefined)
})

test('units: readings converted or left out past the cap are counted over the whole file', () => {
  const n = Math.floor(MAX_CELLS / 2) + 2
  const rows = Array.from({ length: n }, (_, i) => `${i},${i < n - 2 ? '100 kPa' : i === n - 2 ? '1.5 bar' : '20 psig'}`).join('\n')
  const r = csv(`Time (s),Boost\n${rows}\n`)
  const rec = only(r)
  assert.ok(rec.truncated && rec.t.length <= n - 2, 'both odd readings are past the cap')
  const issues = rec.issues.join(' ')
  assert.match(issues, /Boost: 1 reading \(0 of them within the samples kept for the graph\) printed in bar was converted to kPa/)
  assert.match(issues, /Boost: 1 reading \(0 of them within the samples kept for the graph\) printed in psi gauge was left off the graph/)
  const m = r.measurements.find((x) => x.name === 'Boost')!
  assert.deepEqual(m.samples, { count: n - 1, min: 100, max: 150 }, 'the summary is in kPa and leaves out only the psig reading')
})

test('units: malformed readings and units do not break the import', () => {
  const rec = long(['0,Boost,100,kPa', '1,Boost,abc,bar', '2,Boost,1.2.3,bar', '3,Boost,1.2,???', '4,Boost,,bar', '5,Boost,N/A,kPa', '6,Boost,1.3,bar'])
  const boost = ch(rec, 'Boost')
  near(boost.values, [100, null, null, null, null, null, 130])
  assert.equal(boost.invalid, 3, 'abc, 1.2.3 and N/A held text that is not a number')
  assert.deepEqual(rec.t, [0, 1, 2, 3, 4, 5, 6])
  assert.match(rec.issues.join(' '), /"\?\?\?" is not a unit JARVIS recognises/)
  // A wide cell with junk after the number is a missing sample, not a unit.
  const wide = only(csv('Time (s),Boost (kPa)\n0,100\n1,100 zz\n'))
  near(wide.channels[0].values, [100, null])
  assert.equal(wide.channels[0].invalid, 1)
})

test('units: normal imports are unchanged — no conversions, no original readings', async () => {
  for (const rec of [only(csv(read(SAMPLES, 'ford-focus-livedata-test.csv'))), only(csv(read(LIVE, 'live-long-clock.csv'))), only(csv(read(SAMPLES, 'xtool-ip919-sample-livedata.csv')))]) {
    assert.ok(rec.channels.every((c) => c.original === undefined), rec.file)
    assert.doesNotMatch(rec.issues.join(' '), /converted to|left off the graph/, rec.file)
  }
})

test('review: absolute against an unstated reference is not compared', () => {
  const rec = only(csv('Time (s),Boost requested (kPa abs),Boost actual (kPa)\n0,200,100\n1,200,100\n'))
  const [c] = analyse(rec).comparisons
  assert.equal(c.comparable, false)
  assert.equal(c.runs.length, 0)
  assert.match(c.reason, /does not say absolute or gauge/)
})

test('review: a long recording imports without overflowing the stack', () => {
  const rows = Array.from({ length: 124_999 }, (_, i) => `${i},800`).join('\n')
  const r = csv(`Time (s),RPM\n${rows}\n`)
  assert.equal(only(r).t.length, 124_999)
  assert.deepEqual(r.measurements[0].samples, { count: 124_999, min: 800, max: 800 })
})

test('review: past the cap, the summary still covers every sample in the file', () => {
  const n = Math.floor(MAX_CELLS / 3) + 1
  const rows = Array.from({ length: n }, (_, i) => `${i},800,${i === n - 1 ? 200 : 100}`).join('\n')
  const r = csv(`Time (s),RPM,Boost (kPa)\n${rows}\n`)
  const rec = only(r)
  assert.ok(rec.truncated)
  const boost = r.measurements.find((m) => m.name === 'Boost')!
  assert.deepEqual(boost.samples, { count: n, min: 100, max: 200 }, 'the last, uncapped sample is in the summary')
  assert.equal(boost.value, '200')
  assert.match(boost.source.raw, new RegExp(`${n} in the file`))
})

test('review: a repeated long-format reading never overwrites the first', () => {
  const rec = only(csv('Time (s),Parameter,Value,Unit\n0,RPM,800,rpm\n0,RPM,900,rpm\n1,RPM,1000,rpm\n'))
  assert.deepEqual(rec.channels[0].values, [800, 1000])
  assert.deepEqual(rec.lines, [2, 4])
  assert.match(rec.issues.join(' '), /left out, the first kept \(row 3\)/)
})

test('review: a damaged row of no-value marks is skipped and the recording goes on', () => {
  const rec = only(csv('Time (s),RPM,Boost (kPa)\n0,800,100\nbad,N/A,N/A\n1,900,110\n'))
  assert.deepEqual(rec.t, [0, 1])
  assert.match(rec.issues.join(' '), /no readable timestamp and was left out \(row 3\)/)
})

test('review: a deviation is not sustained across a timing gap', () => {
  const a = analyse(only(csv('Time (s),Boost requested (kPa),Boost actual (kPa)\n0,100,80\n0.1,100,80\n100,100,80\n100.1,100,80\n')))
  assert.equal(a.gaps.length, 1)
  assert.deepEqual(a.comparisons[0].runs, [], 'neither side of the gap lasts the 1 s minimum')
})

test('review: ISO timezone offsets are honoured', () => {
  assert.deepEqual(only(csv('Timestamp,RPM\n2026-10-25T01:59:59+01:00,800\n2026-10-25T01:00:00Z,900\n')).t, [0, 1])
})

test('review: a long-format reading with an unreadable time is reported, not read as a one-off value', () => {
  const r = csv('Time (s),Parameter,Value,Unit\n0,RPM,800,rpm\nbad,RPM,900,rpm\n1,RPM,1000,rpm\n')
  assert.deepEqual(only(r).channels[0].values, [800, 1000])
  assert.match(only(r).issues.join(' '), /1 reading had no readable timestamp and was left out \(row 3\)/)
  assert.equal(r.measurements.length, 1, 'only the channel summary')
})
