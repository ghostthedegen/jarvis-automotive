/**
 * The bundled Windows Python worker, assembled for packaging:
 *
 *   desktop/python-worker-build/   resources\python-worker
 *     python.exe, python312.dll, ...          members of the official CPython
 *                                             embeddable, byte for byte (per profile)
 *     python312._pth                          ours: python312.zip / . / app, no site
 *     app/jarvis_backend/*.py                 the allowlisted python/src files
 *     LICENSE.txt, THIRD-PARTY-NOTICES.txt
 *     worker-manifest.json                    SHA-256 and size of every other file,
 *                                             the profile and the excluded members
 *
 * The input is the official python-3.12.10-embed-amd64.zip, pinned below by
 * size and SHA-256, both checked BEFORE the archive is parsed (readEmbedZip).
 * It is untrusted data: python-worker-zip.mjs preflights the central directory,
 * inflates with node:zlib under declared-size caps, and nothing in it is run.
 * The script never deletes anything: output that is already there is reused
 * only if it is exactly what this run would write, otherwise it refuses and
 * asks for the folder to be moved aside.
 *
 *   JARVIS_PYTHON_EMBED_ZIP=<path to the zip> node desktop/scripts/bundle-python-worker.mjs
 *   JARVIS_PYTHON_WORKER_PROFILE=minimal|full   (default minimal; EXPERIMENTAL: minimal drops
 *                                                 networking and unneeded native modules)
 *   JARVIS_PYTHON_WORKER_OUT=desktop/python-worker-build[-name]   (default desktop/python-worker-build)
 *
 * SUPPLY CHAIN (manual, one-time; the build adds no network or tool dependency):
 * python.org publishes .asc (OpenPGP, Windows binaries by Steve Dower, key
 * 7ED10B6531D7C8E1BC296021FC624643487034E5), .sig + .crt + .sigstore (Sigstore,
 * 3.12 release manager thomas@python.org, issuer https://accounts.google.com) and
 * .spdx.json next to the zip. The pin below is what protects the build; see
 * desktop/python-worker-notices/SIGNATURE-VERIFICATION.txt for what was checked.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkMemberName, classifyMembers, extractMembers, preflightZip, PROFILES } from './python-worker-zip.mjs'

const require = createRequire(import.meta.url)
const { verifyWorker, validManifestKey, buildManifest, canonicalJson, sha256Hex, MANIFEST_NAME } = require('../lib/worker-integrity.cjs')

export { checkMemberName }
export const PYTHON_VERSION = '3.12.10'
export const EMBED_URL = 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip'
export const EMBED_SHA256 = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'
export const EMBED_SIZE = 11133606
export const PTH_NAME = 'python312._pth'
export const PTH_CONTENT = 'python312.zip\n.\napp\n'
export const DEFAULT_PROFILE = 'minimal'
export const DEFAULT_WORKER_OUT = 'desktop/python-worker-build'

/** Package-relative (to python/src) files that make up the worker. Nothing else is ever copied. */
export const WORKER_SOURCE_ALLOWLIST = Object.freeze([
  'jarvis_backend/__init__.py',
  'jarvis_backend/__main__.py',
  'jarvis_backend/diagnostics.py',
  'jarvis_backend/models.py',
  'jarvis_backend/protocol.py',
  'jarvis_backend/service.py',
])

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MAX_SOURCE_DEPTH = 6

const moveAside = (out) => new Error(`${out} exists but is not what this build would write: move it aside and run again (this script never deletes)`)

/** JARVIS_PYTHON_WORKER_PROFILE: minimal (default) or full. */
export function resolveProfile(env = process.env) {
  const v = env.JARVIS_PYTHON_WORKER_PROFILE
  if (v === undefined || v === '') return DEFAULT_PROFILE
  if (!PROFILES.includes(v)) throw new Error(`JARVIS_PYTHON_WORKER_PROFILE must be ${PROFILES.join(' or ')}, got ${JSON.stringify(v)}`)
  return v
}

