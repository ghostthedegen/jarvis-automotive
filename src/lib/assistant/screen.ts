import { AUTO_MENU, type Area, type AutoView } from './navigation'
import type { Result } from './blocks'

/**
 * One line telling JARVIS what is on screen, so "this", "that report" and
 * "what am I looking at" resolve to the right thing. It is built only from
 * fixed labels — the area, the Automotive view, the kind of result — and
 * never from free text: a result's title is written from the answer or the
 * vehicle and can hold a name, a phone number or a registration, so it is
 * never sent. JARVIS already has the result itself in the conversation.
 */
export type ScreenState = {
  area: Area
  view: AutoView | null
  /** The result on the stage, if one is showing. */
  result: Pick<Result, 'kind'> | null
}

const AREA_NAME: Record<Area, string> = { home: 'Home', automotive: 'Automotive', library: 'Library', settings: 'Settings', globe: 'the globe' }

const KIND_NAME: Record<Result['kind'], string> = {
  answer: 'an answer',
  diagnosis: 'a diagnosis',
  report: 'a report',
  procedure: 'a procedure',
  garage: 'a Garage Records change',
  error: 'an error',
}

function sameView(a: AutoView, b: AutoView): boolean {
  if (a.kind !== b.kind) return false
  return a.kind === 'overview' || (a as { tab: string }).tab === (b as { tab: string }).tab
}

function viewName(v: AutoView): string {
  return AUTO_MENU.find((m) => sameView(m.view, v))?.label ?? (v.kind === 'records' ? 'Garage Records' : v.kind === 'scan' ? 'Vehicle Diagnostics' : 'Overview')
}

export function screenNote(s: ScreenState): string {
  const where = s.area === 'automotive' && s.view ? `Automotive, ${viewName(s.view)}` : AREA_NAME[s.area]
  const showing = s.result ? `; showing ${KIND_NAME[s.result.kind]}` : ''
  return `[SCREEN] ${where}${showing}.`
}

/** Sends the note only when it has changed since it was last sent. */
export function makeScreenTracker() {
  let sent: string | null = null
  return {
    take(note: string): string | null {
      if (note === sent) return null
      sent = note
      return note
    },
    /** The turn failed: send it again next time. */
    forget() {
      sent = null
    },
  }
}
