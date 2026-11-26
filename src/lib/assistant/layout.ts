import type { Area } from './navigation'

/**
 * What each area puts on screen around the core (Shell.tsx). Kept here, as
 * data, so "Home is the assistant and nothing else" is a fact a test can
 * check rather than a property of JSX.
 */

export type Panel =
  /** Automotive's own menu. */
  | 'autoMenu'
  /** Automotive's front page: search, active vehicle, tools, recent work. */
  | 'overview'
  | 'settings'
  | 'library'
  /** The God's Eye globe (GlobeArea.tsx); only reachable with JARVIS_GEV=1. */
  | 'globe'

/** Panels that belong to the workshop and never appear on Home. */
export const AUTOMOTIVE_PANELS: Panel[] = ['autoMenu', 'overview']

/**
 * Home has no panels at all: idle, it is the core alone; everything else on
 * it (a caption, a result, the composer, the dock) appears only when there is
 * something to show or the user asks (Presence.tsx, Shell.tsx).
 */
export function panelsFor(area: Area, ws: { scanOpen: boolean; recordsOpen: boolean }): Set<Panel> {
  switch (area) {
    case 'home':
      return new Set<Panel>()
    case 'automotive':
      // An open workspace takes the main area; with none open, the overview does.
      return new Set<Panel>(['autoMenu', ...(!ws.scanOpen && !ws.recordsOpen ? (['overview'] as Panel[]) : [])])
    case 'library':
      return new Set<Panel>(['library'])
    case 'settings':
      return new Set<Panel>(['settings'])
    case 'globe':
      return new Set<Panel>(['globe'])
  }
}

/** Whether the conversation deck shows: not over a full page (Library, Settings). */
export function deckShown(area: Area): boolean {
  return area === 'home' || area === 'automotive'
}
