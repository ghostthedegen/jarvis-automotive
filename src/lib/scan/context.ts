import { scrub, shareableVehicle } from './privacy'
import { liveContext, type LiveView } from './liveContext'
import type { Settings } from './analysis'
import type { Dtc, Measurement, ScanCase, SourceRef } from './types'

/**
 * The scan, written out for Claude.
 *
 * Sent ahead of a question when a case is open, the way the app already tells
 * the bridge about things the interface did on its own. It carries its own
 * rules, because the general prompt is about speaking and these are about
 * evidence: a stored code is a lead, not a verdict, and the only thing that
 * turns a lead into a confirmed fault is a test the technician recorded.
 *
 * Built only from extracted values and the technician's own entries, passed
 * through privacy.ts on the way. The customer block never appears in it.
 */

/** "p2 L14" for a PDF, "row 7" for a CSV — short enough to tag on a blade. */
export function where(s: SourceRef): string {
  return s.page !== undefined ? `p${s.page} L${s.line}` : `row ${s.line}`
}

const STATUS: Record<Dtc['status'], string> = {
  current: 'current',
  pending: 'pending',
  stored: 'stored',
  history: 'history',
  permanent: 'permanent',
  intermittent: 'intermittent',
  unknown: 'status not stated',
}

function reading(m: Measurement, s: (x: string) => string, file: string): string {
  const value = `${s(m.value)}${m.unit ? ` ${s(m.unit)}` : ' (no unit in file)'}`
  const range = m.range ? `, report range ${s(m.range.raw)}` : ''
  const flag = m.outOfRange ? ' — OUTSIDE the report’s stated range' : ''
  const spread = m.samples ? `, ${m.samples.count} samples from ${m.samples.min} to ${m.samples.max}` : ''
  const mod = m.module ? ` [${s(m.module)}]` : ''
  const frame = m.frame === 'freeze' ? ' [freeze frame — when the code set]' : ''
  // Readings from a file added to the case later name it: "row 7" alone would be ambiguous.
  const other = m.source.file !== file ? `${s(m.source.file)} ` : ''
  return `- ${s(m.name)}${mod}${frame}: ${value}${range}${spread}${flag} (${other}${where(m.source)})`
}

export type Evidence = {
  /** What the imported file actually contained. */
  scanner: string[]
  /** What the technician has added to the case. */
  mechanic: string[]
  /** What a diagnosis would want and this case does not hold. */
  missing: string[]
}

/**
 * What this case actually holds, and what it does not.
 *
 * Counted from the extracted values, never assumed: a PDF that printed codes
 * and no live data has no live data here, whatever the scan tool itself may
 * have recorded. The missing list is what the mechanic should be asked for —
 * generic kinds of evidence, never a vehicle-specific value or procedure.
 */
export function evidence(c: ScanCase): Evidence {
  const r = c.report
  const scanner: string[] = []
  const mechanic: string[] = []
  const missing: string[] = []
  const freeze = r.measurements.filter((m) => m.frame === 'freeze')
  const live = r.measurements.filter((m) => m.frame !== 'freeze')
  const series = live.filter((m) => m.samples)
  const ranged = r.measurements.filter((m) => m.range)
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

  if (r.dtcs.length) {
    const unstated = r.dtcs.filter((d) => d.status === 'unknown').length
    const bare = r.dtcs.filter((d) => !d.description).length
    scanner.push(
      `${plural(r.dtcs.length, 'fault code')}${unstated ? ` (${unstated} with no status stated)` : ''}${bare ? ` (${bare} with no description)` : ''}`,
    )
  }
  if (r.clearSystems.length) scanner.push(`${plural(r.clearSystems.length, 'system')} reported fault-free`)
  if (live.length) {
    scanner.push(
      series.length
        ? `${plural(live.length, 'live reading')}, ${series.length} recorded over time`
        : `${plural(live.length, 'live reading')}, each a single value`,
    )
  }
  if (freeze.length) scanner.push(`${plural(freeze.length, 'freeze-frame value')}`)
  if (r.measurements.length) scanner.push(`${ranged.length} of ${r.measurements.length} readings have a range stated in the file`)

  if (c.tests.length) mechanic.push(plural(c.tests.length, 'test result'))
  const confirmed = c.findings.filter((f) => f.status === 'confirmed').length
  if (c.findings.length) mechanic.push(`${plural(c.findings.length, 'reviewed finding')} (${confirmed} confirmed)`)
  if (c.notes.trim()) mechanic.push('notes')
  if (r.manual.length) mechanic.push(`vehicle details entered by hand: ${r.manual.join(', ')}`)

  if (!r.dtcs.length) missing.push('fault codes — none were extracted from the file')
  if (!r.vehicle.make && !r.vehicle.model) missing.push('the make and model')
  if (!r.vehicle.engine) missing.push('the engine code or variant')
  if (!r.vehicle.mileage) missing.push('the mileage')
  if (!r.vehicle.year) missing.push('the model year')
  if (r.dtcs.length && !freeze.length) missing.push('freeze-frame data for the codes (conditions when each code set)')
  if (!live.length) {
    missing.push('live data — a live-data recording (CSV) taken under the conditions where the fault shows')
  } else if (!series.length) {
    missing.push('a live-data recording over time (CSV); the file has single values only')
  }
  if (!c.tests.length) missing.push('technician test results — nothing has been tested yet')
  missing.push('the symptoms as the driver and the technician describe them, unless given in the conversation')
  return { scanner, mechanic, missing }
}

