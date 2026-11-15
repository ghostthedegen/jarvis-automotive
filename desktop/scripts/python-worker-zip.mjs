/**
 * Safe reader for the pinned CPython embeddable zip, plus the SHIP/EXCLUDE
 * classification of its members. The zip is untrusted data (its SHA-256 and
 * size are checked by the caller before anything here runs) and nothing in it
 * is ever executed.
 *
 * preflightZip() parses the End of Central Directory and the central directory
 * itself, before any byte is decompressed, and refuses ZIP64, multi-disk,
 * encrypted, unsupported-method, overlapping, duplicate and oversized entries.
 * extractMembers() then inflates each entry with node:zlib, capped at the
 * declared size, and requires the real size and CRC-32 to equal the declared
 * ones. No dependency: no jszip involved.
 */

import { createRequire } from 'node:module'
import { inflateRawSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const { validManifestKey } = require('../lib/worker-integrity.cjs')

export const LIMITS = { maxEntries: 64, maxEntryBytes: 32 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 }
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_LOCATOR = 0x07064b50
const SIG_CEN = 0x02014b50
const SIG_LOC = 0x04034b50
const EOCD_MIN = 22
const CEN_FIXED = 46
const LOC_FIXED = 30
const SYMLINK_MODE = 0o120000

/** Rejects zip-slip, absolute, backslash, drive and stream names. */
export function checkMemberName(name) {
  const bare = name.endsWith('/') ? name.slice(0, -1) : name
  if (!validManifestKey(bare)) throw new Error(`refusing zip member with unsafe name: ${JSON.stringify(name)}`)
}

const refuse = (msg) => new Error(`embeddable zip refused: ${msg}`)

function findEocd(buf) {
  const lowest = Math.max(0, buf.length - EOCD_MIN - 0xffff)
  for (let i = buf.length - EOCD_MIN; i >= lowest; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD && i + EOCD_MIN + buf.readUInt16LE(i + 20) === buf.length) return i
  }
  throw refuse('no End of Central Directory record')
}

function readEocd(buf, limits) {
  const at = findEocd(buf)
  if (at >= 20 && buf.readUInt32LE(at - 20) === SIG_ZIP64_LOCATOR) throw refuse('ZIP64 is not accepted')
  const disk = buf.readUInt16LE(at + 4)
  const cdDisk = buf.readUInt16LE(at + 6)
  const onDisk = buf.readUInt16LE(at + 8)
  const count = buf.readUInt16LE(at + 10)
  const cdSize = buf.readUInt32LE(at + 12)
  const cdOffset = buf.readUInt32LE(at + 16)
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw refuse('multi-disk archives are not accepted')
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw refuse('ZIP64 marker in the End of Central Directory')
  if (count === 0 || count > limits.maxEntries) throw refuse(`${count} entries, limit ${limits.maxEntries}`)
  if (cdOffset + cdSize !== at) throw refuse('central directory does not end where the End of Central Directory begins')
  return { count, cdOffset, cdSize }
}

function readCentralEntry(buf, off, end) {
  if (off + CEN_FIXED > end || buf.readUInt32LE(off) !== SIG_CEN) throw refuse('bad central directory entry')
  const nameLen = buf.readUInt16LE(off + 28)
  const extraLen = buf.readUInt16LE(off + 30)
  const commentLen = buf.readUInt16LE(off + 32)
  const next = off + CEN_FIXED + nameLen + extraLen + commentLen
  if (next > end) throw refuse('central directory entry runs past the directory')
  const nameBytes = buf.subarray(off + CEN_FIXED, off + CEN_FIXED + nameLen)
  if (nameBytes.some((b) => b < 0x20 || b > 0x7e)) throw refuse('member name is not printable ASCII')
  return {
    next,
    entry: {
      name: nameBytes.toString('latin1'),
      flags: buf.readUInt16LE(off + 8),
      method: buf.readUInt16LE(off + 10),
      crc: buf.readUInt32LE(off + 16),
      csize: buf.readUInt32LE(off + 20),
      usize: buf.readUInt32LE(off + 24),
      disk: buf.readUInt16LE(off + 34),
      mode: buf.readUInt32LE(off + 38) >>> 16,
      madeBy: buf.readUInt16LE(off + 4) >> 8,
      offset: buf.readUInt32LE(off + 42),
    },
  }
}

