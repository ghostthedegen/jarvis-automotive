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

import { cpSync, existsSync, mkdirSync } from 'node:fs'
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) vendorWasm()