/** Readings past this many are summarised by count; a full live-data dump is mostly noise. */
const MAX_READINGS = 60

/** What the Live Data tab adds: its analysis settings, and what is on screen. */
export type LiveOptions = { settings?: Settings; view?: LiveView | null }

export function scanContext(c: ScanCase, live: LiveOptions = {}): string {
  const r = c.report
  const cust = r.customer
  // Everything that came out of the file passes through here too, not just
  // what the technician typed: a file can put personal details anywhere.
  const personal = [...Object.values(cust).filter((v): v is string => !!v), ...(r.redact ?? [])]
  const s = (x: string) => scrub(x, personal)
  const lines: string[] = []
  lines.push(
    `[SCAN CONTEXT — values extracted from an imported ${r.kind.toUpperCase()} diagnostic file${r.sample ? '. SAMPLE DATA: this is not a real vehicle' : ''}.]`,
    'Rules for this scan: use only the values below; they are exactly as the scan tool reported them, in its own units. ' +
      'A fault code is a reported code, not a confirmed fault — never say a component is faulty, failed or confirmed ' +
      'unless a technician test result or confirmed finding below establishes it; say what to test instead. ' +
      'If something you need is not in the scan, say it is not there rather than assuming it. ' +
      'Refer to codes and readings by name, and tag each one in the written answer with its report location (like p2 L14).',
  )
  const manual = r.manual.length ? ` (technician entered: ${r.manual.join(', ')})` : ''
  lines.push(`Vehicle: ${s(shareableVehicle(r))}${manual}.`)
  const meta = [r.vehicle.testDate && `scanned ${s(r.vehicle.testDate)}`, r.vehicle.software && `scan software ${s(r.vehicle.software)}`]
  if (meta.some(Boolean)) lines.push(`Scan: ${meta.filter(Boolean).join(', ')}.`)

  if (r.dtcs.length) {
    lines.push(`Fault codes (${r.dtcs.length}):`)
    for (const d of r.dtcs) {
      const mod = d.module ? ` ${s(d.module)}:` : ''
      lines.push(`- ${d.code} [${STATUS[d.status]}]${mod} ${d.description ? s(d.description) : '(no description in file)'} (${where(d.source)})`)
    }
  } else {
    lines.push('Fault codes: none were extracted from the file.')
  }
  if (r.clearSystems.length) {
    lines.push(`Systems the report lists as fault-free: ${r.clearSystems.map((x) => s(x.module)).join(', ')}.`)
  }

  if (r.measurements.length) {
    lines.push(`Readings (${r.measurements.length}):`)
    for (const m of r.measurements.slice(0, MAX_READINGS)) lines.push(reading(m, s, r.fileName))
    if (r.measurements.length > MAX_READINGS) {
      lines.push(`- …and ${r.measurements.length - MAX_READINGS} more readings not listed here.`)
    }
  } else {
    lines.push('Readings: none were extracted from the file.')
  }

  if (r.warnings.length) lines.push(`Extraction notes: ${s(r.warnings.join(' '))}`)
  // Recordings: the analysis of every sample, and the samples themselves.
  lines.push(...liveContext(r, s, live.settings, live.view))

  // What the answer may and may not lean on, stated rather than left for the
  // model to infer from which sections happen to be empty.
  const ev = evidence(c)
  lines.push(
    'Evidence inventory — what this case holds:',
    `- From the scan file: ${ev.scanner.length ? s(ev.scanner.join('; ')) : 'nothing usable'}.`,
    `- From the mechanic: ${ev.mechanic.length ? s(ev.mechanic.join('; ')) : 'nothing yet'}.`,
    `- Not in this case: ${s(ev.missing.join('; '))}. Ask for what the diagnosis needs instead of assuming it.`,
    `- This is what was extracted from one ${r.kind.toUpperCase()} export. Never claim it is everything the scan tool recorded.`,
  )

  if (c.tests.length) {
    lines.push('Technician test results:')
    for (const t of c.tests) lines.push(`- ${s(t.test)}: ${s(t.result)}`)
  } else {
    lines.push('Technician test results: none recorded yet.')
  }
  if (c.findings.length) {
    lines.push('Technician-reviewed findings:')
    for (const f of c.findings) {
      const ev = f.evidence ? ` — evidence: ${s(f.evidence)}` : ''
      lines.push(`- ${f.status.toUpperCase()}: ${s(f.title)}${ev}`)
    }
  }
  if (c.notes.trim()) lines.push(`Technician notes: ${s(c.notes.trim())}`)
  lines.push('[END SCAN CONTEXT]')
  return lines.join('\n')
}

/** A short fingerprint, so the context is re-sent only when it has changed. */
export function contextKey(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/** The question the Analyse button asks. */
export const ANALYSE_PROMPT =
  'Analyse the loaded scan: the written diagnostic answer — likely causes ranked by the evidence in the scan, ' +
  'the tests that would confirm or rule out each in a sensible order, and what the scan does not show — and tell me the headline.'
