/**
 * Everything JARVIS's voice needs, assembled for packaging:
 *
 *   desktop/lib/voice-engine.cjs   the engine, bundled (inside the asar)
 *   desktop/voices/bm_george.bin   the one speaker (inside the asar)
 *   desktop/voice-build/           the model and native runtime (resources\voice)
 *   desktop/voice-build/voice3b/   Voice 3B's decoder, exported to ONNX on this
 *                                  build machine (desktop/voice-3b/README.md)
 *
 * The model is pinned to one revision and to the SHA-256 of every file, and a
 * file that does not match is refused. Run by pack.mjs; all of it is build
 * output and stays out of git.
 *
 *   JARVIS_VOICE3B_DIR=<folder holding the exported files> node desktop/scripts/bundle-voice.mjs
 *
 * Voice 3B's files are not downloaded: they are exported locally from
 * Chatterbox Nano (MIT) by desktop/voice-3b/export_3b.py and make_golden.py,
 * and pinned here by SHA-256 like everything else. Once copied into
 * voice-build they are checked and reused, and the folder is no longer needed.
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

// Voice 3B: Chatterbox Nano's speech tokenizer and S3Gen decoder (meanflow,
// HiFT) with Voice 3's conditioning baked in, plus the fixed inputs and
// answers the engine checks a GPU against before trusting it.
const VOICE3B = {
  'voice3b.json': 'a9dadc3987af2552c2af74115ce5dc9e6b1c9c43e02d098772b9563bd10cb387',
  'tokenizer.onnx': '8218e63160d780156e002fa16f8d4ba60c86dca2ba29cef4466d39f0407261ee',
  'flow.onnx': 'adede0cd237c6a4d00ab55789fd01e48f92c130d4b7ab199aabf1b6dac4185ce',
  'hift.onnx': 'c447037cb77fc4c4897478fd891e7527ae2007fb69b2fc74451f70ff3e8681d4',
  'golden-tokens.bin': '20aae9ca1f0f74cd4a98ff83d88135abe6a930a3fbf6453eeca2ad611ff48355',
  'golden-noise.bin': '22c41f6eb92c657be2cdd8027844de96ff46dd81933acbd3118b2c28b6530bd2',
  'golden-mel.bin': 'f7b36a0220b2964ee8eacf15fe628b18343e19e045ff67d63c3dc69cad58e08f',
  'golden-phase.bin': '8ed17f6289b6449cc2166f3f64feea722aed5222115744fb4b6d92fbf5835eee',
  'golden-sine.bin': '1dda354675d43290c56eba1cdb2842be1bbbc23ee333f58be3d7192e729e9b52',
  'golden-wav.bin': '25eafdf234c1ea654e7c3e05738983b0ea6aa70b864f657787505d3077f43d8d',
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

function copyVoice3b() {
  const src = process.env.JARVIS_VOICE3B_DIR ?? ''
  for (const [name, want] of Object.entries(VOICE3B)) {
    const to = `${OUT}/voice3b/${name}`
    if (existsSync(to) && sha256File(to) === want) continue
    const from = src && resolve(src, name)
    if (!from || !existsSync(from)) throw new Error(`Voice 3B's ${name} is needed: set JARVIS_VOICE3B_DIR to the folder export_3b.py wrote (desktop/voice-3b/README.md)`)
    const got = sha256File(from)
    if (got !== want) throw new Error(`${from} has SHA-256 ${got}, expected ${want}`)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, `${to}.tmp`)
    renameSync(`${to}.tmp`, to)
  }
}

function copyRuntime() {
  const from = 'node_modules/onnxruntime-node'
  const to = `${OUT}/ort/onnxruntime-node`
  mkdirSync(`${to}/bin/napi-v3/win32/x64`, { recursive: true })
  copyFileSync(`${from}/package.json`, `${to}/package.json`)
  cpSync(`${from}/dist`, `${to}/dist`, { recursive: true })
  // Windows x64 only. DirectML runs Voice 3B's decoder on the graphics card;
  // Kokoro stays on the CPU.
  for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node', 'DirectML.dll']) copyFileSync(`${from}/bin/napi-v3/win32/x64/${f}`, `${to}/bin/napi-v3/win32/x64/${f}`)
  const common = `${OUT}/ort/onnxruntime-common`
  mkdirSync(common, { recursive: true })
  copyFileSync('node_modules/onnxruntime-common/package.json', `${common}/package.json`)
  cpSync('node_modules/onnxruntime-common/dist', `${common}/dist`, { recursive: true })
}

/** Licence texts kept in the repository, pinned: a changed or missing one stops the build. */
const LICENSE_FILES = {
  'onnxruntime-LICENSE.txt': '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
  'onnxruntime-ThirdPartyNotices.txt': '8c06e8cff286a4a117b3b246a4c7da68428a144af757823db50e3d6520941ec6',
  'DirectML-LICENSE.txt': 'a05138e3a085ff60a44881eedfa58dccb03ecc1d7b1f6ae888418e8c2fec4b8d',
  'DirectML-ThirdPartyNotices.txt': '2c95795c13ff48a58b6ed916f37901c23d964b5d9d601af422f17ad2172e7950',
  'chatterbox-LICENSE.txt': '4248e910a928849fe5815a0f9236e17fa07768d95b9193212752c464b93d6caa',
}