/** JARVIS_PYTHON_WORKER_OUT: desktop/python-worker-build[-suffix], a relative folder directly inside desktop/. */
export function resolveWorkerOut(env = process.env) {
  const v = env.JARVIS_PYTHON_WORKER_OUT
  if (v === undefined || v === '') return DEFAULT_WORKER_OUT
  if (!/^desktop\/python-worker-build[A-Za-z0-9._-]{0,48}$/.test(v) || /\.\.|[. ]$/.test(v)) {
    throw new Error(`JARVIS_PYTHON_WORKER_OUT must look like desktop/python-worker-build-name (a folder directly inside desktop/), got ${JSON.stringify(v)}`)
  }
  return v
}

/** The bridge's expected protocol: the one number the packaged worker must speak. */
export const bridgeProtocol = () => require('../lib/python-backend.cjs').EXPECTED_PROTOCOL

/** Refuses a worker whose PROTOCOL_VERSION differs from the bridge's EXPECTED_PROTOCOL. */
export function assertProtocolMatch(workerProtocol, expected = bridgeProtocol()) {
  if (workerProtocol !== expected) {
    throw new Error(`worker protocol ${workerProtocol} (service.py PROTOCOL_VERSION) does not match the bridge's EXPECTED_PROTOCOL ${expected}: refusing to package`)
  }
}

/** Reads PROTOCOL_VERSION from service.py text. */
export const parseProtocol = (serviceText) => Number(readConstant(serviceText, /^PROTOCOL_VERSION\s*=\s*(\d+)\s*$/m, 'PROTOCOL_VERSION'))

const READ_OPS = { openSync, fstatSync, readSync, closeSync }

/**
 * Reads a regular file of exactly `size` bytes. The size is checked on the OPEN descriptor
 * (fstat) BEFORE anything is read, so an oversized file is never pulled into memory.
 * A file that shrinks while being read is refused.
 */
export function readSizedFile(path, size, ops = READ_OPS) {
  const fd = ops.openSync(path, 'r')
  try {
    const st = ops.fstatSync(fd)
    if (!st.isFile()) throw new Error(`${path} is not a regular file`)
    if (Number(st.size) !== size) throw new Error(`embeddable zip is ${st.size} bytes, expected ${size}`)
    const buf = Buffer.alloc(size)
    for (let got = 0; got < size; ) {
      const n = ops.readSync(fd, buf, got, size - got, got)
      if (n === 0) throw new Error(`${path} changed while being read`)
      got += n
    }
    return buf
  } finally {
    ops.closeSync(fd)
  }
}

async function readEmbedZip(zipPath) {
  if (!zipPath) throw new Error('set JARVIS_PYTHON_EMBED_ZIP to python-3.12.10-embed-amd64.zip (' + EMBED_URL + ')')
  // Size (fstat, before reading) then SHA-256: nothing below parses a byte of an archive that is not exactly the pinned one.
  const raw = readSizedFile(zipPath, EMBED_SIZE)
  const got = sha256Hex(raw)
  if (got !== EMBED_SHA256) throw new Error(`embeddable zip has SHA-256 ${got}, expected ${EMBED_SHA256}`)
  const pre = preflightZip(raw)
  const members = extractMembers(raw, pre)
  for (const [name, buf] of members) console.log(`  member ${name} ${buf.length} bytes`)
  return members
}

const SOURCE_ENTRY_RE = /^[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*\.py$/

function checkAllowlist(allowlist) {
  for (const rel of allowlist) {
    if (!validManifestKey(rel) || !rel.startsWith('jarvis_backend/') || !SOURCE_ENTRY_RE.test(rel)) throw new Error(`bad source allowlist entry ${JSON.stringify(rel)}`)
  }
}

function listSource(dir, rel, depth, out) {
  if (depth > MAX_SOURCE_DEPTH) throw new Error(`python/src/${rel} is nested too deeply`)
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = `${rel}/${e.name}`
    if (e.isSymbolicLink()) throw new Error(`python/src/${r} is a link: refusing`)
    if (e.isDirectory()) {
      out.push({ rel: r, dir: true })
      listSource(join(dir, e.name), r, depth + 1, out)
    } else if (e.isFile()) out.push({ rel: r, dir: false })
    else throw new Error(`python/src/${r} is not a regular file or folder: refusing`)
  }
  return out
}

