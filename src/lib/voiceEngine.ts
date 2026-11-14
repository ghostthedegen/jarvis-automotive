/**
 * JARVIS's voice, seen from the page. The model and the single speaker live in
 * a process of their own (desktop/lib/voice.cjs); this module hands it a
 * sentence and gets audio back. Nothing here can reach the network.
 *
 * Once the engine has failed this run is over for it: the speech layer uses
 * the Windows voice until JARVIS next starts, so two voices never alternate.
 */

import { desktop } from './desktop'

export const SAMPLE_RATE = 24000

let failed = false
let nextId = 1

const engine = () => desktop()?.voice

export const isAvailable = () => !!engine() && !failed
/** True once a real failure has switched this session to the Windows voice. */
export const hasFailed = () => failed

/** Start loading the model; speech that arrives first simply waits for it. */
export function warm(): void {
  void engine()?.warm().catch(() => undefined)
}

/** 16-bit mono WAV around the model's samples. */
export function encodeWav(samples: Float32Array, rate = SAMPLE_RATE): Blob {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const text = (at: number, s: string) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  data.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVEfmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, rate, true)
  data.setUint32(28, rate * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  text(36, 'data')
  data.setUint32(40, samples.length * 2, true)
  samples.forEach((v, i) => data.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(v * 32767))), true))
  return new Blob([data.buffer], { type: 'audio/wav' })
}

export type VoiceJob = {
  /** A blob: URL, or null if there is nothing to play. */
  audio: Promise<string | null>
  cancel: () => void
  /** How long the model took, once it has answered. */
  ms: () => number
}

/** Generate one piece of speech, at Voice 3B's pace for it. Always settles, and cancelling is safe at any point. */
export function speak(text: string, speed?: number): VoiceJob {
  const id = nextId++
  let cancelled = false
  let took = 0
  const audio = (async () => {
    const api = engine()
    if (!api || failed) return null
    try {
      const r = await api.speak(id, text, speed)
      if (r.ok) {
        took = r.ms
        return cancelled ? null : URL.createObjectURL(encodeWav(r.samples))
      }
      if (r.reason === 'failed') failed = true
      return null
    } catch {
      failed = true
      return null
    }
  })()
  return {
    audio,
    cancel() {
      if (cancelled) return
      cancelled = true
      void engine()?.cancel(id).catch(() => undefined)
    },
    ms: () => took,
  }
}

/**
 * Generate one piece of speech and keep it as audio, for a short fixed line
 * that must later start at once. Null without the engine or on any failure.
 */
export async function render(text: string, speed?: number): Promise<Blob | null> {
  const api = engine()
  if (!api || failed) return null
  try {
    const r = await api.speak(nextId++, text, speed)
    if (r.ok) return encodeWav(r.samples)
    if (r.reason === 'failed') failed = true
    return null
  } catch {
    failed = true
    return null
  }
}
