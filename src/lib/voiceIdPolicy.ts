/**
 * Voice ID is not an acceptance gate (owner decision 2026-11-23, project
 * memory DECISIONS.md): a command comes from whoever deliberately addresses
 * JARVIS, by the wake phrase or by pressing the microphone or Space.
 *
 * The Voice ID code (speaker.ts, the worker, the settings component) and any
 * stored profile are kept as they are, inactive: while this is false the voice
 * loop never reads the profile, never scores a recording and never loads the
 * model. A function, not a constant, so the kept code stays testable.
 */
export const voiceIdGate = (): boolean => false