/** Refuses a symlink (or anything but a real directory); an lstat failure is refused too. */
function assertRealDirectory(dir) {
  let st
  try {
    st = lstatSync(dir)
  } catch (e) {
    throw new Error(`${dir} must be a real directory: ${e.code ?? 'cannot be inspected'}`)
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} must be a real directory (not a link)`)
}

/** Reads exactly the allowlisted files of python/src; any missing or unexpected entry refuses. @returns {Map<string, Buffer>} keyed app/<package path> */
export function backendSources(srcDir, allowlist = WORKER_SOURCE_ALLOWLIST) {
  checkAllowlist(allowlist)
  for (const d of [srcDir, join(srcDir, 'jarvis_backend')]) assertRealDirectory(d)
  const allowed = new Set(allowlist)
  const parents = new Set(allowlist.flatMap((a) => a.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'))))
  for (const e of listSource(join(srcDir, 'jarvis_backend'), 'jarvis_backend', 0, [])) {
    if (e.rel.split('/').includes('__pycache__') || e.rel.endsWith('.pyc')) {
      throw new Error(`python/src/${e.rel}: compiled Python files are never packaged: move python/src/jarvis_backend/__pycache__ aside and run again (this script never deletes)`)
    }
    if (e.dir ? !parents.has(e.rel) : !allowed.has(e.rel)) throw new Error(`python/src/${e.rel} is not in the worker source allowlist: remove or move it aside, or add it to WORKER_SOURCE_ALLOWLIST on purpose`)
  }
  const out = new Map()
  for (const rel of allowlist) {
    const full = join(srcDir, ...rel.split('/'))
    if (!existsSync(full) || !lstatSync(full).isFile()) throw new Error(`python/src/${rel} is missing (it is in the worker source allowlist)`)
    out.set(`app/${rel}`, readFileSync(full))
  }
  return out
}

function readConstant(text, re, what) {
  const m = re.exec(text)
  if (!m) throw new Error(`could not read ${what} from the backend source`)
  return m[1]
}

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()

function sourceRevision(sources) {
  const fingerprint = createHash('sha256')
  for (const [k, v] of sources) fingerprint.update(`${k}\0${sha256Hex(v)}\n`)
  let commit = 'unknown'
  let dirty = true
  try {
    commit = git(['rev-parse', 'HEAD'])
    dirty = git(['status', '--porcelain', '--', 'python/src']).length > 0
  } catch {
    /* not a git checkout: the fingerprint still identifies the source */
  }
  return { commit, dirty, fingerprint: fingerprint.digest('hex') }
}

function assemble(zipMembers, classes, sources, notices) {
  const files = new Map()
  for (const n of classes.ship) files.set(n, zipMembers.get(n))
  files.set(PTH_NAME, Buffer.from(PTH_CONTENT, 'utf8'))
  for (const [k, v] of sources) files.set(k, v)
  files.set('THIRD-PARTY-NOTICES.txt', notices)
  for (const need of ['python.exe', 'python312.dll', 'python312.zip', 'LICENSE.txt']) {
    if (!files.has(need)) throw new Error(`embeddable zip has no ${need}`)
  }
  return files
}

function manifestFor(files, sources, classes, profile) {
  const init = sources.get('app/jarvis_backend/__init__.py').toString('utf8')
  const protocol = parseProtocol(sources.get('app/jarvis_backend/service.py').toString('utf8'))
  const version = readConstant(init, /^__version__\s*=\s*"([0-9][0-9A-Za-z.+-]*)"/m, '__version__')
  const list = [...files].map(([path, buf]) => ({ path, sha256: sha256Hex(buf), size: buf.length }))
  return buildManifest({
    files: list,
    protocol,
    pkg: { name: 'jarvis_backend', version },
    sourceRevision: sourceRevision(sources),
    python: { version: PYTHON_VERSION, distribution: 'python-embed-amd64', zipSha256: EMBED_SHA256, url: EMBED_URL },
    tool: {
      name: 'none (official embeddable zip, members copied byte for byte; only python312._pth is ours)',
      builder: 'bundle-python-worker.mjs',
      nodeVersion: process.version,
      zipReader: 'node:zlib with declared-size caps (python-worker-zip.mjs)',
    },
    extra: { profile, excluded: classes.exclude, replaced: classes.replaced },
  })
}

function writeAll(out, files, manifestBytes) {
  for (const [rel, buf] of files) {
    const to = join(out, ...rel.split('/'))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, buf, { flag: 'wx' })
  }
  writeFileSync(join(out, MANIFEST_NAME), manifestBytes, { flag: 'wx' })
}

const isDirectory = (p) => {
  try {
    return lstatSync(p).isDirectory()
  } catch {
    return false
  }
}

function reverify(out, pin, expectedProtocol) {
  return verifyWorker({ root: out, resourcesPath: dirname(out), pin, expectedProtocol }).ok
}

/** Text of a pin module for tooling and tests; the app no longer packages or loads one (the pin travels in package.json). */
export const renderPin = (r) =>
  `'use strict'\n// Generated by desktop/scripts/pack.mjs. Do not edit, do not commit.\nmodule.exports = ${JSON.stringify(
    { manifestSha256: r.manifestSha256, protocol: r.protocol, pythonVersion: r.pythonVersion },
    null,
    2,
  )}\n`

export async function bundlePythonWorker({
  zipPath = process.env.JARVIS_PYTHON_EMBED_ZIP,
  out = join(ROOT, ...resolveWorkerOut().split('/')),
  srcDir = join(ROOT, 'python', 'src'),
  noticesFile = join(ROOT, 'desktop', 'python-worker-notices', 'THIRD-PARTY-NOTICES.txt'),
  profile = resolveProfile(),
  expectedProtocol = bridgeProtocol(),
  allowlist = WORKER_SOURCE_ALLOWLIST,
} = {}) {
  out = resolve(out)
  // Cheap refusals first, before the archive is read or anything is written.
  const sources = backendSources(srcDir, allowlist)
  assertProtocolMatch(parseProtocol(sources.get('app/jarvis_backend/service.py').toString('utf8')), expectedProtocol)
  console.log(`python worker: reading ${PYTHON_VERSION} embeddable (SHA-256 checked first), profile ${profile}`)
  const members = await readEmbedZip(zipPath)
  const classes = classifyMembers([...members.keys()], profile)
  console.log(`python worker: ${classes.ship.length} members shipped, ${classes.exclude.length} excluded, ${classes.replaced.length} replaced`)
  const files = assemble(members, classes, sources, readFileSync(noticesFile))
  const manifest = manifestFor(files, sources, classes, profile)
  const manifestBytes = Buffer.from(canonicalJson(manifest), 'utf8')
  const pin = { manifestSha256: sha256Hex(manifestBytes), protocol: manifest.protocol, pythonVersion: PYTHON_VERSION }
  if (existsSync(out)) {
    if (!isDirectory(out) || !reverify(out, pin, expectedProtocol)) throw moveAside(out)
    console.log('python worker: existing build re-verified, reused')
  } else {
    writeAll(out, files, manifestBytes)
    if (!reverify(out, pin, expectedProtocol)) throw new Error('python worker: fresh build failed its own verification')
  }
  const totalSize = [...files.values()].reduce((n, b) => n + b.length, 0) + manifestBytes.length
  return {
    out, ...pin, profile, excluded: classes.exclude, shipped: [...files.keys()].sort(), fileCount: files.size + 1, totalSize,
    packageVersion: manifest.package.version, members: [...members.keys()],
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const r = await bundlePythonWorker()
  console.log(`python worker (${r.profile}) assembled in ${r.out}: ${r.fileCount} files, ${r.totalSize} bytes, manifest SHA-256 ${r.manifestSha256}`)
}
