import { create } from 'zustand'
import { areaAfter, routeFor, viewOf, OVERVIEW, type Area, type AutoView, type Workspaces } from './lib/assistant/navigation'
import { useScan } from './scanStore'
import { useGarage } from './garageStore'
import { useAssistant } from './assistantStore'

/**
 * Which area is on screen. JARVIS opens on Home.
 *
 * The two automotive workspaces keep their own open/closed state (scanStore,
 * garageStore), as they always have, because plenty of their own code opens
 * them — an import, a Garage Records command, a preview waiting to be
 * confirmed. This follows them: one opening brings Automotive forward; going
 * anywhere else puts them away.
 */

type NavState = {
  area: Area
  go: (area: Area, view?: AutoView) => void
}

function workspaces(): Workspaces {
  const s = useScan.getState()
  const g = useGarage.getState()
  return { scanOpen: s.open, scanTab: s.tab, recordsOpen: g.open, recordsTab: g.tab }
}

/** The Automotive view to come back to: what was open when the user left. */
let lastAuto: AutoView = OVERVIEW

export const useNav = create<NavState>((set, get) => ({
  area: 'home',
  go: (area, asked) => {
    const from = get().area
    if (from === 'automotive' && area !== 'automotive') lastAuto = currentView()
    // Automotive with no particular view (the dock, "open Automotive"): stay
    // on what is open, or come back to what was open when the user left.
    const view = asked ?? (area === 'automotive' ? (from === 'automotive' ? currentView() : lastAuto) : OVERVIEW)
    const route = routeFor(area, view)
    // Garage Records and Diagnostics close each other when one opens; hide
    // first so the one asked for is the one left open.
    if (!route.scan) useScan.getState().hide()
    if (!route.records) useGarage.getState().hide()
    if (route.scan) useScan.getState().show(route.scan)
    if (route.records) useGarage.getState().show(route.records)
    // The HUD's own results drawer belongs to Home; the Library page replaces it.
    if (area !== get().area) useAssistant.getState().setLibraryOpen(false)
    set({ area })
  },
}))

/** The Automotive view on screen now. */
export function currentView(): AutoView {
  return viewOf(workspaces())
}

/** Bring Automotive forward whenever a workspace opens by itself. Returns the unsubscribe. */
export function followWorkspaces(): () => void {
  let before = workspaces()
  const check = () => {
    const after = workspaces()
    const nav = useNav.getState()
    const next = areaAfter(nav.area, before, after)
    before = after
    if (next !== nav.area) useNav.setState({ area: next })
  }
  const a = useScan.subscribe(check)
  const b = useGarage.subscribe(check)
  return () => {
    a()
    b()
  }
}
