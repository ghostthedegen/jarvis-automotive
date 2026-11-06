import { LOCAL_STT_DEVICE, LOCAL_STT_MODEL } from '../config'
import { cleanTranscript } from './whisperText'
import type { SttOut } from './sttWorker'

/**
 * The page's side of on-device transcription (the worker is sttWorker.ts).
 *
 * The voice loop hands over each segment exactly as it would to Scribe — a
 * recorded audio blob — and gets words back. Decoding happens here because
 * only the page has an AudioContext: decodeAudioData on a 16kHz context both
 * decodes the recorder's Opus and resamples it to the rate Whisper expects.
 *
 * Loading is started once, early (warm), so the model download overlaps the
 * boot sequence instead of swallowing the first "Hey Jarvis". Segments that
 * arrive before it is ready wait in the worker; nothing is dropped.
 */

/** Live state, published on `window.__jarvisStt` (see the end of this file). */
export const sttState = {
  status: 'idle' as 'idle' | 'loading' | 'ready' | 'failed',
  model: LOCAL_STT_MODEL,
  device: '',
  /** 0..1 while the model downloads. */
  progress: 0,
  loadMs: 0,
  /** Milliseconds the last inference took, decoding excluded. */
  lastMs: 0,
  error: '',
}

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>()

function boot(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./sttWorker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<SttOut>) => {
    const m = e.data
    if (m.type === 'progress') sttState.progress = m.progress
    else if (m.type === 'ready') {
      sttState.status = 'ready'
      sttState.device = m.device
      sttState.loadMs = m.loadMs
      sttState.progress = 1
    } else if (m.type === 'result') {
      sttState.lastMs = m.ms
      waiting.get(m.id)?.resolve(m.text)
      waiting.delete(m.id)
    } else if (m.type === 'error') {
      if (m.id === undefined) {
        // The model itself failed to load: every queued segment fails with it.
        sttState.status = 'failed'
        sttState.error = m.message
        for (const w of waiting.values()) w.reject(new Error(m.message))
        waiting.clear()
      } else {
        waiting.get(m.id)?.reject(new Error(m.message))
        waiting.delete(m.id)
      }
    }
  }
  worker.onerror = (e) => {
    // The worker is gone, not merely unhappy: fail every segment waiting on
    // it (the voice loop drains one at a time, so a promise left hanging here
    // would deafen it for good) and drop it, so the next warm starts afresh.
    sttState.status = 'failed'
    sttState.error = e.message || 'speech worker crashed'
    for (const w of waiting.values()) w.reject(new Error(sttState.error))
    waiting.clear()
    worker?.terminate()
    worker = null
  }
  return worker
}

/**
 * Start the model loading. Safe to call more than once; retries after a failure.
 * `model` is for the desktop self-test, which compares models on the same clips.
 */
export function warmLocalStt(device: 'auto' | 'webgpu' | 'wasm' = LOCAL_STT_DEVICE, wanted?: string): void {
  // Unnamed, it is whichever model is loaded (or about to be).
  const model = wanted ?? sttState.model
  if (sttState.status === 'loading' || sttState.status === 'ready') {
    if (model === sttState.model) return
    // Another model asked for by name (the self-test, after the interface
    // has already loaded the default): start again with that one.
    for (const w of waiting.values()) w.reject(new Error('speech model replaced'))
    waiting.clear()
    worker?.terminate()
    worker = null
  }
  sttState.status = 'loading'
  sttState.error = ''
  sttState.model = model as typeof sttState.model
  boot().postMessage({ type: 'load', model, device })
}

/** Recorded audio -> 16kHz mono samples. */
async function toPcm16k(blob: Blob): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, 16000)
  const audio = await ctx.decodeAudioData(await blob.arrayBuffer())
  // A copy, not the buffer's own storage: the samples are transferred to the
  // worker, and transferring would detach memory the AudioBuffer still owns.
  if (audio.numberOfChannels === 1) return audio.getChannelData(0).slice()
  const out = new Float32Array(audio.length)
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c)
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / audio.numberOfChannels
  }
  return out
}

/** Words in a recorded audio file, '' when there were none worth keeping.
 *  For the desktop self-test, which feeds recorded clips straight in. */
export async function transcribeLocal(blob: Blob): Promise<string> {
  return transcribePcm(await toPcm16k(blob))
}

/** What became of one transcription: counts and a category, never the words. */
export type SttResult = {
  text: string
  /** Words the model wrote, before cleanup. */
  rawWords: number
  /** nothing: the model wrote nothing. removed: cleanup took all of it. kept: words left. */
  cleanup: 'nothing' | 'removed' | 'kept'
}

/**
 * Words in 16kHz mono samples — a segment straight from the detector, never
 * encoded. The array is handed to the worker (transferred), so the caller
 * must not use it afterwards: pass a copy to keep one.
 */
export async function transcribePcmDetail(pcm: Float32Array): Promise<SttResult> {
  warmLocalStt()
  const id = ++seq
  const raw = await new Promise<string>((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    boot().postMessage({ type: 'transcribe', id, audio: pcm }, [pcm.buffer])
  })
  const text = cleanTranscript(raw)
  const rawWords = raw.trim() ? raw.trim().split(/\s+/).length : 0
  return { text, rawWords, cleanup: !rawWords ? 'nothing' : text ? 'kept' : 'removed' }
}

/** Just the words. */
export async function transcribePcm(pcm: Float32Array): Promise<string> {
  return (await transcribePcmDetail(pcm)).text
}

if (typeof window !== 'undefined') {
  // State for the D panel; the functions for the desktop self-test
  // (desktop/lib/selftest.cjs), which feeds recorded clips straight in.
  ;(window as unknown as Record<string, unknown>).__jarvisStt = {
    state: sttState,
    warm: warmLocalStt,
    transcribe: transcribeLocal,
  }
}
