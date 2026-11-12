import type { Presence } from './presence'
import { activityLine, type Task } from './lifecycle'

/**
 * The one line beside the core: what JARVIS is hearing, has heard, or is
 * genuinely doing, or what went wrong and what to do about it. Read entirely
 * from real state — the recogniser's words, the task's own events, the
 * microphone's own status — so it never says more than has happened.
 *
 * - listening: the words recognised so far (or nothing, until there are some).
 * - heard: the final transcript, clear, for a moment.
 * - thinking: nothing. The transcript fades once processing starts.
 * - working: the task's latest real step ("Reading the scan").
 * - error: the failure as reported, with what can be done.
 */
export type Caption =
  | { kind: 'none' }
  | { kind: 'listening'; text: string }
  | { kind: 'heard'; text: string }
  | { kind: 'activity'; text: string }
  | { kind: 'confirm'; text: string }
  | { kind: 'error'; text: string; retry: 'request' | 'mic' | null; requestId: string | null }

export type CaptionInput = {
  presence: Presence
  /** The recogniser's words so far (store.caption). */
  live: string
  task: Task | null
  /** The microphone's own failure, if it has one. */
  micError: string | null
  /** A failure the user has already dismissed (its request id). */
  dismissed: string | null
}

export function captionFor(i: CaptionInput): Caption {
  if (i.micError) return { kind: 'error', text: `Microphone: ${i.micError}`, retry: 'mic', requestId: null }
  const t = i.task
  // Listening again supersedes an earlier failure: the user is already
  // saying the next thing, so their words come first.
  if (i.presence === 'listening' || i.presence === 'interrupted') return { kind: 'listening', text: i.live }
  if (t?.status === 'failed' && t.requestId !== i.dismissed) {
    return { kind: 'error', text: t.error || 'That did not work.', retry: t.text ? 'request' : null, requestId: t.requestId }
  }
  switch (i.presence) {
    case 'heard':
      return t?.text ? { kind: 'heard', text: t.text } : { kind: 'none' }
    case 'working': {
      const line = activityLine(t)
      return line ? { kind: 'activity', text: line } : { kind: 'none' }
    }
    default:
      break
  }
  if (t?.status === 'awaiting_confirmation') return { kind: 'confirm', text: 'Waiting for your confirmation' }
  return { kind: 'none' }
}
