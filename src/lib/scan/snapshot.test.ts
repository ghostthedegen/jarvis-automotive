import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSnapshot } from './snapshot'
import type { Measurement, ScanReport } from './types'

const CANARY = 'CANARY-VIN-WVWZZZ1JZ3W386752'
const src = { file: `${CANARY}.pdf`, line: 1, raw: CANARY }
const m = (name: string, unit: string, numeric: number | null, extra: Partial<Measurement> = {}): Measurement => ({
  name, value: String(numeric), numeric, unit, range: null, outOfRange: null, module: '', source: src, ...extra,
})
const dtc = (code: string) => ({ code, description: CANARY, status: 'stored' as const, statusText: '', module: CANARY, source: src })
const report = (dtcs: string[], measurements: Measurement[]) =>
  ({ dtcs: dtcs.map(dtc), measurements, vehicle: { vin: CANARY, registration: CANARY, customer: CANARY }, fileName: CANARY, warnings: [CANARY] }) as unknown as ScanReport

test('only allowlisted keys and no identifying data', () => {
  const s = buildSnapshot(report(['P0299'], [m('Battery voltage', 'V', 12.6), m('Coolant temp', '°C', 90), m('Engine speed', 'rpm', 800)]))
  assert.deepEqual(Object.keys(s).sort(), ['battery_voltage', 'coolant_c', 'dtcs', 'engine_rpm'])
  assert.ok(!JSON.stringify(s).includes('CANARY'))
})

test('dedupes, caps at 64 and strips only the FTB suffix', () => {
  const codes = ['P0299-00', 'P0299', 'u0100', ...Array.from({ length: 80 }, (_, i) => `P${String(1000 + i)}`)]
  const s = buildSnapshot(report(codes, []))
  assert.equal(s.dtcs!.length, 64)
  assert.equal(s.dtcs!.filter((c) => c === 'P0299').length, 1)
  assert.ok(s.dtcs!.includes('u0100'))
})

test('freeze-frame, sample series, wrong unit and null values are skipped', () => {
  const s = buildSnapshot(report([], [
    m('Battery voltage', 'V', 12, { frame: 'freeze' }),
    m('Coolant temp', 'C', 90, { samples: { count: 3, min: 1, max: 2 } }),
    m('Engine speed', 'mph', 800),
    m('Engine speed', 'rpm', null),
  ]))
  assert.deepEqual(s, {})
})

test('ambiguous readings are omitted, identical repeats are kept', () => {
  const s = buildSnapshot(report([], [m('Battery voltage', 'V', 12), m('Battery voltage', 'V', 13), m('ECT', 'C', 80), m('Coolant temperature', 'C', 80)]))
  assert.deepEqual(s, { coolant_c: 80 })
})
