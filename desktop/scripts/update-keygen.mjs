/**
 * Make an update signing key pair.
 *
 *   node desktop/scripts/update-keygen.mjs --id=release-2026 --private-out=<path outside the repo>
 *       [--keys=desktop/update-keys.json]
 *
 * The public half is added to --keys (committed; built into every app). The
 * private half is written, owner-read-only, to --private-out, from where it
 * goes into the GitHub Actions secret and then should be moved to offline
 * storage:
 *
 *   gh secret set JARVIS_UPDATE_SIGNING_KEY --env updates < <private-out>
 *
 * Keep both the old and new public keys in update-keys.json while rotating, so
 * installed copies trust releases signed by either. Ids starting with "test-"
 * are refused by stable builds (stamp-build.mjs).
 */

import { generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const opt = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const id = opt('id')
const privateOut = opt('private-out')
const keysFile = opt('keys', 'desktop/update-keys.json')
if (!id || !/^[a-z0-9][a-z0-9-]{2,40}$/.test(id)) throw new Error('--id= is required (lowercase letters, digits, dashes)')
if (!privateOut) throw new Error('--private-out= is required')
if (existsSync(privateOut)) throw new Error(`${privateOut} exists; not overwriting a key`)
if (path.resolve(privateOut).startsWith(path.resolve('.') + path.sep) && !process.argv.includes('--allow-in-repo')) {
  throw new Error('write the private key outside the repository')
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const keys = existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, 'utf8')) : {}
if (keys[id]) throw new Error(`${id} is already in ${keysFile}`)
keys[id] = publicKey.export({ format: 'jwk' }).x
writeFileSync(privateOut, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 })
writeFileSync(keysFile, JSON.stringify(keys, null, 2) + '\n')
console.log(`public key ${id} added to ${keysFile}\nprivate key written to ${privateOut}`)