function checkEntryFields(e) {
  if (e.flags & 0x0001 || e.flags & 0x0040 || e.flags & 0x2000) throw refuse(`${e.name}: encrypted`)
  if (e.method !== 0 && e.method !== 8) throw refuse(`${e.name}: unsupported method ${e.method} (only stored and deflate)`)
  if (e.disk !== 0) throw refuse(`${e.name}: multi-disk`)
  if (e.csize === 0xffffffff || e.usize === 0xffffffff || e.offset === 0xffffffff) throw refuse(`${e.name}: ZIP64 marker`)
  if (e.method === 0 && e.csize !== e.usize) throw refuse(`${e.name}: stored entry with different sizes`)
  if (e.madeBy === 3 && (e.mode & 0o170000) === SYMLINK_MODE) throw refuse(`${e.name}: is a link`)
  checkMemberName(e.name)
  if (e.name.endsWith('/') && (e.usize !== 0 || e.csize > 2)) throw refuse(`${e.name}: directory with data`)
}

function checkLocalHeader(buf, e, cdOffset) {
  const o = e.offset
  if (o + LOC_FIXED > cdOffset || buf.readUInt32LE(o) !== SIG_LOC) throw refuse(`${e.name}: bad local header`)
  const flags = buf.readUInt16LE(o + 6)
  const nameLen = buf.readUInt16LE(o + 26)
  const extraLen = buf.readUInt16LE(o + 28)
  if (buf.readUInt16LE(o + 8) !== e.method) throw refuse(`${e.name}: local and central method differ`)
  if ((flags & 0x0001) !== 0) throw refuse(`${e.name}: encrypted (local header)`)
  if (buf.toString('latin1', o + LOC_FIXED, o + LOC_FIXED + nameLen) !== e.name) throw refuse(`${e.name}: local and central name differ`)
  if ((flags & 0x0008) === 0) {
    const same = buf.readUInt32LE(o + 14) === e.crc && buf.readUInt32LE(o + 18) === e.csize && buf.readUInt32LE(o + 22) === e.usize
    if (!same) throw refuse(`${e.name}: local header and central directory disagree on size or CRC`)
  } else if ((e.flags & 0x0008) === 0) {
    throw refuse(`${e.name}: data descriptor flag set only in the local header`)
  }
  const dataStart = o + LOC_FIXED + nameLen + extraLen
  const dataEnd = dataStart + e.csize
  if (dataEnd > cdOffset) throw refuse(`${e.name}: data runs into the central directory`)
  return { dataStart, dataEnd }
}

function checkNoOverlap(entries) {
  const spans = entries.filter((e) => e.csize > 0).sort((a, b) => a.dataStart - b.dataStart)
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i].dataStart < spans[i - 1].dataEnd) throw refuse(`${spans[i].name}: overlaps ${spans[i - 1].name} (zip-bomb pattern)`)
  }
}

/**
 * Parses and checks the archive structure without decompressing anything.
 * @returns {{entries: Array, totalBytes: number}} entries carry name, method, crc, csize, usize, dataStart, dataEnd
 */
export function preflightZip(buf, limits = LIMITS) {
  const { count, cdOffset, cdSize } = readEocd(buf, limits)
  const entries = []
  const names = new Set()
  const folded = new Set()
  let total = 0
  let off = cdOffset
  for (let i = 0; i < count; i += 1) {
    const got = readCentralEntry(buf, off, cdOffset + cdSize)
    off = got.next
    const e = got.entry
    checkEntryFields(e)
    if (names.has(e.name) || folded.has(e.name.toLowerCase())) throw refuse(`duplicate member ${e.name}`)
    names.add(e.name)
    folded.add(e.name.toLowerCase())
    if (e.usize > limits.maxEntryBytes) throw refuse(`${e.name}: declares ${e.usize} bytes, per-entry cap ${limits.maxEntryBytes}`)
    total += e.usize
    if (total > limits.maxTotalBytes) throw refuse(`declared total exceeds ${limits.maxTotalBytes} bytes`)
    entries.push({ ...e, ...checkLocalHeader(buf, e, cdOffset) })
  }
  if (off !== cdOffset + cdSize) throw refuse('trailing bytes in the central directory')
  checkNoOverlap(entries)
  return { entries, totalBytes: total }
}

