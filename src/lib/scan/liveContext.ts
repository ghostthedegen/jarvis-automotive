import { analyse, DEFAULT_SETTINGS, type Analysis, type Comparison, type Point, type Settings } from './analysis'
import { fmt } from './numbers'
import type { Channel, Recording, ScanReport } from './types'

/**
 * Live-data recordings, written out for Claude.
 *
 * The calculations are done here, not by the model: every figure in this
 * block — a minimum, the worst shortfall of actual against requested, the
 * times a value dropped — was computed from the recorded samples by
 * analysis.ts, and each carries its CSV row so the answer can cite it. The
 * samples themselves follow, so a question the summary does not cover can
 * still be answered from the readings rather than from memory.
 */

/** What the technician has on screen in the Live Data tab. */
export type LiveView = {
  recordingId: string
  channels: string[]
  /** The zoomed time window, or null for the whole recording. */
  window: [number, number] | null
}

/** Cells of raw samples sent per recording, past which rows are thinned and say so. */
export const MAX_TABLE_CELLS = 2400

const unitOf = (c: Channel) => (c.unit ? ` ${c.unit}` : '')
const tu = (r: Recording) => (r.time.unit === 's' ? 's' : ' (time units)')
const at = (r: Recording, p: Point) => `${fmt(p.t)}${tu(r)} (row ${p.line})`

export function pressureNote(c: Channel): string {
  if (!c.pressure) return ''
  if (c.pressure.ref === 'unstated') return ', absolute or gauge NOT stated in the file'
  return `, ${c.pressure.ref} (heading says "${c.pressure.said || c.header}")`
}

function comparisonLines(r: Recording, c: Comparison, s: (x: string) => string): string[] {
  // Channel names come from the file's headings, so they pass the scrubber like everything else.
  const head = `- ${s(c.measured.name)} against ${s(c.reference.name)}`
  if (!c.comparable) return [`${head}: not compared — ${s(c.reason)}.`]
  const u = c.unit ? ` ${c.unit}` : ''
  const parts: string[] = [`${head} (${c.n} samples with both${c.conversion ? `; ${s(c.conversion)}` : ''}${c.reason ? `; ${s(c.reason)}` : ''}):`]
  const w = (x: NonNullable<Comparison['worstBelow']>, word: string) =>
    `  actual ${word} requested by up to ${fmt(Math.abs(x.diff))}${u}${x.pct != null ? ` (${fmt(Math.abs(x.pct), 3)}% of requested)` : ''} at ${at(r, x.at)} — actual ${fmt(x.at.v)}, requested ${fmt(x.requested)}`
  if (c.worstBelow) parts.push(w(c.worstBelow, 'below'))
  if (c.worstAbove) parts.push(w(c.worstAbove, 'above'))
  if (c.meanDiff != null) parts.push(`  mean difference (actual − requested) ${fmt(c.meanDiff, 4)}${u}`)
  if (c.runs.length) {
    for (const run of c.runs) {
      parts.push(
        `  SUSTAINED DEVIATION: actual ${run.dir} requested from ${at(r, run.from)} to ${at(r, run.to)}, ${fmt(run.duration)}${tu(r)}, ${run.samples} samples; worst ${fmt(run.worst.diff)}${u}${run.worst.pct != null ? ` (${fmt(run.worst.pct, 3)}%)` : ''} at ${at(r, run.worst.at)}`,
      )
    }
  } else {
    parts.push('  no sustained deviation by the rule below')
  }
  parts.push(`  rule: ${c.rule}`)
  return parts
}

