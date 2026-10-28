/**
 * Converting a reading from one unit to another of the same quantity.
 *
 * Only exact, fixed conversions: pressure, temperature, speed, voltage,
 * current, mass flow and time. Anything that would need more than the two
 * units — AFR and lambda (depends on the fuel), mg/stroke and g/s (depends on
 * engine speed and cylinders), absolute and gauge pressure (depends on the
 * atmospheric pressure at the time) — has no converter, on purpose.
 *
 * Units are in the one spelling series.ts gives them ("kPa", "°C", "km/h").
 */

/** kPa per unit. */
export const TO_KPA: Record<string, number> = { kPa: 1, hPa: 0.1, mbar: 0.1, Pa: 0.001, bar: 100, psi: 6.894757, inHg: 3.386389, mmHg: 0.1333224 }

/** Linear scales: base units per unit, one table per quantity. */
const SCALES: Record<string, number>[] = [
  TO_KPA,
  { 'km/h': 1, mph: 1.609344 },
  { V: 1, mV: 0.001 },
  { A: 1, mA: 0.001 },
  { 'g/s': 1, 'kg/h': 1 / 3.6 },
  { s: 1, ms: 0.001, min: 60 },
]

export type Conversion = {
  /** Increasing in v for every unit pair here, so a min or max converts to a min or max. */
  apply: (v: number) => number
  /** "1 bar = 100 kPa" */
  rule: string
}

const num = (v: number) => String(Number(v.toPrecision(6)))

/** How to turn a reading in `from` into `to`, or null when they do not convert. */
export function conversion(from: string, to: string): Conversion | null {
  if (!from || !to) return null
  if (from === to) return { apply: (v) => v, rule: `${from} = ${to}` }
  if (from === '°F' && to === '°C') return { apply: (v) => ((v - 32) * 5) / 9, rule: '°C = (°F − 32) × 5/9' }
  if (from === '°C' && to === '°F') return { apply: (v) => (v * 9) / 5 + 32, rule: '°F = °C × 9/5 + 32' }
  for (const t of SCALES) {
    const a = t[from]
    const b = t[to]
    if (a && b) {
      const f = a / b
      return { apply: (v) => v * f, rule: `1 ${from} = ${num(f)} ${to}` }
    }
  }
  return null
}