let crcTable = null
export function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256).map((_, n) => {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      return c >>> 0
    })
  }
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function inflateEntry(buf, e) {
  const raw = buf.subarray(e.dataStart, e.dataEnd)
  if (e.method === 0) return Buffer.from(raw)
  try {
    return inflateRawSync(raw, { maxOutputLength: Math.max(e.usize, 1) })
  } catch (err) {
    throw refuse(`${e.name}: inflates beyond its declared ${e.usize} bytes or is corrupt (${err.code ?? err.message})`)
  }
}

/** Inflates every file entry; the real size and CRC-32 must equal the declared ones. @returns {Map<string, Buffer>} */
export function extractMembers(buf, preflight = preflightZip(buf)) {
  const out = new Map()
  for (const e of preflight.entries) {
    if (e.name.endsWith('/')) continue
    const data = inflateEntry(buf, e)
    if (data.length !== e.usize) throw refuse(`${e.name}: inflated to ${data.length} bytes, declared ${e.usize}`)
    if (crc32(data) !== e.crc) throw refuse(`${e.name}: CRC-32 mismatch`)
    out.set(e.name, data)
  }
  return out
}

/* ---- member classification ---- */

export const PROFILES = ['minimal', 'full']
export const REPLACED = 'REPLACED'

// The minimum the worker needs (stdlib-only, run as python.exe -I -B -u -X utf8 -m jarvis_backend).
// python.exe's import table: python312.dll, VCRUNTIME140.dll and system api-ms-win-crt DLLs.
// python312.dll's: VERSION, WS2_32, bcrypt, ADVAPI32, KERNEL32 (system), VCRUNTIME140 and the CRT.
// vcruntime140_1.dll is imported by none of those; it is kept as a precaution (it is what python.org ships next to python312.dll).
// python3.dll is imported by none of them either (only stable-ABI extension modules link it), and no
// extension module ships in the minimal profile, so it is excluded there.
const MINIMAL_SHIP = ['python.exe', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'python312.zip', 'LICENSE.txt']
const KNOWN_EXCLUDED = [
  'python3.dll', 'pythonw.exe', 'python.cat',
  '_socket.pyd', 'select.pyd', '_ssl.pyd', '_overlapped.pyd', '_asyncio.pyd', '_ctypes.pyd', 'libffi-8.dll',
  '_hashlib.pyd', 'libssl-3.dll', 'libcrypto-3.dll', '_multiprocessing.pyd', '_uuid.pyd', '_wmi.pyd',
  'pyexpat.pyd', '_elementtree.pyd', '_sqlite3.pyd', 'sqlite3.dll', '_bz2.pyd', '_lzma.pyd', '_decimal.pyd',
  'unicodedata.pyd', '_queue.pyd', '_zoneinfo.pyd', 'winsound.pyd', '_msi.pyd',
]

/** Every member the pinned 3.12.10 zip contains. Anything else refuses the build. */
export const KNOWN_MEMBERS = Object.freeze([...MINIMAL_SHIP, ...KNOWN_EXCLUDED, 'python312._pth'].sort())

/**
 * @returns {{ship: string[], exclude: string[], replaced: string[]}} each member in exactly one list.
 * python312._pth is replaced by ours in both profiles; the full profile ships every other known member.
 */
export function classifyMembers(names, profile) {
  if (!PROFILES.includes(profile)) throw new Error(`unknown python worker profile ${JSON.stringify(profile)} (minimal or full)`)
  const known = new Set(KNOWN_MEMBERS)
  const unknown = names.filter((n) => !known.has(n))
  if (unknown.length) throw new Error(`embeddable zip has members this build has not classified: ${unknown.join(', ')}`)
  const out = { ship: [], exclude: [], replaced: [] }
  for (const n of [...names].sort()) {
    if (n === 'python312._pth') out.replaced.push(n)
    else if (profile === 'full' || MINIMAL_SHIP.includes(n)) out.ship.push(n)
    else out.exclude.push(n)
  }
  return out
}

export const MINIMAL_SHIP_SET = Object.freeze([...MINIMAL_SHIP].sort())
