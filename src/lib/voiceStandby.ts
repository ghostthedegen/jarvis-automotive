import type { DesktopApi } from './desktop'

/**
 * Who listens while JARVIS stands by.
 *
 * With Always Ready on, the desktop app's own wake listener (JarvisWake, a
 * grammar of exactly "hey/hi jarvis") hears the phrase, and it hears it through
 * a television where transcribing the room does not. So while the window is
 * dormant its page lets go of the microphone, exactly as when hidden, and takes
 * it back when something wakes it: that wake, Space or the microphone button.
 * Without Always Ready the page keeps listening and searches for the phrase
 * itself (voicePieces.ts), as before.
 */

export type MicDecision = 'hold' | 'release' | 'keep'

/** How long a dormant page keeps the microphone before it lets go: an answer ending and a follow-up opening must not churn it. */
export const RELEASE_AFTER_MS = 1500

/**
 * What the page should do with the microphone for this state.
 * `keep` is: do nothing (start-up, shut down, hidden: other code owns it).
 */
export function micDecision(i: { phase: string; voiceMode: boolean; inTray: boolean; trayStandby: boolean }): MicDecision {
  if (!i.voiceMode || i.inTray) return 'keep'
  if (i.phase === 'offline' || i.phase === 'boot') return 'keep'
  if (i.phase === 'dormant') return i.trayStandby ? 'release' : 'hold'
  return 'hold'
}

/**
 * Is the tray wake listener able to stand in for the page? Known without any
 * new channel to the desktop app: Always Ready is switched on (the startup
 * setting reports it), the page can hand over and take back the microphone,
 * and it is Windows, where the listener exists. A listener that has failed or
 * been stopped from the tray is not visible to the page.
 */
export async function trayStandbyAvailable(d: DesktopApi | null | undefined, userAgent: string): Promise<boolean> {
  const ar = d?.alwaysReady
  if (!ar?.claimMic || !ar.voiceActive || !ar.onWake || !ar.onListener || !d?.startup?.get) return false
  if (!/windows/i.test(userAgent)) return false
  try {
    return (await d.startup.get())?.alwaysReady === true
  } catch {
    return false
  }
}

/** After a failed handover the page retries the trial this long later, while it stays dormant... */
export const HANDOVER_RETRY_MS = 30_000
/** ...at most this many times per dormant stay. */
export const HANDOVER_RETRIES = 3
/** A retry that finds speech or loading in progress looks again after this. */
export const HANDOVER_RETRY_BUSY_MS = 5_000
