'use strict'
/**
 * The one voice JARVIS has: Voice 3B.
 *
 * Two stages, both on this computer, in this one process:
 *   1. Kokoro-82M, speaker bm_george (British English), full precision on the
 *      native ONNX runtime, CPU: the words, the British pronunciation, and the
 *      delivery (the page asks for each piece's speed).
 *   2. Chatterbox Nano's speech decoder (S3Gen meanflow + HiFT), exported to
 *      ONNX at full precision (desktop/voice-3b/): the piece is turned into
 *      speech tokens and spoken again in Voice 3's voice. The reference
 *      conditioning is baked into flow.onnx; no reference audio ships.
 *
 * The decoder runs on the discrete GPU through DirectML when one passes the
 * golden test (the CPU's own answer to fixed inputs) quickly enough; otherwise
 * on the CPU. Kokoro cannot run on DirectML (an unsupported ConvTranspose).
 * Measured on the workshop PC (Ryzen 5 5600H, RTX 3050 Ti 4 GB), for a piece
 * of about 2.5 s of speech, with nothing else running: Kokoro ~1.1-1.8 s,
 * tokenizer ~0.1 s, flow ~0.8-1.1 s and HiFT ~0.15 s on the RTX (DirectML is
 * fast only for the first input length a session sees, ~0.27 s; every other
 * length takes its slower path). On the CPU: flow ~4-6 s, HiFT ~1-1.4 s.
 * Inside JARVIS, while the listener transcribes him, every stage is two to
 * three times slower.
 *
 * Bundled by desktop/scripts/bundle-voice.mjs. Runs as a utility process: one
 * piece at a time, the words only ever held in memory, and never logged.
 */

// First, before anything else is loaded: this process has no business on the
// network. Every TCP or pipe connection in Node goes through this method.
const net = require('node:net')
const refuse = () => {
  throw new Error('the voice engine has no network access')
}
net.Socket.prototype.connect = refuse
net.connect = net.createConnection = refuse
globalThis.fetch = async () => refuse()
// And every other way out that JavaScript has here: UDP, name lookups, HTTP(S)
// and TLS directly, Electron's own Chromium networking (which a utility
// process can use and which never touches Node's sockets), and new processes
// or threads, which would start without any of these blocks. Each refuses.
{
  const dgram = require('node:dgram')
  dgram.Socket.prototype.send = dgram.Socket.prototype.bind = dgram.Socket.prototype.connect = refuse
  const dns = require('node:dns')
  for (const k of Object.keys(dns)) if (typeof dns[k] === 'function' && k !== 'Resolver' && !/^(get|set)/.test(k)) dns[k] = refuse
  dns.Resolver.prototype.resolve = refuse
  for (const k of Object.keys(dns.promises)) if (typeof dns.promises[k] === 'function' && k !== 'Resolver' && !/^(get|set)/.test(k)) dns.promises[k] = async () => refuse()
  for (const m of ['node:http', 'node:https', 'node:http2']) {
    const mod = require(m)
    for (const k of ['request', 'get', 'connect']) if (typeof mod[k] === 'function') mod[k] = refuse
  }
  require('node:tls').connect = refuse
  const cp = require('node:child_process')
  for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[k] = refuse
  require('node:worker_threads').Worker = function Worker() {
    refuse()
  }
  try {
    // Only inside Electron; under plain Node (the lab checks) there is no such module.
    const { net: chromium } = require('electron')
    if (chromium) {
      chromium.request = refuse
      chromium.fetch = async () => refuse()
      chromium.resolveHost = async () => refuse()
    }
  } catch {
    /* not in Electron */
  }
}

const fs = require('node:fs')
const path = require('node:path')

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : ''
}

const VOICE = 'bm_george'
/** Used when the page asks for no speed: Voice 3B's conversational pace. */
const DEFAULT_SPEED = 1.12
const MIN_SPEED = 0.8
const MAX_SPEED = 1.3
/** No request is longer than this; the speech layer splits text well below it. */
const MAX_CHARS = 600

const port = process.parentPort
const post = (m) => port.postMessage(m)

let tts = null
/** @type {null | {ort: any, tok: any, flow: any, hift: any, cfg: any, device: string}} */
let v3 = null
let loading = false
/**
 * Two stages: Kokoro reads a piece, then the decoder re-voices it. Pieces
 * leave in the order they came. They are not overlapped: measured on the
 * workshop PC, Kokoro on the CPU slows DirectML's decoder (whose work for a
 * new length is largely CPU-side) as much as it gains, and the first piece of
 * a reply arrived 3.5 s after it was asked for instead of 2.3 s.
 * @typedef {{id:number,text:string,speed:number,cancelled:boolean,at:number}} Job
 */
