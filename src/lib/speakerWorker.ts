/// <reference lib="webworker" />
/**
 * Whose voice is this — on this computer, off the main thread.
 *
 * WeSpeaker ResNet34 (trained on VoxCeleb; see scripts/vendor.mjs) turns a
 * stretch of speech into a 256-number voice signature. Comparing two of those
 * says how alike two voices are; it does not say what was said, and nothing
 * here can reproduce the audio from it.
 *
 * The model ships inside the app and is loaded from our own origin with
 * remote models switched off: this worker never touches the network. The page
 * posts 16kHz samples, already trimmed to the voiced parts (pcm.ts: voiced),
 * and gets a unit-length signature back. The samples are not kept.
 */

import { AutoFeatureExtractor, AutoModel, env } from '@huggingface/transformers'
import { SPEAKER_MODEL } from './speakerModel'

type In = { type: 'load' } | { type: 'embed'; id: number; audio: Float32Array }

export type SpeakerOut =
  | { type: 'ready'; loadMs: number }
  | { type: 'embedding'; id: number; vector: Float32Array; ms: number }
  | { type: 'error'; id?: number; message: string }

const post = (m: SpeakerOut, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer)

env.allowRemoteModels = false
env.allowLocalModels = true
env.useBrowserCache = false
env.localModelPath = new URL('/models/', self.location.href).href
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = new URL('/ort/', self.location.href).href

type Extractor = (audio: Float32Array) => Promise<Record<string, unknown>>
type Model = (inputs: Record<string, unknown>) => Promise<Record<string, { data: Float32Array }>>
let extract: Extractor | null = null
let model: Model | null = null
let loading: Promise<void> | null = null

async function load() {
  const t0 = performance.now()
  extract = (await AutoFeatureExtractor.from_pretrained(SPEAKER_MODEL)) as unknown as Extractor
  model = (await AutoModel.from_pretrained(SPEAKER_MODEL, { device: 'wasm', dtype: 'fp32' })) as unknown as Model
  post({ type: 'ready', loadMs: Math.round(performance.now() - t0) })
}

self.onmessage = async (e: MessageEvent<In>) => {
  const msg = e.data
  if (msg.type === 'load') {
    loading ??= load().catch((err) => {
      loading = null
      post({ type: 'error', message: String((err as Error)?.message ?? err) })
    })
    return
  }
  if (msg.type === 'embed') {
    try {
      await loading
      if (!extract || !model) throw new Error('voice-check model not loaded')
      const t0 = performance.now()
      const out = await model(await extract(msg.audio))
      // WeSpeaker's one output is `last_hidden_state`, [1, 256]: the signature.
      const raw = (out.last_hidden_state ?? out.embeddings ?? Object.values(out)[0]).data
      let n = 0
      for (const v of raw) n += v * v
      n = Math.sqrt(n) || 1
      const vector = new Float32Array(raw.length)
      for (let i = 0; i < raw.length; i++) vector[i] = raw[i] / n
      post({ type: 'embedding', id: msg.id, vector, ms: Math.round(performance.now() - t0) }, [vector.buffer])
    } catch (err) {
      post({ type: 'error', id: msg.id, message: String((err as Error)?.message ?? err) })
    }
  }
}
