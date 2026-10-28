/**
 * The two voice switches, and what they add up to.
 *
 *   Voice Mode      — the master switch. Off means no microphone, no wake
 *                     word, no speech recognition and no speech at all.
 *                     Typed chat carries on as normal.
 *   Voice Response  — whether answers are spoken. Only means anything while
 *                     Voice Mode is on; its own setting is kept regardless, so
 *                     turning Voice Mode back on restores it as it was.
 *
 * Pure, so every combination is tested directly.
 */

export type VoiceSwitches = { voiceMode: boolean; voiceResponse: boolean }

export type VoiceAllowed = {
  /** Microphone, wake word and speech recognition may run. */
  listen: boolean
  /** Speech may be queued and played. */
  speak: boolean
}

export function voiceAllowed({ voiceMode, voiceResponse }: VoiceSwitches): VoiceAllowed {
  return { listen: voiceMode, speak: voiceMode && voiceResponse }
}

/** Status line for the Voice Response control, honest about the master switch. */
export function responseLabel(s: VoiceSwitches): string {
  if (!s.voiceMode) return s.voiceResponse ? 'On · paused, Voice Mode off' : 'Off · text only'
  return s.voiceResponse ? 'On · summary spoken' : 'Off · text only'
}