/** @type {Job[]} waiting for Kokoro */
const queue = []
/** @type {Job|null} */
let reading = null
/** @type {{job:Job,audio:Float32Array,t0:number,stages:object}[]} read, waiting for the decoder */
const ready = []
/** @type {Job|null} */
let decoding = null

class Cancelled extends Error {}

// ---------------------------------------------------------------------------
// Voice 3B decoder
// ---------------------------------------------------------------------------

/** Standard normal samples (Box–Muller). */
function randn(n) {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 2) {
    const u = 1 - Math.random()
    const v = Math.random()
    const r = Math.sqrt(-2 * Math.log(u))
    out[i] = r * Math.cos(2 * Math.PI * v)
    if (i + 1 < n) out[i + 1] = r * Math.sin(2 * Math.PI * v)
  }
  return out
}

const readF32 = (f) => {
  const b = fs.readFileSync(f)
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
}
const readI64 = (f) => {
  const b = fs.readFileSync(f)
  return new BigInt64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}

/** Is this device's decoder the CPU's decoder? Fixed inputs, known answer, and how long it took. */
async function golden(ort, flow, hift, dir, cfg) {
  const g = cfg.golden
  const P = cfg.promptTokens
  const tokens = new ort.Tensor('int64', readI64(path.join(dir, 'golden-tokens.bin')), [1, g.tokens])
  const noise = new ort.Tensor('float32', readF32(path.join(dir, 'golden-noise.bin')), [1, 80, 2 * (P + g.tokens)])
  const want = readF32(path.join(dir, 'golden-mel.bin'))
  await flow.run({ tokens, noise }) // the first run sets the device up
  const t0 = performance.now()
  const mel = (await flow.run({ tokens, noise })).mel
  const flowMs = performance.now() - t0
  let worst = 0
  for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(mel.data[i] - want[i]))
  const melOk = mel.data.length === want.length && worst <= g.melTolerance
  const phase = new ort.Tensor('float32', readF32(path.join(dir, 'golden-phase.bin')), [1, cfg.harmonics, 1])
  const sine = new ort.Tensor('float32', readF32(path.join(dir, 'golden-sine.bin')), [1, cfg.harmonics + 1, g.samples])
  const wantWav = readF32(path.join(dir, 'golden-wav.bin'))
  const melIn = new ort.Tensor('float32', readF32(path.join(dir, 'golden-mel.bin')), [1, 80, g.mel])
  const wav = (await hift.run({ mel: melIn, phase, sine_noise: sine })).wav.data
  let sig = 0
  let err = 0
  for (let i = 0; i < wantWav.length; i++) {
    sig += wantWav[i] * wantWav[i]
    err += (wav[i] - wantWav[i]) ** 2
  }
  const snr = 10 * Math.log10(sig / Math.max(err, 1e-20))
  return { ok: melOk && wav.length === wantWav.length && snr >= g.wavMinSnrDb, flowMs, worst, snr }
}

/**
 * ONNX Runtime's CPU memory arena keeps what loading a model needed: measured
 * here at about 1 GB more committed memory for the tokenizer alone. On an 8 GB
 * workshop PC that runs its own speech recognition too, that was the
 * difference between speaking and paging. Off for every session.
 */
const LEAN = {
  enableCpuMemArena: false,
  // Idle runtime threads normally spin, waiting for work: CPU the listener needs.
  extra: { 'session.intra_op.allow_spinning': '0', 'session.inter_op.allow_spinning': '0' },
}

