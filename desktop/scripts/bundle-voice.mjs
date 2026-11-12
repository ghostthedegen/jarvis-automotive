/**
 * Everything JARVIS's voice needs, assembled for packaging:
 *
 *   desktop/lib/voice-engine.cjs   the engine, bundled (inside the asar)
 *   desktop/voices/bm_george.bin   the one speaker (inside the asar)
 *   desktop/voice-build/           the model and native runtime (resources\voice)
 *
 * The model is pinned to one revision and to the SHA-256 of every file, and a
 * file that does not match is refused. Run by pack.mjs; all of it is build
 * output and stays out of git.
 *
 *   node desktop/scripts/bundle-voice.mjs
 */

import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const REV = '1939ad2a8e416c0acfeecc08a694d14ef25f2231'
const BASE = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/${REV}`
const OUT = 'desktop/voice-build'

const MODEL = {
  'config.json': 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f',
  'tokenizer.json': '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34',
  'tokenizer_config.json': 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20',
  'onnx/model.onnx': '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb',
}
const SPEAKER = { 'bm_george.bin': 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc' }

// eSpeak NG, which turns the words into phonemes inside the `phonemizer`
// package, is GPL-3.0. Its licence text goes out with it, pinned the same way.
const ESPEAK = {
  url: 'https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/COPYING',
  sha256: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
}

const sha256File = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

async function fetchVerified(url, file, want) {
  if (existsSync(file) && sha256File(file) === want) return
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const got = createHash('sha256').update(buf).digest('hex')
  if (got !== want) throw new Error(`${url} has SHA-256 ${got}, expected ${want}`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, buf)
  renameSync(`${file}.tmp`, file)
}

function copyRuntime() {
  const from = 'node_modules/onnxruntime-node'
  const to = `${OUT}/ort/onnxruntime-node`
  mkdirSync(`${to}/bin/napi-v3/win32/x64`, { recursive: true })
  copyFileSync(`${from}/package.json`, `${to}/package.json`)
  cpSync(`${from}/dist`, `${to}/dist`, { recursive: true })
  // Windows x64 only, and the CPU provider only: DirectML cannot run this model.
  for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node']) copyFileSync(`${from}/bin/napi-v3/win32/x64/${f}`, `${to}/bin/napi-v3/win32/x64/${f}`)
  const common = `${OUT}/ort/onnxruntime-common`
  mkdirSync(common, { recursive: true })
  copyFileSync('node_modules/onnxruntime-common/package.json', `${common}/package.json`)
  cpSync('node_modules/onnxruntime-common/dist', `${common}/dist`, { recursive: true })
}

function writeNotices() {
  const read = (f) => readFileSync(f, 'utf8')
  const notices = `JARVIS Voice: third-party components

JARVIS's voice runs on this computer only. These components are included.

Kokoro-82M (hexgrad), ONNX export by onnx-community, revision ${REV}
  Model weights and the bm_george speaker. Licence: Apache-2.0 (below).
kokoro-js, @huggingface/transformers. Licence: Apache-2.0 (below).
onnxruntime-node, onnxruntime-common (Microsoft). Licence: MIT.
phonemizer. Licence: Apache-2.0, containing:
eSpeak NG, compiled to WebAssembly, as distributed in the phonemizer 1.2.1 npm
  package (src/espeakng.worker.js and data/espeakng.worker.data in
  https://github.com/xenova/phonemizer.js, commit 6835144b7ee9043129222549c1ed2f6a27216278).
  Licence: GPL-3.0-or-later, full text in licenses/eSpeak-NG-COPYING.
  eSpeak NG source: https://github.com/espeak-ng/espeak-ng
  That repository does not publish the build scripts for this compiled copy.
  Corresponding source for it must be obtained before JARVIS is distributed.

----- Apache License 2.0 -----

${read('node_modules/@huggingface/transformers/LICENSE')}
`
  mkdirSync(`${OUT}/licenses`, { recursive: true })
  writeFileSync(`${OUT}/THIRD-PARTY-NOTICES.txt`, notices)
}

export async function bundleVoice() {
  for (const [name, want] of Object.entries(MODEL)) await fetchVerified(`${BASE}/${name}`, `${OUT}/model/kokoro/${name}`, want)
  // The engine reads its speaker relative to itself: desktop/lib/../voices.
  for (const [name, want] of Object.entries(SPEAKER)) await fetchVerified(`${BASE}/voices/${name}`, `desktop/voices/${name}`, want)
  await fetchVerified(ESPEAK.url, `${OUT}/licenses/eSpeak-NG-COPYING`, ESPEAK.sha256)
  copyRuntime()
  writeNotices()
  await build({
    entryPoints: ['desktop/voice-engine/engine.cjs'],
    outfile: 'desktop/lib/voice-engine.cjs',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    legalComments: 'eof',
    logLevel: 'warning',
    alias: { 'onnxruntime-node': resolve('desktop/voice-engine/onnxruntime-shim.cjs'), sharp: resolve('desktop/voice-engine/empty.cjs') },
    banner: { js: '/* Generated by desktop/scripts/bundle-voice.mjs from desktop/voice-engine/. Do not edit. */' },
  })
  return OUT
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(`voice assembled in ${await bundleVoice()}`)
}