function writeNotices() {
  const read = (f) => readFileSync(f, 'utf8')
  mkdirSync(`${OUT}/licenses`, { recursive: true })
  for (const [name, want] of Object.entries(LICENSE_FILES)) {
    const from = `desktop/voice-3b/licenses/${name}`
    const got = sha256File(from)
    if (got !== want) throw new Error(`${from} has SHA-256 ${got}, expected ${want}`)
    copyFileSync(from, `${OUT}/licenses/${name}`)
  }
  copyFileSync('node_modules/@huggingface/jinja/LICENSE', `${OUT}/licenses/huggingface-jinja-LICENSE.txt`)
  const notices = `JARVIS Voice: third-party components

JARVIS's voice runs on this computer only. These components are included.
Full licence texts are in the licenses folder beside this file, and below.

Kokoro-82M (hexgrad), ONNX export by onnx-community, revision ${REV}
  Model weights and the bm_george speaker. Licence: Apache-2.0 (below).
kokoro-js, @huggingface/transformers 3.8.1. Licence: Apache-2.0 (below).
  @huggingface/jinja, compiled into transformers. Licence: MIT,
  licenses/huggingface-jinja-LICENSE.txt.
phonemizer 1.2.1. Licence: Apache-2.0 (below), containing:
eSpeak NG, compiled to WebAssembly, as distributed in the phonemizer 1.2.1 npm
  package (src/espeakng.worker.js and data/espeakng.worker.data in
  https://github.com/xenova/phonemizer.js, commit 6835144b7ee9043129222549c1ed2f6a27216278).
  Licence: GPL-3.0-or-later, full text in licenses/eSpeak-NG-COPYING.
  eSpeak NG source: https://github.com/espeak-ng/espeak-ng
  That repository does not publish the build scripts for this compiled copy.
  Corresponding source for it must be obtained before JARVIS is distributed.
ONNX Runtime 1.21.0 (onnxruntime-node, onnxruntime-common, onnxruntime.dll),
  Microsoft. Licence: MIT, licenses/onnxruntime-LICENSE.txt; its third-party
  notices: licenses/onnxruntime-ThirdPartyNotices.txt.
DirectML.dll 1.15.4 (Microsoft), the copy in onnxruntime-node 1.21.0, identical
  to the one in the Microsoft.AI.DirectML 1.15.4 NuGet package. Licence:
  Microsoft Software License Terms for DirectML, licenses/DirectML-LICENSE.txt;
  its third-party notices: licenses/DirectML-ThirdPartyNotices.txt.
Chatterbox Nano (Resemble AI), ResembleAI/chatterbox-nano revision 71ccd1d and
  the chatterbox source at commit ab55923: the S3 speech tokenizer and the
  S3Gen decoder (flow and HiFT), exported to ONNX for Voice 3B. Licence: MIT,
  licenses/chatterbox-LICENSE.txt. The tokenizer's network definition follows
  s3tokenizer 0.3.0 (Apache-2.0, below). Voice 3B's conditioning was made from
  JARVIS's own synthetic voice; no recording of any person is included.

----- Apache License 2.0 -----

${read('node_modules/@huggingface/transformers/LICENSE')}
`
  writeFileSync(`${OUT}/THIRD-PARTY-NOTICES.txt`, notices)
}

export async function bundleVoice() {
  for (const [name, want] of Object.entries(MODEL)) await fetchVerified(`${BASE}/${name}`, `${OUT}/model/kokoro/${name}`, want)
  // The engine reads its speaker relative to itself: desktop/lib/../voices.
  for (const [name, want] of Object.entries(SPEAKER)) await fetchVerified(`${BASE}/voices/${name}`, `desktop/voices/${name}`, want)
  await fetchVerified(ESPEAK.url, `${OUT}/licenses/eSpeak-NG-COPYING`, ESPEAK.sha256)
  copyVoice3b()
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
    // Electron provides this at run time; the engine only uses it to switch its networking off.
    external: ['electron'],
    alias: { 'onnxruntime-node': resolve('desktop/voice-engine/onnxruntime-shim.cjs'), sharp: resolve('desktop/voice-engine/empty.cjs') },
    banner: { js: '/* Generated by desktop/scripts/bundle-voice.mjs from desktop/voice-engine/. Do not edit. */' },
  })
  return OUT
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(`voice assembled in ${await bundleVoice()}`)
}
