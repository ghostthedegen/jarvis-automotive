import { releaseMic } from './audio'
import { to16k } from './pcm'
import { claimCapture, releaseCapture } from './speaker'
import { startVad } from './vad'

/**
 * The microphone, for Voice ID's own screens: enrolment and Check accuracy.
 *
 * Its own detector on the shared microphone stream (audio.ts). While it runs,
 * the voice loop sets every segment aside (speakerState.capturing), so
 * nothing said for enrolment is taken as a command. Each segment is handed
 * over as 16kHz samples, in memory; nothing is recorded to disk.
 */
export type Capture = { stop: () => void }

export async function startCapture(opts: {
  onClip: (pcm16k: Float32Array, ms: number) => void
  onLevel?: (v: number) => void
  onError: (message: string) => void
  /** Voice Mode was off: let the microphone go again afterwards. */
  release: boolean
}): Promise<Capture> {
  const token = claimCapture()
  let stopped = false
  const vad = await startVad({
    onStart: () => {},
    onEnd: (audio, ms) => {
      if (stopped) return
      void to16k(audio).then(
        (pcm) => !stopped && opts.onClip(pcm, ms),
        () => opts.onError('That recording could not be read.'),
      )
    },
    onLevel: (v) => opts.onLevel?.(v),
    onError: (m) => opts.onError(m),
  })
  if (!vad.live()) releaseCapture(token)
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      vad.stop()
      // A newer capture owns the microphone now: leave it and its suppression be.
      if (releaseCapture(token) && opts.release) releaseMic()
    },
  }
}
