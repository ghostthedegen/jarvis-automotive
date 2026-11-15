import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { LIMITS, KNOWN_MEMBERS, MINIMAL_SHIP_SET, classifyMembers, crc32, extractMembers, preflightZip } from './scripts/python-worker-zip.mjs'

/** Builds a small synthetic zip. Per-entry `forge` overrides write lies into the headers. */
function makeZip(entries, { eocd = {}, locator = false, trailing = 0, commentLen = 0 } = {}) {
  const parts = []
  const central = []
  let offset = 0
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '')
    const method = e.method ?? 0
    const body = e.packed ?? (method === 8 ? deflateRawSync(data) : data)
    const f = e.forge ?? {}
    const name = Buffer.from(e.name, 'latin1')
    const crc = f.crc ?? crc32(data)
    const csize = f.csize ?? body.length
    const usize = f.usize ?? data.length
    const flags = f.flags ?? 0
    const loc = Buffer.alloc(30)
    loc.writeUInt32LE(0x04034b50, 0)
    loc.writeUInt16LE(20, 4)
    loc.writeUInt16LE(f.localFlags ?? flags, 6)
    loc.writeUInt16LE(f.localMethod ?? f.method ?? method, 8)
    loc.writeUInt32LE(f.localCrc ?? crc, 14)
    loc.writeUInt32LE(f.localCsize ?? csize, 18)
    loc.writeUInt32LE(f.localUsize ?? usize, 22)
    loc.writeUInt16LE(name.length, 26)
    const at = f.offset ?? offset
    parts.push(loc, name, body)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(f.madeBy ?? 20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(flags, 8)
    cen.writeUInt16LE(f.method ?? method, 10)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(csize, 20)
    cen.writeUInt32LE(usize, 24)
    cen.writeUInt16LE(name.length, 28)
    cen.writeUInt16LE(f.disk ?? 0, 34)
    cen.writeUInt32LE(f.extAttr ?? 0, 38)
    cen.writeUInt32LE(at, 42)
    central.push(cen, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22 + commentLen)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(eocd.disk ?? 0, 4)
  end.writeUInt16LE(eocd.cdDisk ?? 0, 6)
  end.writeUInt16LE(eocd.onDisk ?? entries.length, 8)
  end.writeUInt16LE(eocd.count ?? entries.length, 10)
  end.writeUInt32LE(eocd.cdSize ?? cd.length, 12)
  end.writeUInt32LE(eocd.cdOffset ?? offset, 16)
  end.writeUInt16LE(commentLen, 20)
  const loc64 = locator ? Buffer.concat([Buffer.from([0x50, 0x4b, 0x06, 0x07]), Buffer.alloc(16)]) : Buffer.alloc(0)
  return Buffer.concat([...parts, cd, loc64, end, Buffer.alloc(trailing)])
}

const file = (name, data = 'hello', extra = {}) => ({ name, data, ...extra })
const refused = (buf, re, limits) => assert.throws(() => preflightZip(buf, limits), re)

describe('preflightZip and extractMembers: valid archives', () => {
  test('stored and deflated entries round-trip with exact sizes', () => {
    const big = 'abc'.repeat(5000)
    const zip = makeZip([file('a.txt', 'hello'), file('dir/b.txt', big, { method: 8 }), { name: 'sub/', data: '' }])
    const pre = preflightZip(zip)
    assert.equal(pre.entries.length, 3)
    assert.equal(pre.totalBytes, 5 + big.length)
    const out = extractMembers(zip, pre)
    assert.deepEqual([...out.keys()], ['a.txt', 'dir/b.txt'])
    assert.equal(out.get('dir/b.txt').toString(), big)
  })
  test('crc32 matches a known value', () => assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926))
})