async function loadDecoder(dir) {
  const ort = require('onnxruntime-node')
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'voice3b.json'), 'utf8'))
  const file = (n) => path.join(dir, n)
  // The tokenizer is small work: always the CPU, beside Kokoro.
  const tok = await ort.InferenceSession.create(file('tokenizer.onnx'), { ...LEAN, executionProviders: ['cpu'], intraOpNumThreads: 4 })
  // Discrete GPU first (DirectML lists it second on a laptop with integrated graphics), then the other, then the CPU.
  // A device is used only if it reproduces the CPU's golden answer, and faster than the CPU would.
  const tried = []
  // --voice-device=cpu (tests only; JARVIS never passes it) measures the CPU path on a PC with a GPU.
  for (const deviceId of arg('voice-device') === 'cpu' ? [] : [1, 0]) {
    let flow = null
    let hift = null
    try {
      const opts = { ...LEAN, executionProviders: [{ name: 'dml', deviceId }], enableMemPattern: false, executionMode: 'sequential' }
      flow = await ort.InferenceSession.create(file('flow.onnx'), opts)
      hift = await ort.InferenceSession.create(file('hift.onnx'), opts)
      const g = await golden(ort, flow, hift, dir, cfg)
      tried.push(`gpu${deviceId}:${g.ok ? 'ok' : 'mismatch'}:${Math.round(g.flowMs)}ms`)
      if (g.ok && g.flowMs < 1200) return { ort, tok, flow, hift, cfg, device: `gpu${deviceId}`, tried }
    } catch (err) {
      // Why, briefly: the runtime's own message, never anything spoken.
      tried.push(`gpu${deviceId}:unavailable:${String(err?.message ?? err).replace(/\s+/g, ' ').slice(0, 60)}`)
    }
    await flow?.release?.()
    await hift?.release?.()
  }
  const cpu = { ...LEAN, executionProviders: ['cpu'], intraOpNumThreads: 6 }
  const flow = await ort.InferenceSession.create(file('flow.onnx'), cpu)
  const hift = await ort.InferenceSession.create(file('hift.onnx'), cpu)
  const g = await golden(ort, flow, hift, dir, cfg)
  tried.push(`cpu:${g.ok ? 'ok' : 'mismatch'}:${Math.round(g.flowMs)}ms`)
  if (!g.ok) throw new Error(`the Voice 3B decoder failed its check on the CPU (${tried.join(' ')})`)
  return { ort, tok, flow, hift, cfg, device: 'cpu', tried }
}

/** Voice 3B's finishing, as in the approved test: one fixed gain, then the silence either side trimmed. */
function finish(y, cfg) {
  const rate = cfg.sampleRate
  const g = 10 ** (cfg.gainDb / 20)
  let peak = 0
  for (let i = 0; i < y.length; i++) peak = Math.max(peak, Math.abs(y[i]))
  const scale = peak * g > cfg.peak ? cfg.peak / peak : g
  const thr = peak * 10 ** (cfg.trim.thresholdDb / 20)
  let a = 0
  while (a < y.length && Math.abs(y[a]) <= thr) a++
  let b = y.length - 1
  while (b > a && Math.abs(y[b]) <= thr) b--
  if (a >= b) return null
  const s = Math.max(0, a - Math.round((cfg.trim.leadMs / 1000) * rate))
  const e = Math.min(y.length, b + Math.round((cfg.trim.tailMs / 1000) * rate))
  const out = new Float32Array(e - s)
  for (let i = 0; i < out.length; i++) out[i] = y[s + i] * scale
  const f = Math.min(Math.round((cfg.trim.fadeMs / 1000) * rate), out.length >> 1)
  for (let i = 0; i < f; i++) {
    out[i] *= i / f
    out[out.length - 1 - i] *= i / f
  }
  return out
}

/** Kokoro's British reading of a piece, spoken again in Voice 3's voice. Checks for a cancel between every stage. */
async function revoice(wav24, stages = {}, job = null) {
  const { ort, tok, flow, hift, cfg } = v3
  let t = performance.now()
  const lap = (name) => {
    const n = performance.now()
    stages[name] = Math.round(n - t)
    t = n
  }
  const check = () => {
    if (job?.cancelled) throw new Cancelled()
  }
  const said = (await tok.run({ wav24: new ort.Tensor('float32', wav24, [1, wav24.length]) })).tokens.data
  lap('tokens')
  check()
  const T = said.length + cfg.silenceTokens
  // On the GPU every piece is padded with silence to one length: DirectML runs
  // fast only for the length its session first saw (the golden test's), and
  // its slow path for any other length costs CPU the listener needs. The
  // padding is cut off again below. The CPU decodes the exact length.
  const N = v3.device !== 'cpu' && cfg.fixedTokens && T <= cfg.fixedTokens ? cfg.fixedTokens : T
  const tokens = new BigInt64Array(N)
  tokens.set(said)
  tokens.fill(BigInt(cfg.silenceToken), said.length)
  const frames = cfg.melPerToken * (cfg.promptTokens + N)
  const mel = (await flow.run({ tokens: new ort.Tensor('int64', tokens, [1, N]), noise: new ort.Tensor('float32', randn(80 * frames), [1, 80, frames]) })).mel
  lap('flow')
  check()
  const M = mel.dims[2]
  const L = M * cfg.samplesPerMel
  const phase = new Float32Array(cfg.harmonics).map(() => (Math.random() * 2 - 1) * Math.PI)
  const wav = (await hift.run({ mel, phase: new ort.Tensor('float32', phase, [1, cfg.harmonics, 1]), sine_noise: new ort.Tensor('float32', randn((cfg.harmonics + 1) * L), [1, cfg.harmonics + 1, L]) })).wav
  lap('hift')
  check()
  return finish(N === T ? wav.data : wav.data.subarray(0, cfg.melPerToken * T * cfg.samplesPerMel), cfg)
}

