import type { Measurement, ScanReport } from './types'
import type { Snapshot } from '../diagnosticsValidate'

/**
 * Builds the small, allowlisted snapshot sent to the optional Python check.
 * Reads ONLY report.dtcs[].code and report.measurements (name, unit, numeric,
 * frame, samples). Never vehicle, customer, file names or raw source text.
 * Codes are not repaired: Python decides whether they are valid.
 */

const MAX_DTCS = 64
const FTB = /-[0-9A-Fa-f]{2}$/

type Spec = { key: 'battery_voltage' | 'coolant_c' | 'engine_rpm'; units: string[]; name: RegExp }
const SPECS: Spec[] = [
  { key: 'battery_voltage', units: ['V'], name: /battery|bat.*volt/i },
  { key: 'coolant_c', units: ['°C', 'C'], name: /coolant|\bect\b/i },
  { key: 'engine_rpm', units: ['rpm'], name: /engine.*(speed|rpm)|^rpm$/i },
]

function dtcs(report: ScanReport): string[] {
  const seen = new Set<string>()
  for (const d of report.dtcs) {
    if (typeof d.code !== 'string') continue
    const code = d.code.replace(FTB, '')
    if (code) seen.add(code)
    if (seen.size >= MAX_DTCS) break
  }
  return [...seen]
}

function eligible(m: Measurement, spec: Spec): m is Measurement & { numeric: number } {
  return m.numeric !== null && Number.isFinite(m.numeric) && !m.frame && !m.samples && spec.units.includes(m.unit) && spec.name.test(m.name)
}

function reading(report: ScanReport, spec: Spec): number | null {
  const values = new Set(report.measurements.filter((m) => eligible(m, spec)).map((m) => m.numeric as number))
  return values.size === 1 ? [...values][0] : null
}

export function buildSnapshot(report: ScanReport): Snapshot {
  const snap: Snapshot = {}
  const codes = dtcs(report)
  if (codes.length) snap.dtcs = codes
  for (const spec of SPECS) {
    const v = reading(report, spec)
    if (v !== null) snap[spec.key] = v
  }
  return snap
}
