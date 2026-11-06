/**
 * Put the WebAssembly runtimes where the page can actually load them.
 *
 * Hand tracking (MediaPipe) and on-device transcription (ONNX Runtime, behind
 * transformers.js) both need a WASM runtime, and the usual recipe fetches it
 * from a CDN. That fails here twice over. The page's CSP names no CDN in
 * `script-src`, and each runtime arrives as a script — so it is blocked, and
 * the failure surfaces as the feature simply never starting. And a CDN import
 * is a live supply-chain dependency: executable code, re-resolved on every
 * load, that we do not control and cannot pin against being changed under us.
 *
 * Copying them out of node_modules solves both. They are served from our own
 * origin, so `'self'` covers them; and they are the exact bytes of the versions
 * in the lockfile. They stay out of git — tens of megabytes of build output do
 * not belong in a repository — and are re-copied whenever missing, which costs
 * nothing after the first run. Run before `vite build` as well as `npm start`,
 * or the desktop build ships without them.
 *
 * Usable both as a module (`npm start` imports it) and as a script
 * (`node scripts/vendor.mjs`).
 */

import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const RUNTIMES = [
  {
    what: 'the hand-tracking runtime',
    from: 'node_modules/@mediapipe/tasks-vision/wasm',
    to: 'public/mediapipe',
    marker: 'vision_wasm_internal.wasm',
  },
  {
    // From transformers.js's own dist rather than the top-level
    // onnxruntime-web, because transformers pins a specific build and loads
    // these two files by name; a mismatched pair fails at session creation.
    what: 'the on-device speech runtime',
    from: 'node_modules/@huggingface/transformers/dist',
    to: 'public/ort',
    files: ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'],
    marker: 'ort-wasm-simd-threaded.jsep.wasm',
  },
  {
    // Receipt OCR (src/lib/garage/extract.ts). The worker, the LSTM-only
    // cores it chooses between by CPU feature, and English — all from our own
    // origin, so a receipt is read on this computer and no CDN is ever asked.
    what: 'the receipt text-recognition worker',
    from: 'node_modules/tesseract.js/dist',
    to: 'public/tesseract',
    files: ['worker.min.js'],
    marker: 'worker.min.js',
  },
  {
    what: 'the receipt text-recognition runtime',
    from: 'node_modules/tesseract.js-core',
    to: 'public/tesseract/core',
    files: ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js'],
    marker: 'tesseract-core-simd-lstm.wasm.js',
  },
  {
    what: 'the receipt text-recognition language data',
    from: 'node_modules/@tesseract.js-data/eng/4.0.0_best_int',
    to: 'public/tesseract/lang',
    files: ['eng.traineddata.gz'],
    marker: 'eng.traineddata.gz',
  },
]

export function vendorWasm() {
  for (const r of RUNTIMES) {
    if (!existsSync(r.from)) continue // each is optional; carry on without it
    if (existsSync(`${r.to}/${r.marker}`)) continue
    try {
      mkdirSync(r.to, { recursive: true })
      if (r.files) for (const f of r.files) cpSync(`${r.from}/${f}`, `${r.to}/${f}`)
      else cpSync(r.from, r.to, { recursive: true })
      console.log(`  vendored ${r.what} into ${r.to}.`)
    } catch (err) {
      console.warn(`  could not vendor ${r.what}: ${err.message}`)
    }
  }
}

/**
 * The voice-check model (src/lib/speakerWorker.ts): WeSpeaker ResNet34,
 * trained on VoxCeleb (CC BY 4.0). Shipped inside the app and loaded from our
 * own origin, so checking whose voice a segment is never asks the network —
 * and never could send it audio. Pinned to one revision and to the SHA-256 of
 * every file (the model's from Hugging Face's own LFS record); a file that does
 * not match is refused, not used.
 */
const MODEL_REV = '6a61a1833ff2583aabeba044f5c8221f00b67ceb'
const MODEL = {
  what: 'the voice-check model',
  base: `https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/resolve/${MODEL_REV}`,
  to: 'public/models/wespeaker-voxceleb-resnet34-LM',
  files: {
    'config.json': '4a65a1544d2085d7819632f130583d83f6815f49ef6c8ba6c8eb460bd4085041',
    'preprocessor_config.json': 'a81bbded0530b1bf5c3d395d2c5c7c266686e348be5989171290ace960f24ec2',
    'onnx/model.onnx': '3955447b0499dc9e0a4541a895df08b03c69098eba4e56c02b5603e9f7f4fcbb',
  },
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** Fetch the model if it is missing or altered. True when it is in place and verified. */
export async function vendorModels() {
  let fetched = false
  for (const [name, want] of Object.entries(MODEL.files)) {
    const file = `${MODEL.to}/${name}`
    if (existsSync(file) && sha256(readFileSync(file)) === want) continue
    try {
      const res = await fetch(`${MODEL.base}/${name}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      const got = sha256(buf)
      if (got !== want) throw new Error(`${name} has SHA-256 ${got}, expected ${want}`)
      mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true })
      writeFileSync(`${file}.tmp`, buf)
      renameSync(`${file}.tmp`, file)
      fetched = true
    } catch (err) {
      console.warn(`  could not vendor ${MODEL.what} (${name}): ${err.message}`)
      return false
    }
  }
  if (fetched) console.log(`  vendored ${MODEL.what} into ${MODEL.to}.`)
  return true
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  vendorWasm()
  // A build without the model would ship a voice check that can never run.
  if (!(await vendorModels())) process.exit(1)
}
