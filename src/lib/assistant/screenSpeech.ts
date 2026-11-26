import { AUTO_MENU, isCurrent, type Area, type AutoView } from './navigation'
import type { Result } from './blocks'

/**
 * What JARVIS says about the screen, from the screen's own state after the
 * change was made: he says Automotive is open because the navigation says it
 * is, not because he was asked to open it. Short lines, no customer details:
 * a result is named by what kind of thing it is, never by its title.
 */

export type Place = { area: Area; view: AutoView | null }

/** The Automotive view's name as the menu shows it. */
function viewLabel(view: AutoView | null): string {
  if (!view || view.kind === 'overview') return 'Automotive'
  return AUTO_MENU.find((m) => isCurrent(m.view, view))?.label ?? 'Automotive'
}

const sameView = (a: AutoView | null, b: AutoView | null) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The line after a move, comparing where the user was with where they now are. */
export function placeLine(before: Place, after: Place): string {
  const stayed = before.area === after.area && (after.area !== 'automotive' || sameView(before.view, after.view))
  switch (after.area) {
    case 'home':
      return stayed ? 'You’re already on Home.' : 'You’re back on Home.'
    case 'library':
      return stayed ? 'The Library is already open.' : 'The Library is open.'
    case 'settings':
      return stayed ? 'Settings are already open.' : 'Settings are open.'
    case 'globe':
      return stayed ? 'God’s Eye is already open.' : 'God’s Eye is open.'
    case 'automotive': {
      const label = viewLabel(after.view)
      if (stayed) return `${label} is already open.`
      if (label === 'Garage Records') return 'I’ve brought Garage Records forward.'
      return `${label} is open.`
    }
  }
}

/** A result, named by kind: "the diagnostic summary", "the report". */
export function resultNoun(r: Result | null): string {
  const kinds = new Set(r?.blocks.map((b) => b.kind) ?? [])
  if (kinds.has('diagnosis')) return 'the diagnostic summary'
  if (kinds.has('report')) return 'the report'
  if (kinds.has('garage')) return 'the record'
  if (kinds.has('chart')) return 'the chart'
  return 'the result'
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1)

/**
 * The line for "show it" / "open the last report", given what was true just
 * before: the window hidden in the tray, or the result already on the stage.
 * Empty when a plain change needs no words.
 */
export function showLine(r: Result | null, was: { hidden: boolean; onStage: boolean }): string {
  if (!r) return ''
  if (was.hidden) return `The window was hidden. I’ll bring ${resultNoun(r)} up.`
  if (was.onStage) return `${capital(resultNoun(r))} is already on screen.`
  return ''
}
