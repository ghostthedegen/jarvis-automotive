import { create } from 'zustand'
import { INITIAL, reduce, type ResearchEvent, type ResearchState } from './lib/research/state'

/**
 * Research on screen. Memory only: nothing here is written to storage, and a
 * reload forgets it (the bridge still holds a finished report for two hours
 * and hands it back on request).
 */

type Store = ResearchState & { dispatch: (e: ResearchEvent) => void }

export const useResearch = create<Store>((set) => ({
  ...INITIAL,
  // zustand merges the result, so `dispatch` itself is never lost.
  dispatch: (e) => set((s) => reduce(s, e)),
}))

/** What a button or a spoken command can ask for. The app decides how (speech, walk); the demo just changes state. */
export type ResearchCommand =
  | { kind: 'present' | 'decline' | 'close' | 'closeToTray' | 'walk' | 'next' | 'previous' | 'cancel' | 'dismiss' | 'again' }
  | { kind: 'pin' | 'expand'; on: boolean }
  | { kind: 'sources'; on: boolean; focus?: string }
  | { kind: 'retry'; sectionId: string }
  | { kind: 'openSource'; sourceId: string }

let handler: ((cmd: ResearchCommand) => void) | null = null

export function setResearchCommandHandler(fn: ((cmd: ResearchCommand) => void) | null) {
  handler = fn
}

export const researchCommand = (cmd: ResearchCommand) => handler?.(cmd)

/** The workspace is on screen and the core makes way for it. */
export const researchWorkspaceOpen = (s: ResearchState) => s.workspaceOpen
