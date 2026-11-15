'use strict'
/**
 * Integrity check for the bundled Windows Python worker (resources\python-worker).
 *
 * Pure: the file system is injected, nothing is spawned, nothing is deleted.
 * The pin ({ manifestSha256, protocol, pythonVersion }) is compiled into the
 * app at pack time. The manifest it pins lists every file with its SHA-256 and
 * size; the tree on disk must match that list exactly (no extra, no missing,
 * no links). The manifest's own claims are never trusted beyond that: the
 * executable name and argv are constants in the bridge.
 *
 * Residual risk: a swap between verification and spawn is possible, and a
 * same-user attacker who can write the install folder can already run code as
 * that user. This is tamper and corruption evidence, not a sandbox.
 */

const crypto = require('node:crypto')
const nodeFs = require('node:fs')
const nodePath = require('node:path')

const MANIFEST_NAME = 'worker-manifest.json'
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_FILES = 2000
const MAX_DEPTH = 8
const HEX64 = /^[0-9a-f]{64}$/

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const bad = (reason) => ({ ok: false, reason })

/** True for a safe, relative, forward-slash path with no tricks. */
function validManifestKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 240) return false
  if (/[\\:<>"|?*]/.test(key) || [...key].some((c) => c.charCodeAt(0) < 32)) return false // backslash, drive/ADS colon, reserved, controls
  if (key.startsWith('/')) return false
  return key.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..' && !/[. ]$/.test(seg))
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function validManifestEntry(e) {
  return isPlainObject(e) && typeof e.sha256 === 'string' && HEX64.test(e.sha256) && Number.isSafeInteger(e.size) && e.size >= 0
}

/** Returns a reason string, or null when the manifest's file table is sound. */
function checkFileTable(files) {
  if (!isPlainObject(files)) return 'manifest_files'
  const keys = Object.keys(files)
  if (keys.length === 0 || keys.length > MAX_FILES) return 'manifest_files'
  const folded = new Set()
  for (const k of keys) {
    if (!validManifestKey(k) || !validManifestEntry(files[k])) return 'manifest_key'
    const f = k.toLowerCase()
    if (folded.has(f)) return 'manifest_duplicate'
    folded.add(f)
  }
  return keys.includes('python.exe') && !keys.includes(MANIFEST_NAME) ? null : 'manifest_files'
}

/** Sorted-keys JSON with a trailing newline: deterministic bytes. */
function canonicalJson(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort)
    if (!isPlainObject(v)) return v
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]))
  }
  return `${JSON.stringify(sort(value), null, 2)}\n`
}

/** Deterministic manifest: files is [{ path, sha256, size }] in any order; extra adds top-level fields (profile, excluded, ...). */
function buildManifest({ files, protocol, pkg, sourceRevision, python, tool, extra }) {
  const table = {}
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) table[f.path] = { sha256: f.sha256, size: f.size }
  return { ...(extra ?? {}), schema: 1, protocol, package: pkg, sourceRevision, python, tool, files: table }
}

/* ---- tree walk (lstat only, never follows links) ---- */

function walk(fs, p, root, dir, depth, out) {
  if (depth > MAX_DEPTH) return 'tree_depth'
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 'tree_unreadable'
  }
  for (const name of names) {
    const full = p.join(dir, name)
    const rel = p.relative(root, full).split(p.sep).join('/')
    let st
    try {
      st = fs.lstatSync(full)
    } catch {
      return 'tree_unreadable'
    }
    if (st.isSymbolicLink()) return 'tree_link'
    let err = null
    if (st.isDirectory()) err = walk(fs, p, root, full, depth + 1, out)
    else if (st.isFile()) out.set(rel, { full, size: st.size })
    else return 'tree_special'
    if (err) return err
    if (out.size > MAX_FILES) return 'tree_size'
  }
  return null
}

function sameSet(found, files) {
  const names = [...found.keys()].filter((k) => k !== MANIFEST_NAME)
  const want = Object.keys(files)
  return names.length === want.length && names.every((k) => Object.prototype.hasOwnProperty.call(files, k))
}

