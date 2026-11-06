/// <reference lib="webworker" />
/**
 * On-device transcription, off the main thread.
 *
 * Whisper inference takes the better part of a second per segment on CPU, and
 * on the main thread that is a second of frozen reactor every time anyone in
 * the workshop speaks. In a worker the animation never notices.
 *
 * The page decodes and resamples the audio (it has an AudioContext; a worker
 * does not) and posts 16kHz mono PCM. The ONNX runtime is loaded from our own
 * origin — scripts/vendor.mjs copies it into public/ort — because the CSP
 * allows no CDN scripts, and should not. The model weights come from the
 * Hugging Face hub on first use and are kept in the Cache API after that.
 */

import { env, pipeline } from '@huggingface/transformers'

type In =
  | { type: 'load'; model: string; device: 'auto' | 'webgpu' | 'wasm' }
  | { type: 'transcribe'; id: number; audio: Float32Array }

export type SttOut =
  | { type: 'progress'; progress: number }
  | { type: 'ready'; device: string; loadMs: number }
  | { type: 'result'; id: number; text: string; ms: number }
  | { type: 'error'; id?: number; message: string }

const post = (m: SttOut) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m)

env.allowLocalModels = false
env.useBrowserCache = true
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = new URL('/ort/', self.location.href).href

type Asr = (
  audio: Float32Array,
  options?: { max_new_tokens?: number },
) => Promise<{ text?: string } | Array<{ text?: string }>>
let asr: Asr | null = null
let loading: Promise<void> | null = null
let moonshine = false

/**
 * How many tokens Moonshine may write for a clip.
 *
 * transformers.js caps Moonshine at floor(seconds) × 6 tokens (the paper's
 * guard against runaway repetition). The floor() is what hurt: any clip under
 * a second got next to nothing and a 1.9s clip got 6 tokens, so the end of a
 * quick command was cut off. Measured on moonshine-base with segment-length
 * clips: "Check the battery voltage on the focus" (1.8s) came back as "Check
 * the battery voltage on the", "What should the boost pressure be at idle?"
 * lost "at idle", "Save it" (1.0s) came back as "Save". Same rate, rounded
 * up, plus a few tokens of headroom for the shortest clips.
 */
export function moonshineTokens(samples: number, rate = 16000): number {
  return Math.ceil((samples / rate) * 6) + 4
}

async function create(model: string, device: 'webgpu' | 'wasm') {
  // q8 on the CPU path: a quarter of the download and, measured, no loss on
  // these models. WebGPU runs quantised graphs poorly, so it gets fp32.
  const dtype = device === 'webgpu' ? 'fp32' : 'q8'
  return (await pipeline('automatic-speech-recognition', model, {
    device,
    dtype,
    progress_callback: (p: unknown) => {
      const pct = (p as { progress?: number })?.progress
      if (typeof pct === 'number') post({ type: 'progress', progress: pct / 100 })
    },
  })) as unknown as Asr
}

async function load(model: string, want: 'auto' | 'webgpu' | 'wasm') {
  const t0 = performance.now()
  moonshine = /moonshine/i.test(model)
  const gpu = want !== 'wasm' && 'gpu' in navigator
  if (gpu) {
    try {
      asr = await create(model, 'webgpu')
      post({ type: 'ready', device: 'webgpu', loadMs: Math.round(performance.now() - t0) })
      return
    } catch (err) {
      if (want === 'webgpu') throw err
      // No adapter, or an op the WebGPU backend lacks. The CPU path is slower
      // but always there.
    }
  }
  asr = await create(model, 'wasm')
  post({ type: 'ready', device: 'wasm', loadMs: Math.round(performance.now() - t0) })
}

self.onmessage = async (e: MessageEvent<In>) => {
  const msg = e.data
  if (msg.type === 'load') {
    loading ??= load(msg.model, msg.device).catch((err) => {
      loading = null
      post({ type: 'error', message: String((err as Error)?.message ?? err) })
    })
    return
  }
  if (msg.type === 'transcribe') {
    try {
      await loading
      if (!asr) throw new Error('speech model not loaded')
      const t0 = performance.now()
      const out = await asr(msg.audio, moonshine ? { max_new_tokens: moonshineTokens(msg.audio.length) } : undefined)
      const text = (Array.isArray(out) ? out[0]?.text : out.text) ?? ''
      post({ type: 'result', id: msg.id, text, ms: Math.round(performance.now() - t0) })
    } catch (err) {
      post({ type: 'error', id: msg.id, message: String((err as Error)?.message ?? err) })
    }
  }
}
