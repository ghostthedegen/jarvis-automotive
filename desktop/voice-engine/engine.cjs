'use strict'
/**
 * The one voice JARVIS has: Kokoro-82M, speaker bm_george, full-precision
 * model, in its own process on the native ONNX runtime.
 *
 * Measured on the workshop PC (Ryzen 5 5600H, integrated AMD plus RTX 3050 Ti):
 * this configuration generates in about 0.44x real time with nothing else on
 * screen and loads in about 2.3 s. WebAssembly took 1.7x to 2.2x; WebGPU on the AMD chip returned corrupt
 * audio and took minutes to load; DirectML cannot run the model; the 16-bit
 * model returned a sentence of NaN on about one sentence in eight.
 *
 * Bundled by desktop/scripts/bundle-voice.mjs. Runs as a utility process: one
 * sentence at a time, the words only ever held in memory, and never logged.
 */

// First, before anything else is loaded: this process has no business on the
// network. Every TCP or pipe connection in Node goes through this method.
const net = require('node:net')
const refuse = () => {
  throw new Error('the voice engine has no network access')
}
net.Socket.prototype.connect = refuse
globalThis.fetch = async () => refuse()

const path = require('node:path')

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : ''
}

const VOICE = 'bm_george'
const SPEED = 0.95
/** No request is longer than this; the speech layer splits text well below it. */
const MAX_CHARS = 600

const port = process.parentPort
const post = (m) => port.postMessage(m)

let tts = null
let loading = false
/** @type {{id:number,text:string}[]} */
const queue = []
let current = null
let currentCancelled = false
let pumping = false

async function load() {
  if (tts || loading) return
  loading = true
  const t0 = performance.now()
  try {
    const { env } = require('@huggingface/transformers')
    const { KokoroTTS } = require('kokoro-js')
    env.allowRemoteModels = false
    env.allowLocalModels = true
    env.useFSCache = false
    env.localModelPath = path.join(arg('voice-dir'), 'model')
    tts = await KokoroTTS.from_pretrained('kokoro', { dtype: 'fp32', device: 'cpu' })
    // Runs the model once, so the first real sentence is not also the one
    // that pays for setting up the runtime's memory.
    await tts.generate('Ready.', { voice: VOICE, speed: SPEED })
    post({ type: 'ready', loadMs: Math.round(performance.now() - t0) })
    void pump()
  } catch (err) {
    post({ type: 'load-failed', message: String(err?.message ?? err).slice(0, 300) })
  } finally {
    loading = false
  }
}

async function pump() {
  if (pumping || !tts) return
  pumping = true
  try {
    for (;;) {
      const job = queue.shift()
      if (!job) return
      current = job
      currentCancelled = false
      const t0 = performance.now()
      try {
        const out = await tts.generate(job.text, { voice: VOICE, speed: SPEED })
        const ms = Math.round(performance.now() - t0)
        if (currentCancelled) post({ type: 'cancelled', id: job.id })
        else if (!out.audio.length || out.audio.some((v) => !Number.isFinite(v))) post({ type: 'failed', id: job.id, message: 'the model returned unusable audio' })
        else post({ type: 'audio', id: job.id, samples: out.audio, ms })
      } catch (err) {
        post({ type: 'failed', id: job.id, message: String(err?.message ?? err).slice(0, 300) })
      }
      current = null
    }
  } finally {
    pumping = false
  }
}

port.on('message', (e) => {
  const m = e.data
  if (m?.type === 'load') void load()
  else if (m?.type === 'speak') {
    if (typeof m.text !== 'string' || !m.text.trim() || m.text.length > MAX_CHARS) {
      post({ type: 'failed', id: m.id, message: 'unusable request' })
      return
    }
    queue.push({ id: m.id, text: m.text })
    void pump()
  } else if (m?.type === 'cancel') {
    const all = m.id === undefined
    for (let i = queue.length - 1; i >= 0; i--) {
      if (all || queue[i].id === m.id) post({ type: 'cancelled', id: queue.splice(i, 1)[0].id })
    }
    if (current && (all || current.id === m.id)) currentCancelled = true
  }
})
