import { create } from 'zustand'

/**
 * Hidden controls. Idle Home shows only the core; the navigation dock and the
 * text/microphone composer appear when asked for — the pointer at an edge, a
 * click on the core, Tab, typing — and the dock goes again after a while.
 */
type RevealState = {
  /** The navigation dock is out (Home only; elsewhere it always is). */
  nav: boolean
  /** The text and microphone composer is out. */
  composer: boolean
  setNav: (on: boolean) => void
  setComposer: (on: boolean) => void
}

export const useReveal = create<RevealState>((set) => ({
  nav: false,
  composer: false,
  setNav: (nav) => set({ nav }),
  setComposer: (composer) => set({ composer }),
}))

/** How long the dock stays out once the pointer and focus have left it. */
export const NAV_LINGER_MS = 2600

/** How close to an edge, in CSS pixels, the pointer brings the dock out. */
export const EDGE_PX = 18

/** Whether a pointer position is at an edge of the window. */
export function atEdge(x: number, y: number, w: number, h: number, edge = EDGE_PX): boolean {
  return x <= edge || y <= edge || x >= w - edge || y >= h - edge
}