/** The samples, every row when they fit, otherwise every k-th row plus the rows events point at. */
function table(a: Analysis, ids: Set<number>, s: (x: string) => string): string[] {
  const r = a.recording
  const cols = r.channels.length + 2
  const rows = r.t.length
  const step = Math.max(1, Math.ceil((rows * cols) / MAX_TABLE_CELLS))
  const keep = new Set<number>()
  for (let i = 0; i < rows; i += step) keep.add(i)
  keep.add(rows - 1)
  if (step > 1) for (const i of ids) keep.add(i)
  const head = ['row', `time${r.time.unit === 's' ? ' (s)' : ''}`, ...r.channels.map((c) => `${s(c.name)}${c.unit ? ` (${c.unit})` : ''}`)]
  const out = [
    step === 1
      ? `Samples — all ${rows} rows (empty cell = missing in the file):`
      : `Samples — every ${step}th of ${rows} rows, plus rows named above (${keep.size} shown; empty cell = missing in the file). Rows not shown were recorded but are not listed here:`,
    head.join(','),
  ]
  for (const i of [...keep].sort((x, y) => x - y)) {
    out.push([r.lines[i], fmt(r.t[i]), ...r.channels.map((c) => (c.values[i] == null ? '' : fmt(c.values[i]!)))].join(','))
  }
  return out
}

