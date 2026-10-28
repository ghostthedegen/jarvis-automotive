/**
 * Which engine turns the microphone into words.
 *
 *   'scribe'  — local voice-activity detection, ElevenLabs Scribe for the words,
 *               through the bridge (which holds the key). Best accuracy; costs
 *               per hour of audio sent, standby included.
 *   'browser' — Chrome's own SpeechRecognition. Free and zero-setup, but it is
 *               Google's cloud service behind a Chrome-only API key, and it is
 *               NOT available in Electron: the constructor exists there and
 *               every session fails with a 'network' error. Never picked
 *               automatically in the desktop app.
 *   'local'   — the same voice-activity detection, with Whisper running on this
 *               machine (transformers.js, in a worker). No key, no per-use cost,
 *               nothing leaves the machine; a one-off model download.
 *
 * Kept free of imports so the rule can be tested on its own.
 */

export type InputEngine = 'scribe' | 'browser' | 'local'
export type InputPreference = 'auto' | InputEngine

export function chooseInputEngine(o: {
  /** VITE_STT_ENGINE. */
  preference: InputPreference
  /** The bridge reported an ElevenLabs key. */
  scribe: boolean
  /** A SpeechRecognition constructor exists. */
  browserRecognition: boolean
  /** Running in the Electron shell. */
  desktop: boolean
}): InputEngine {
  // An explicit choice is honoured when it can work at all. 'browser' in the
  // desktop app is allowed on purpose — it is how you reproduce the failure —
  // but never chosen for you.
  if (o.preference === 'local') return 'local'
  if (o.preference === 'scribe' && o.scribe) return 'scribe'
  if (o.preference === 'browser' && o.browserRecognition) return 'browser'

  if (o.scribe) return 'scribe'
  if (o.desktop) return 'local'
  return o.browserRecognition ? 'browser' : 'local'
}