// ---------------------------------------------------------------------------
// The process
// ---------------------------------------------------------------------------

async function load() {
  if (tts || loading) return
  loading = true
  const t0 = performance.now()
  try {
    const { env, StyleTextToSpeech2Model, AutoTokenizer } = require('@huggingface/transformers')
    const { KokoroTTS } = require('kokoro-js')
    env.allowRemoteModels = false
    env.allowLocalModels = true
    env.useFSCache = false
    env.localModelPath = path.join(arg('voice-dir'), 'model')
    // As KokoroTTS.from_pretrained does, but with the lean session options it does not pass on.
    const [model, tokenizer] = await Promise.all([
      StyleTextToSpeech2Model.from_pretrained('kokoro', { dtype: 'fp32', device: 'cpu', session_options: LEAN }),
      AutoTokenizer.from_pretrained('kokoro'),
    ])
    const k = new KokoroTTS(model, tokenizer)
    v3 = await loadDecoder(path.join(arg('voice-dir'), 'voice3b'))
    tts = k
    // Runs the whole voice once, so the first real sentence is not also the one
    // that pays for setting up the runtime's memory.
    const warmup = await tts.generate('Ready.', { voice: VOICE, speed: DEFAULT_SPEED })
    await revoice(warmup.audio)
    post({ type: 'ready', loadMs: Math.round(performance.now() - t0), device: v3.device, tried: v3.tried })
    void read()
  } catch (err) {
    tts = null
    post({ type: 'load-failed', message: String(err?.message ?? err).slice(0, 300) })
  } finally {
    loading = false
  }
}

const failure = (err) => String(err?.message ?? err).slice(0, 300)

/** Stage one: Kokoro reads the pieces in order, a little ahead of the decoder. */
async function read() {
  if (reading || !tts) return
  while (queue.length && !ready.length && !decoding) {
    const job = queue.shift()
    reading = job
    const t0 = performance.now()
    try {
      const out = await tts.generate(job.text, { voice: VOICE, speed: job.speed })
      if (job.cancelled) post({ type: 'cancelled', id: job.id })
      else if (!out.audio.length || out.audio.some((v) => !Number.isFinite(v))) post({ type: 'failed', id: job.id, message: 'the model returned unusable audio' })
      else {
        /** How long each stage took, for the timing record. Numbers only. */
        ready.push({ job, audio: out.audio, t0, stages: { queued: Math.round(t0 - job.at), kokoro: Math.round(performance.now() - t0) } })
        void decode()
      }
    } catch (err) {
      post(job.cancelled ? { type: 'cancelled', id: job.id } : { type: 'failed', id: job.id, message: failure(err) })
    }
    reading = null
  }
}

/** Stage two: the decoder re-voices them, one at a time, in the same order. */
async function decode() {
  if (decoding) return
  while (ready.length) {
    const { job, audio, t0, stages } = ready.shift()
    decoding = job
    try {
      const samples = await revoice(audio, stages, job)
      const ms = Math.round(performance.now() - t0)
      if (job.cancelled) post({ type: 'cancelled', id: job.id })
      else if (!samples || !samples.length || samples.some((v) => !Number.isFinite(v))) post({ type: 'failed', id: job.id, message: 'the decoder returned unusable audio' })
      else post({ type: 'audio', id: job.id, samples, ms, stages })
    } catch (err) {
      post(err instanceof Cancelled || job.cancelled ? { type: 'cancelled', id: job.id } : { type: 'failed', id: job.id, message: failure(err) })
    }
    decoding = null
    void read()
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
    const speed = Number.isFinite(m.speed) ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, m.speed)) : DEFAULT_SPEED
    queue.push({ id: m.id, text: m.text, speed, cancelled: false, at: performance.now() })
    void read()
  } else if (m?.type === 'cancel') {
    const all = m.id === undefined
    const hit = (job) => all || job.id === m.id
    for (let i = queue.length - 1; i >= 0; i--) {
      if (hit(queue[i])) post({ type: 'cancelled', id: queue.splice(i, 1)[0].id })
    }
    for (let i = ready.length - 1; i >= 0; i--) {
      if (hit(ready[i].job)) post({ type: 'cancelled', id: ready.splice(i, 1)[0].job.id })
    }
    // Already being read or decoded: stopped at the next stage boundary.
    for (const job of [reading, decoding]) if (job && hit(job)) job.cancelled = true
    void read()
  }
})
