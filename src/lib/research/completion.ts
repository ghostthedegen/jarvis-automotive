import { readyLine } from './lines'
import { selectPresentation } from './select'
import type { ResearchReport } from './types'
import type { ResearchEvent, ResearchState } from './state'

/** The decline command only updates the research state. */
export function declineReport(dispatch: (event: ResearchEvent) => void): void {
  dispatch({ t: 'decline' })
}

/** Queued speech belongs to the lifecycle in which it was scheduled. */
export function sameSpeechState(expected: ResearchState, current: ResearchState): boolean {
  return current.reqId === expected.reqId && current.jobId === expected.jobId && current.flow === expected.flow && current.awaitingReport === expected.awaitingReport
}

export function queueResearchSpeech(expected: ResearchState, deps: { current: () => ResearchState; hidden: () => boolean; busy: () => boolean; schedule: (fn: () => void) => void; speak: () => void }, tries = 0): void {
  if (!sameSpeechState(expected, deps.current()) || deps.hidden()) return
  if (deps.busy() && tries < 20) {
    deps.schedule(() => queueResearchSpeech(expected, deps, tries + 1))
    return
  }
  deps.speak()
}

/**
 * What happens when a report finishes, and when the person says yes. Pure
 * policy over injected effects, so the rules are testable without the app:
 *
 *   - the ready line is always spoken, with counts derived from the report;
 *   - finishing never brings the window forward, in the tray or anywhere;
 *   - only an explicit present (a spoken or tapped yes) wakes the screen;
 *   - no, or silence, changes nothing: the report stays available on the card.
 */
export type CompletionDeps = {
  /** True while the window is hidden in the tray. */
  hidden: () => boolean
  /** Said in the normal way (window up). */
  say: (text: string) => void
  /** Said while the window stays hidden: spoken, never shown, nothing raised. */
  sayHidden: (text: string) => void
}

export function announceReady(report: ResearchReport, deps: CompletionDeps): void {
  const line = readyLine(report)
  if (deps.hidden()) deps.sayHidden(line)
  else deps.say(line)
}

export type PresentDeps = {
  wake: () => void
  showCompact: (report: ResearchReport) => void
  dismissJob: () => void
  finishCompact: () => void
  openWorkspace: () => void
  sayPresent: () => void
}

/** The yes: wake the screen, then the workspace (or the compact overlay for a small report). */
export function presentReport(report: ResearchReport, deps: PresentDeps): void {
  deps.wake()
  if (selectPresentation(report) === 'compact') {
    deps.showCompact(report)
    deps.dismissJob()
    deps.finishCompact()
    return
  }
  deps.openWorkspace()
  deps.sayPresent()
}