/* ---- path containment ---- */

const stripLong = (s) => String(s).replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')

function canonicalRoots(fs, p, root, resourcesPath) {
  try {
    const win = p === nodePath.win32
    const fold = (s) => (win ? s.toLowerCase() : s)
    const res = stripLong(fs.realpathSync(resourcesPath))
    const real = stripLong(fs.realpathSync(root))
    const rel = p.relative(fold(res), fold(real))
    if (!rel || rel.startsWith('..') || p.isAbsolute(rel)) return null
    return real
  } catch {
    return null
  }
}

function readManifest(fs, p, real, pin) {
  const file = p.join(real, MANIFEST_NAME)
  let st
  try {
    st = fs.lstatSync(file)
  } catch {
    return bad('manifest_missing')
  }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_MANIFEST_BYTES) return bad('manifest_invalid')
  let raw
  try {
    raw = fs.readFileSync(file)
  } catch {
    return bad('manifest_missing')
  }
  if (raw.length > MAX_MANIFEST_BYTES) return bad('manifest_invalid')
  if (sha256Hex(raw) !== pin.manifestSha256) return bad('manifest_hash')
  try {
    return { ok: true, manifest: JSON.parse(raw.toString('utf8')) }
  } catch {
    return bad('manifest_invalid')
  }
}

function checkManifestClaims(m, pin, expectedProtocol) {
  if (!isPlainObject(m) || m.schema !== 1) return 'manifest_schema'
  if (m.protocol !== expectedProtocol || pin.protocol !== expectedProtocol) return 'protocol'
  if (!isPlainObject(m.python) || m.python.version !== pin.pythonVersion) return 'python_version'
  if (!isPlainObject(m.package) || typeof m.package.version !== 'string' || !m.package.version) return 'manifest_package'
  return checkFileTable(m.files)
}

function checkPin(pin, expectedProtocol) {
  const ok = isPlainObject(pin) && typeof pin.manifestSha256 === 'string' && HEX64.test(pin.manifestSha256)
  return ok && typeof pin.pythonVersion === 'string' && pin.pythonVersion !== '' && pin.protocol === expectedProtocol
}

function hashFiles(fs, found, files) {
  for (const [k, e] of Object.entries(files)) if (found.get(k).size !== e.size) return `size:${k}`
  for (const [k, e] of Object.entries(files)) {
    try {
      if (sha256Hex(fs.readFileSync(found.get(k).full)) !== e.sha256) return `hash:${k}`
    } catch {
      return `unreadable:${k}`
    }
  }
  return null
}

/**
 * @returns {{ok:true, root:string, manifest:object}|{ok:false, reason:string}}
 * Reasons never include file contents; file-specific reasons carry the manifest key only.
 */
function verifyWorker({ root, resourcesPath, pin, expectedProtocol, fs = nodeFs, pathImpl = nodePath } = {}) {
  if (typeof root !== 'string' || typeof resourcesPath !== 'string') return bad('paths')
  if (!checkPin(pin, expectedProtocol)) return bad('pin')
  const real = canonicalRoots(fs, pathImpl, root, resourcesPath)
  if (!real) return bad('root_outside_resources')
  const got = readManifest(fs, pathImpl, real, pin)
  if (!got.ok) return got
  const claim = checkManifestClaims(got.manifest, pin, expectedProtocol)
  if (claim) return bad(claim)
  const found = new Map()
  const walkErr = walk(fs, pathImpl, real, real, 0, found)
  if (walkErr) return bad(walkErr)
  if (!sameSet(found, got.manifest.files)) return bad('file_set')
  const mismatch = hashFiles(fs, found, got.manifest.files)
  return mismatch ? bad(mismatch) : { ok: true, root: real, manifest: got.manifest }
}

module.exports = { verifyWorker, validManifestKey, buildManifest, canonicalJson, sha256Hex, MANIFEST_NAME, MAX_MANIFEST_BYTES }
