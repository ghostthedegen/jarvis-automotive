import type { Analysis } from './analysis'
import type { Quantity } from './types'
import { fmt } from './numbers'

/**
 * The few readings worth seeing first in a live-data recording, each with its
 * latest value, the range it moved through, and any warning the recording
 * itself supports: a sustained gap between requested and actual, spikes, or
 * missing samples. Nothing here is a manufacturer specification — the file
 * carries none — so a warning is always a measured fact about this recording.
 */
export type KeyReading = {
  id: string
  name: string
  unit: string
  last: string
  range: string
  state: 'ok' | 'warn' | 'none'
  notes: string[]
}

/** Which kinds of reading come first, after engine speed and requested/actual pairs. */
const ORDER: Quantity[] = ['pressure', 'temperature', 'lambda', 'voltage', 'flow', 'speed', 'percent', 'current', 'angle', 'rotation', 'count', 'other', 'time']

export function keyReadings(a: Analysis, max = 6): KeyReading[] {
  const rec = a.recording
  const chans = rec.channels
  const picked: string[] = []
  const add = (id: string | undefined) => {
    if (id && !picked.includes(id) && chans.some((c) => c.id === id)) picked.push(id)
  }
  add(a.rpm?.id)
  for (const c of a.comparisons) add(c.measured.id)
  const rest = chans
    .filter((c) => !picked.includes(c.id) && c.quantity !== 'time')
    .sort((x, y) => ORDER.indexOf(x.quantity) - ORDER.indexOf(y.quantity))
  for (const c of rest) add(c.id)

  return picked.slice(0, max).map((id) => {
    const ch = chans.find((c) => c.id === id)!
    const s = a.channels.find((x) => x.id === id)
    const unit = ch.unit ?? ''
    const u = unit ? ` ${unit}` : ''
    if (!s || !s.n) return { id, name: ch.name, unit, last: '—', range: 'No numeric samples', state: 'none', notes: [] }
    const notes: string[] = []
    const comp = a.comparisons.find((c) => c.measured.id === id && c.comparable)
    if (comp && comp.runs.length) {
      const worst = [comp.worstBelow, comp.worstAbove].filter((w): w is NonNullable<typeof w> => !!w).sort((p, q) => Math.abs(q.diff) - Math.abs(p.diff))[0]
      notes.push(
        worst
          ? `${worst.diff < 0 ? 'Below' : 'Above'} ${comp.reference.name} by up to ${fmt(Math.abs(worst.diff))}${comp.unit ? ` ${comp.unit}` : ''}`
          : `Away from ${comp.reference.name}`,
      )
    }
    if (s.spikes.length) notes.push(`${s.spikes.length} spike${s.spikes.length === 1 ? '' : 's'}`)
    if (s.missing) notes.push(`${s.missing} missing sample${s.missing === 1 ? '' : 's'}`)
    return {
      id,
      name: ch.name,
      unit,
      last: s.last ? `${fmt(s.last.v)}${u}` : '—',
      range: s.min && s.max ? `${fmt(s.min.v)}–${fmt(s.max.v)}${u}` : '—',
      state: notes.length ? 'warn' : 'ok',
      notes,
    }
  })
}
