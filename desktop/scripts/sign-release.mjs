/**
 * Write the signed update manifest (latest.json) for one installer.
 *
 *   JARVIS_UPDATE_SIGNING_KEY=<PKCS#8 PEM> node desktop/scripts/sign-release.mjs \
 *     --installer=release/JARVIS-Automotive-Setup-0.1.42.exe --version=0.1.42 \
 *     --channel=stable --commit=<40-hex sha> --key-id=<id> --keys=desktop/update-keys.json \
 *     --out=release/latest.json
 *
 * Node built-ins only, so CI runs it in a job that installs no packages: the
 * signing key is never in a process that ran npm install scripts. It refuses
 * to sign with a key whose public half is not in --keys — a manifest the app
 * would reject is caught here, not on a garage PC — and checks its own
 * signature with the app's verifier before writing.
 */

import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

const require = createRequire(import.meta.url)
const { PRODUCT, loadKeys, verifyEnvelope } = require('../lib/updater.cjs')

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (!hit) throw new Error(`--${name}= is required`)
  return hit.slice(name.length + 3)
}

const installer = arg('installer')
const version = arg('version')
const channel = arg('channel')
const commit = arg('commit')
const keyId = arg('key-id')
const keysFile = arg('keys')
const out = arg('out')

const pem = process.env.JARVIS_UPDATE_SIGNING_KEY
if (!pem) throw new Error('JARVIS_UPDATE_SIGNING_KEY is not set')
const privateKey = createPrivateKey(pem)
const x = createPublicKey(privateKey).export({ format: 'jwk' }).x
const published = JSON.parse(readFileSync(keysFile, 'utf8'))
if (published[keyId] !== x) throw new Error(`the signing key is not ${keyId} in ${keysFile}`)

const sha512 = await new Promise((resolve, reject) => {
  const h = createHash('sha512')
  createReadStream(installer)
    .on('error', reject)
    .on('data', (d) => h.update(d))
    .on('end', () => resolve(h.digest('base64')))
})

const manifest = {
  product: PRODUCT,
  channel,
  version,
  commit,
  file: path.basename(installer),
  size: statSync(installer).size,
  sha512,
  releasedAt: new Date().toISOString(),
}
const payload = Buffer.from(JSON.stringify(manifest))
const envelope = { keyId, payload: payload.toString('base64'), sig: sign(null, payload, privateKey).toString('base64') }
const text = JSON.stringify(envelope, null, 2) + '\n'

const check = verifyEnvelope(text, loadKeys(published), { channel })
if (check.error) throw new Error(`self-check failed: ${check.error}`)

writeFileSync(out, text)
console.log(`signed ${manifest.file} ${version} (${channel}, ${commit.slice(0, 12)}) with ${keyId} -> ${out}`)
