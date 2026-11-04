/**
 * A single shared microphone stream plus an analyser, so the reactor can pulse
 * with the user's voice. Opening the mic more than once causes Chrome to drop
 * the earlier stream, so everything that needs audio goes through here.
 */

let stream: MediaStream | null = null
let ctx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let buf: Uint8Array | null = null
/** One request in flight at a time, shared by every caller. */
let pending: Promise<MediaStream> | null = null
/**
 * Bumped by releaseMic(). A permission prompt can still be open when Voice
 * Mode goes off; if it is granted afterwards, that stream belongs to an
 * earlier generation and is stopped on arrival rather than kept.
 */
let generation = 0

export class MicReleasedError extends Error {
  constructor() {
    super('microphone released while it was being opened')
    this.name = 'MicReleasedError'
  }
}

export function getMic(): Promise<MediaStream> {
  // A stream whose microphone has gone — unplugged, its driver reset after
  // sleep, Windows switching device — never says so again. Handing it back
  // kept the voice loop listening to silence for good; ask for a fresh one.
  if (stream && !stream.getAudioTracks().some((t) => t.readyState === 'live')) {
    for (const t of stream.getTracks()) t.stop()
    stream = null
    void ctx?.close().catch(() => {})
    ctx = null
    analyser = null
    buf = null
  }
  if (stream) return Promise.resolve(stream)
  if (pending) return pending
  const gen = generation
  const p = navigator.mediaDevices
    .getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    .then((s) => {
      if (gen !== generation) {
        for (const t of s.getTracks()) t.stop()
        throw new MicReleasedError()
      }
      stream = s
      return s
    })
    .finally(() => {
      if (pending === p) pending = null
    })
  pending = p
  return p
}

export async function startAnalyser(): Promise<void> {
  if (analyser) return
  const gen = generation
  const s = await getMic()
  // Released while the stream was arriving: build nothing on it.
  if (gen !== generation || analyser) return
  ctx = new AudioContext()
  const src = ctx.createMediaStreamSource(s)
  analyser = ctx.createAnalyser()
  analyser.fftSize = 512
  analyser.smoothingTimeConstant = 0.75
  src.connect(analyser)
  buf = new Uint8Array(analyser.frequencyBinCount)
}

/**
 * Let go of the microphone entirely — Voice Mode off. The tracks are stopped,
 * so the browser's recording indicator goes out, and the next getMic() asks
 * for a fresh stream. A request still waiting on permission is disowned: its
 * stream is stopped the moment it arrives.
 */
export function releaseMic(): void {
  generation++
  pending = null
  for (const t of stream?.getTracks() ?? []) t.stop()
  stream = null
  void ctx?.close().catch(() => {})
  ctx = null
  analyser = null
  buf = null
}

/** The open microphone's name as Windows reports it, '' when none is open. */
export function micDevice(): string {
  return stream?.getAudioTracks().find((t) => t.readyState === 'live')?.label ?? ''
}

/** 0..1 loudness. Returns 0 before the analyser is up. */
export function micLevel(): number {
  if (!analyser || !buf) return 0
  analyser.getByteFrequencyData(buf as Uint8Array<ArrayBuffer>)
  let sum = 0
  // Skip the lowest bins — they're mostly rumble and mains hum.
  for (let i = 4; i < buf.length; i++) sum += buf[i]
  const avg = sum / (buf.length - 4) / 255
  // Voice sits low in this range; stretch it so the visuals actually move.
  return Math.min(1, avg * 3.2)
}

/** Analyser fed from an <audio> element, so the orb reacts while JARVIS talks. */
export function attachOutputAnalyser(el: HTMLAudioElement): () => number {
  const c = new AudioContext()
  const src = c.createMediaElementSource(el)
  const a = c.createAnalyser()
  a.fftSize = 512
  a.smoothingTimeConstant = 0.7
  src.connect(a)
  a.connect(c.destination)
  const b = new Uint8Array(a.frequencyBinCount)
  return () => {
    a.getByteFrequencyData(b as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (let i = 2; i < b.length; i++) sum += b[i]
    return Math.min(1, sum / (b.length - 2) / 255 * 3)
  }
}