export function recordingLines(rec: Recording, s: (x: string) => string, settings: Settings = DEFAULT_SETTINGS, view?: LiveView | null): string[] {
  const a = analyse(rec, settings)
  const lines: string[] = []
  const events = new Set<number>()
  const last = rec.t[rec.t.length - 1] ?? 0
  lines.push(
    `[LIVE DATA ANALYSIS — recording in "${s(rec.file)}", headings on row ${rec.headerLine}: ${rec.t.length} samples over ${fmt(last)}${tu(rec)}` +
      `${a.interval ? `, typically every ${fmt(a.interval)}${tu(rec)}` : ''}${rec.truncated ? `, cut to the first ${rec.truncated.kept} of ${rec.truncated.total} samples` : ''}.]`,
    'Rules for live data: the figures below were calculated by JARVIS from the recorded samples — quote them rather than estimating from memory, and cite times and rows. ' +
      'Each pattern (a drop, a spike, a deviation from requested, a trend) is a MEASURED ABNORMALITY at most, never a confirmed mechanical fault: ' +
      'say what it could indicate and the test that would confirm it. The thresholds are analysis settings, not manufacturer specifications; ' +
      'do not state a specification for this vehicle unless the mechanic or a verified reference gave it. ' +
      'Call a pressure absolute or gauge only where the file states it below. A channel not listed here was not recorded — never describe its values.',
  )
  lines.push(
    `Time: column "${s(rec.time.header)}", ${rec.time.format === 'clock' ? `clock times from ${s(rec.time.first)}, shown as seconds from the first sample` : rec.time.unit === 's' ? 'seconds from the first sample' : 'no unit in the file; times are as printed'}.`,
  )

  lines.push('Channels (min / max / mean, first → last, then what was detected):')
  for (const c of a.channels) {
    const ch = rec.channels.find((x) => x.id === c.id)!
    const u = unitOf(ch)
    if (!c.n) {
      lines.push(`- ${s(c.name)}: no numeric samples (${c.missing} missing).`)
      continue
    }
    const bits = [
      `- ${s(c.name)} [${ch.unit || 'no unit in file'}${s(pressureNote(ch))}]: ${c.n} samples${c.missing ? `, ${c.missing} MISSING (rows ${c.missingLines.slice(0, 8).join(', ')}${c.missingLines.length > 8 ? ', …' : ''})` : ''}`,
      `min ${fmt(c.min!.v)}${u} at ${at(rec, c.min!)}, max ${fmt(c.max!.v)}${u} at ${at(rec, c.max!)}, mean ${fmt(c.mean!, 4)}${u}`,
      `${fmt(c.first!.v)} → ${fmt(c.last!.v)}${u}`,
    ]
    if (c.trend.kind === 'constant') bits.push('constant')
    else if (c.trend.kind !== 'none') bits.push(`trend ${c.trend.kind} (line fit ${c.trend.change >= 0 ? '+' : ''}${fmt(c.trend.change, 3)}${u} over the recording, R² ${c.trend.r2.toFixed(2)})`)
    for (const m of c.moves) {
      bits.push(`${m.dir} ${fmt(m.from.v)} → ${fmt(m.to.v)}${u} from ${at(rec, m.from)} to ${at(rec, m.to)}`)
      events.add(m.from.i).add(m.to.i)
    }
    for (const sp of c.spikes) {
      bits.push(`SPIKE ${fmt(sp.at.v)}${u} at ${at(rec, sp.at)}, ${fmt(sp.deviation, 4)} off the mean of its neighbours (threshold ${fmt(sp.threshold, 3)})`)
      events.add(sp.at.i)
    }
    if (c.increments?.length) bits.push(`count went up at ${c.increments.slice(0, 10).map((p) => `${fmt(p.t)}${tu(rec)} (row ${p.line})`).join(', ')}${c.increments.length > 10 ? ', …' : ''}`)
    lines.push(bits.join('; '))
  }

  if (a.gaps.length) {
    lines.push(
      `Timing gaps (no samples for more than 3× the usual ${fmt(a.interval)}${tu(rec)}): ` +
        a.gaps.map((g) => `${fmt(g.from)}–${fmt(g.to)}${tu(rec)} (rows ${g.fromLine}–${g.toLine}, ${fmt(g.dt)}${tu(rec)})`).join('; ') +
        '.',
    )
  }
  if (rec.issues.length) lines.push(`Problems reading this recording: ${s(rec.issues.join(' '))}`)

  if (a.comparisons.length) {
    lines.push('Requested against actual (paired by name):')
    for (const c of a.comparisons) {
      lines.push(...comparisonLines(rec, c, s))
      for (const run of c.runs) events.add(run.from.i).add(run.to.i).add(run.worst.at.i)
    }
  } else {
    lines.push('Requested against actual: no requested/actual pair of channels was found by name.')
  }

  if (a.rpm) {
    if (a.duringRpmRise.length) {
      lines.push(`When ${s(a.rpm.name)} rose:`)
      for (const w of a.duringRpmRise) {
        const ch = w.changes
          .map((x) => `${s(x.channel.name)} ${fmt(x.from.v)} → ${fmt(x.to.v)}${unitOf(x.channel)} (${x.change >= 0 ? '+' : ''}${fmt(x.change)})`)
          .join('; ')
        lines.push(`- ${fmt(w.move.from.v)} → ${fmt(w.move.to.v)}${unitOf(a.rpm)} from ${at(rec, w.move.from)} to ${at(rec, w.move.to)}: ${ch || 'no other channel had samples at both ends'}`)
      }
    } else {
      lines.push(`${s(a.rpm.name)} has no rise large enough to count (15% of its range).`)
    }
    if (a.correlations.length) {
      lines.push(
        `Correlation with ${s(a.rpm.name)} over all samples (Pearson r; near ±1 moves with it, near 0 does not; correlation is not cause): ` +
          a.correlations.map((c) => `${s(c.channel.name)} ${c.r.toFixed(2)}`).join(', ') +
          '.',
      )
    }
  } else {
    lines.push('No engine-speed channel was recorded.')
  }

  if (view && view.recordingId === rec.id) {
    const names = view.channels.map((id) => rec.channels.find((c) => c.id === id)?.name).filter(Boolean) as string[]
    lines.push(
      `On the mechanic's screen now: a graph of ${names.length ? names.map(s).join(', ') : 'no channels'}` +
        `${view.window ? `, zoomed to ${fmt(view.window[0])}–${fmt(view.window[1])}${tu(rec)}` : ', whole recording'}. "This graph" means these.`,
    )
  }
  if (a.suggestions.length) {
    lines.push('Worth recording next — from what this recording lacks, not from vehicle data:')
    for (const x of a.suggestions) lines.push(`- ${s(x)}`)
  }
  lines.push(...table(a, events, s))
  lines.push('[END LIVE DATA ANALYSIS]')
  return lines
}

export function liveContext(r: ScanReport, s: (x: string) => string, settings?: Settings, view?: LiveView | null): string[] {
  return (r.recordings ?? []).flatMap((rec) => recordingLines(rec, s, settings, view))
}