describe('preflightZip refusals (nothing is decompressed)', () => {
  test('forged huge declared size is refused by the per-entry cap', () => {
    const zip = makeZip([file('a.txt', 'x', { method: 8, forge: { usize: 0x7fffffff, localUsize: 0x7fffffff } })])
    refused(zip, /declares 2147483647 bytes, per-entry cap/)
  })
  test('declared total over the total cap', () => {
    const zip = makeZip([file('a', 'x', { method: 8, forge: { usize: 20, localUsize: 20 } }), file('b', 'y', { method: 8, forge: { usize: 20, localUsize: 20 } })])
    refused(zip, /declared total exceeds 30/, { ...LIMITS, maxTotalBytes: 30 })
  })
  test('ZIP64 marker in the EOCD', () => refused(makeZip([file('a')], { eocd: { count: 0xffff, onDisk: 0xffff } }), /ZIP64/))
  test('ZIP64 end-of-central-directory locator', () => refused(makeZip([file('a')], { locator: true }), /ZIP64/))
  test('ZIP64 marker in an entry size', () => refused(makeZip([file('a', 'x', { forge: { usize: 0xffffffff, localUsize: 0xffffffff } })]), /ZIP64 marker/))
  test('too many entries', () => {
    const many = Array.from({ length: LIMITS.maxEntries + 1 }, (_, i) => file(`f${i}`, 'x'))
    refused(makeZip(many), /entries, limit 64/)
  })
  test('multi-disk', () => refused(makeZip([file('a')], { eocd: { disk: 1 } }), /multi-disk/))
  test('entry on another disk', () => refused(makeZip([file('a', 'x', { forge: { disk: 1 } })]), /multi-disk/))
  test('encrypted entry', () => refused(makeZip([file('a', 'x', { forge: { flags: 1 } })]), /encrypted/))
  test('unsupported method (bzip2 = 12, LZMA = 14, deflate64 = 9)', () => {
    for (const m of [9, 12, 14]) refused(makeZip([file('a', 'x', { forge: { method: m, localMethod: m } })]), /unsupported method/)
  })
  test('duplicate and case-duplicate names', () => {
    refused(makeZip([file('a.txt'), file('a.txt')]), /duplicate member/)
    refused(makeZip([file('a.txt'), file('A.TXT')]), /duplicate member/)
  })
  test('unsafe names fail checkMemberName', () => {
    for (const n of ['../x', '/abs', 'C:x', 'a\\b', 'x:ads']) refused(makeZip([file(n)]), /unsafe name/)
  })
  test('non-ASCII names', () => refused(makeZip([file('café')]), /not printable ASCII/))
  test('local header and central directory disagree', () => {
    refused(makeZip([file('a', 'x', { forge: { localUsize: 9 } })]), /disagree/)
    refused(makeZip([file('a', 'x', { forge: { localCrc: 1 } })]), /disagree/)
    refused(makeZip([file('a', 'x', { forge: { localMethod: 8 } })]), /method differ/)
  })
  test('stored entry whose sizes differ', () => refused(makeZip([file('a', 'xx', { forge: { csize: 1, localCsize: 1 } })]), /stored entry/))
  test('data running into the central directory', () => refused(makeZip([file('a', 'x', { forge: { csize: 500, localCsize: 500, method: 8, localMethod: 8 } })]), /runs into the central directory/))
  test('overlapping entries (zip-bomb pattern)', () => {
    const lie = { csize: 60, usize: 60, localCsize: 60, localUsize: 60 }
    refused(makeZip([file('a', 'xxxx', { forge: lie }), file('b', 'yyyy' + 'y'.repeat(40))]), /b: overlaps a/)
  })
  test('no EOCD, wrong comment length, truncated', () => {
    refused(Buffer.from('not a zip at all, nothing here, padding....'), /no End of Central Directory/)
    const zip = makeZip([file('a')], { commentLen: 4 })
    zip.writeUInt16LE(40, zip.length - 4 - 2)
    refused(zip, /no End of Central Directory/)
  })
  test('central directory not ending at the EOCD', () => refused(makeZip([file('a')], { eocd: { cdSize: 10 } }), /central directory|bad central/))
  test('symlink', () => refused(makeZip([file('l', 'target', { forge: { madeBy: 3 << 8, extAttr: (0o120777 << 16) >>> 0 } })]), /is a link/))
  test('directory carrying data', () => refused(makeZip([{ name: 'd/', data: 'oops' }]), /directory with data/))
})

describe('extractMembers enforces the declared sizes while inflating', () => {
  test('actual size larger than declared is aborted', () => {
    const data = 'z'.repeat(5000)
    const zip = makeZip([file('a', data, { method: 8, forge: { usize: 10, localUsize: 10 } })])
    const pre = preflightZip(zip)
    assert.throws(() => extractMembers(zip, pre), /beyond its declared 10 bytes/)
  })
  test('actual size smaller than declared is aborted', () => {
    const zip = makeZip([file('a', 'tiny', { method: 8, forge: { usize: 100, localUsize: 100 } })])
    assert.throws(() => extractMembers(zip, preflightZip(zip)), /inflated to 4 bytes, declared 100/)
  })
  test('CRC mismatch is aborted', () => {
    const zip = makeZip([file('a', 'data', { forge: { crc: 1, localCrc: 1 } })])
    assert.throws(() => extractMembers(zip, preflightZip(zip)), /CRC-32 mismatch/)
  })
  test('corrupt deflate stream is aborted', () => {
    const zip = makeZip([file('a', 'data', { method: 8, packed: Buffer.from([0xff, 0xff, 0xff, 0xff]), forge: { csize: 4, localCsize: 4 } })])
    assert.throws(() => extractMembers(zip, preflightZip(zip)), /corrupt|beyond/)
  })
})

describe('classifyMembers', () => {
  const all = [...KNOWN_MEMBERS]
  test('every one of the 35 members of the pinned zip is known', () => assert.equal(all.length, 35))
  test('minimal ships exactly the six needed members, replaces the _pth and excludes the rest', () => {
    const c = classifyMembers(all, 'minimal')
    assert.deepEqual(c.ship, [...MINIMAL_SHIP_SET])
    assert.deepEqual(c.ship, ['LICENSE.txt', 'python.exe', 'python312.dll', 'python312.zip', 'vcruntime140.dll', 'vcruntime140_1.dll'])
    assert.deepEqual(c.replaced, ['python312._pth'])
    assert.equal(c.exclude.length, 28)
    for (const n of ['_socket.pyd', 'select.pyd', '_ssl.pyd', '_overlapped.pyd', '_asyncio.pyd', '_ctypes.pyd', 'libffi-8.dll', '_hashlib.pyd', 'libssl-3.dll', 'libcrypto-3.dll', '_multiprocessing.pyd', '_uuid.pyd', '_wmi.pyd', 'pythonw.exe', 'python.cat', 'python3.dll', 'pyexpat.pyd', '_sqlite3.pyd', 'sqlite3.dll', 'unicodedata.pyd']) {
      assert.ok(c.exclude.includes(n), n)
    }
    assert.equal(c.ship.length + c.exclude.length + c.replaced.length, all.length)
  })
  test('full ships every member except the replaced _pth', () => {
    const c = classifyMembers(all, 'full')
    assert.equal(c.exclude.length, 0)
    assert.equal(c.ship.length, all.length - 1)
    assert.deepEqual(c.replaced, ['python312._pth'])
  })
  test('an unknown member refuses the build, in both profiles', () => {
    for (const p of ['minimal', 'full']) assert.throws(() => classifyMembers([...all, 'evil.dll'], p), /not classified: evil\.dll/)
  })
  test('unknown profile refuses', () => assert.throws(() => classifyMembers(all, 'tiny'), /unknown python worker profile/))
})
