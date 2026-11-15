import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkMemberName, renderPin, PYTHON_VERSION, EMBED_SIZE, EMBED_SHA256, EMBED_URL, PTH_CONTENT, PTH_NAME,
  WORKER_SOURCE_ALLOWLIST, backendSources, bundlePythonWorker, parseProtocol, assertProtocolMatch, bridgeProtocol,
  resolveProfile, resolveWorkerOut, readSizedFile,
} from './scripts/bundle-python-worker.mjs'

describe('checkMemberName', () => {
  const bad = ['../evil', 'a/../../evil', '/abs', 'C:\\x', 'C:x', 'a\\b', 'x:stream', 'python.exe:ads', '', '/', 'dir/..', './x', 'a//b', 'trail.', 'trail ']
  for (const n of bad) test(`rejects ${JSON.stringify(n)}`, () => assert.throws(() => checkMemberName(n), /unsafe name/))
  for (const n of ['python.exe', 'python312.zip', '_ctypes.pyd', 'sub/dir/file.txt', 'sub/']) test(`accepts ${JSON.stringify(n)}`, () => assert.doesNotThrow(() => checkMemberName(n)))
})

describe('renderPin', () => {
  const input = { manifestSha256: 'b'.repeat(64), protocol: 1, pythonVersion: '3.12.10', extra: 'ignored', fileCount: 3 }
  test('is valid CommonJS exporting exactly the three fields', () => {
    const text = renderPin(input)
    const mod = { exports: {} }
    vm.runInNewContext(text, { module: mod, exports: mod.exports })
    assert.deepEqual(Object.keys(mod.exports).sort(), ['manifestSha256', 'protocol', 'pythonVersion'])
    assert.deepEqual({ ...mod.exports }, { manifestSha256: 'b'.repeat(64), protocol: 1, pythonVersion: '3.12.10' })
  })
  test('loads through require as a real module (fresh file in os tmpdir)', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-pkg-test-'))
    writeFileSync(join(dir, 'pin.cjs'), renderPin(input))
    const loaded = createRequire(import.meta.url)(join(dir, 'pin.cjs'))
    assert.equal(loaded.manifestSha256, 'b'.repeat(64))
    assert.equal(loaded.extra, undefined)
  })
  test('does not interpolate hostile strings as code', () => {
    const text = renderPin({ manifestSha256: '"; process.exit(1); "', protocol: 1, pythonVersion: '`${x}`' })
    const mod = { exports: {} }
    vm.runInNewContext(text, { module: mod, exports: mod.exports })
    assert.equal(mod.exports.manifestSha256, '"; process.exit(1); "')
  })
})

describe('pinned constants', () => {
  test('python version, size, sha, url, pth', () => {
    assert.equal(PYTHON_VERSION, '3.12.10')
    assert.equal(EMBED_SIZE, 11133606)
    assert.equal(EMBED_SHA256, '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3')
    assert.match(EMBED_URL, /^https:\/\/www\.python\.org\/ftp\/python\/3\.12\.10\/python-3\.12\.10-embed-amd64\.zip$/)
    assert.equal(PTH_NAME, 'python312._pth')
    assert.equal(PTH_CONTENT, 'python312.zip\n.\napp\n') // no "import site"
  })
})

/* ---- hardening: allowlist, protocol, profile, output folders ---- */

// Fresh folders under the OS temp dir; they are left behind on purpose (nothing here deletes).
const fresh = () => mkdtempSync(join(tmpdir(), 'jarvis-bundle-test-'))
const put = (root, rel, text = '# x\n') => {
  const full = join(root, ...rel.split('/'))
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, text)
}
const srcTree = (extra = {}) => {
  const root = fresh()
  for (const rel of WORKER_SOURCE_ALLOWLIST) put(root, rel, extra[rel] ?? `# ${rel}\n`)
  return root
}

describe('worker source allowlist', () => {
  test('exactly the six package files, with package paths', () => {
    assert.deepEqual([...WORKER_SOURCE_ALLOWLIST], ['jarvis_backend/__init__.py', 'jarvis_backend/__main__.py', 'jarvis_backend/diagnostics.py', 'jarvis_backend/models.py', 'jarvis_backend/protocol.py', 'jarvis_backend/service.py'])
    const got = backendSources(srcTree())
    assert.deepEqual([...got.keys()], WORKER_SOURCE_ALLOWLIST.map((r) => `app/${r}`))
  })
  test('the real python/src passes the allowlist', () => assert.equal(backendSources(new URL('../python/src', import.meta.url).pathname).size, 6))
  test('a missing allowlisted file is refused', () => {
    const root = fresh()
    for (const rel of WORKER_SOURCE_ALLOWLIST.slice(1)) put(root, rel)
    assert.throws(() => backendSources(root), /jarvis_backend\/__init__\.py is missing/)
  })
  test('an unexpected file is refused', () => {
    const root = srcTree()
    put(root, 'jarvis_backend/extra.py')
    assert.throws(() => backendSources(root), /jarvis_backend\/extra\.py is not in the worker source allowlist/)
  })
  test('an unexpected directory is refused', () => {
    const root = srcTree()
    mkdirSync(join(root, 'jarvis_backend', 'tests'))
    assert.throws(() => backendSources(root), /jarvis_backend\/tests is not in the worker source allowlist/)
  })
  test('__pycache__ and .pyc are refused with a move-it-aside message', () => {
    const root = srcTree()
    put(root, 'jarvis_backend/__pycache__/service.cpython-312.pyc', 'x')
    assert.throws(() => backendSources(root), /never packaged: move .*__pycache__ aside/)
    const root2 = srcTree()
    put(root2, 'jarvis_backend/stray.pyc', 'x')
    assert.throws(() => backendSources(root2), /never packaged/)
  })
  test('a link inside the package is refused', () => {
    const root = srcTree()
    symlinkSync(join(root, 'jarvis_backend', 'service.py'), join(root, 'jarvis_backend', 'alias.py'))
    assert.throws(() => backendSources(root), /is a link/)
  })
  test('nested allowlist paths are preserved and their folders are accepted', () => {
    const root = fresh()
    put(root, 'jarvis_backend/__init__.py')
    put(root, 'jarvis_backend/sub/deep.py', '# deep\n')
    const got = backendSources(root, ['jarvis_backend/__init__.py', 'jarvis_backend/sub/deep.py'])
    assert.deepEqual([...got.keys()], ['app/jarvis_backend/__init__.py', 'app/jarvis_backend/sub/deep.py'])
    assert.equal(got.get('app/jarvis_backend/sub/deep.py').toString(), '# deep\n')
    put(root, 'jarvis_backend/sub/other.py')
    assert.throws(() => backendSources(root, ['jarvis_backend/__init__.py', 'jarvis_backend/sub/deep.py']), /sub\/other\.py is not in the worker source allowlist/)
  })
  test('hostile allowlist entries are refused', () => {
    const root = srcTree()
    for (const bad of ['../x.py', 'jarvis_backend/../x.py', '/abs.py', 'other/x.py', 'jarvis_backend/x.txt', 'jarvis_backend/a b.py']) {
      assert.throws(() => backendSources(root, [bad]), /bad source allowlist entry/, bad)
    }
  })
})

describe('protocol parity', () => {
  test('parseProtocol reads PROTOCOL_VERSION', () => {
    assert.equal(parseProtocol('x = 1\nPROTOCOL_VERSION = 7\n'), 7)
    assert.throws(() => parseProtocol('nothing'), /PROTOCOL_VERSION/)
  })
  test('the real service.py matches the bridge', () => {
    const svc = readFileSync(new URL('../python/src/jarvis_backend/service.py', import.meta.url), 'utf8')
    assert.doesNotThrow(() => assertProtocolMatch(parseProtocol(svc)))
    assert.equal(bridgeProtocol(), parseProtocol(svc))
  })
  test('a mismatch is refused', () => assert.throws(() => assertProtocolMatch(2, 1), /does not match the bridge's EXPECTED_PROTOCOL 1/))
  test('bundlePythonWorker refuses a mismatching worker before it reads the zip or writes anything', async () => {
    const root = srcTree({ 'jarvis_backend/service.py': 'PROTOCOL_VERSION = 2\n' })
    const out = join(fresh(), 'out')
    await assert.rejects(bundlePythonWorker({ srcDir: root, out, zipPath: '', profile: 'minimal' }), /does not match the bridge's EXPECTED_PROTOCOL/)
    assert.equal(existsSync(out), false)
    await assert.rejects(bundlePythonWorker({ srcDir: root, out, zipPath: '', expectedProtocol: 2 }), /JARVIS_PYTHON_EMBED_ZIP/) // passes parity, then needs the zip
  })
})

describe('pin is checked before any parsing', () => {
  test('wrong size and wrong SHA-256 are refused', async () => {
    const dir = fresh()
    const small = join(dir, 'small.zip')
    writeFileSync(small, Buffer.alloc(10))
    const opts = { srcDir: srcTree({ 'jarvis_backend/service.py': 'PROTOCOL_VERSION = 1\n' }), out: join(dir, 'o') }
    await assert.rejects(bundlePythonWorker({ ...opts, zipPath: small }), /is 10 bytes, expected 11133606/)
    const same = join(dir, 'same-size.zip')
    writeFileSync(same, Buffer.alloc(EMBED_SIZE, 0x50))
    await assert.rejects(bundlePythonWorker({ ...opts, zipPath: same }), /has SHA-256 .* expected 4acbed6d/)
  })
})

describe('profile and output folder switches', () => {
  test('profile defaults to minimal; full and minimal accepted; anything else refused', () => {
    assert.equal(resolveProfile({}), 'minimal')
    assert.equal(resolveProfile({ JARVIS_PYTHON_WORKER_PROFILE: '' }), 'minimal')
    assert.equal(resolveProfile({ JARVIS_PYTHON_WORKER_PROFILE: 'full' }), 'full')
    assert.equal(resolveProfile({ JARVIS_PYTHON_WORKER_PROFILE: 'minimal' }), 'minimal')
    assert.throws(() => resolveProfile({ JARVIS_PYTHON_WORKER_PROFILE: 'tiny' }), /minimal or full/)
  })
  test('JARVIS_PYTHON_WORKER_OUT: default, valid names, and refusals', () => {
    assert.equal(resolveWorkerOut({}), 'desktop/python-worker-build')
    assert.equal(resolveWorkerOut({ JARVIS_PYTHON_WORKER_OUT: 'desktop/python-worker-build-hardened' }), 'desktop/python-worker-build-hardened')
    for (const bad of ['/abs/python-worker-build', 'desktop/lib', 'desktop/python-worker-build/../lib', '../desktop/python-worker-build-x', 'desktop/python-worker-build-x/y', 'desktop\\python-worker-build', 'desktop/python-worker-build.', 'desktop/python-worker-build x', 'C:/desktop/python-worker-build', 'release']) {
      assert.throws(() => resolveWorkerOut({ JARVIS_PYTHON_WORKER_OUT: bad }), /JARVIS_PYTHON_WORKER_OUT/, bad)
    }
  })
})

const REAL_ZIP = process.env.JARVIS_PYTHON_EMBED_ZIP || ''
const realZipSkip = !REAL_ZIP
  ? 'JARVIS_PYTHON_EMBED_ZIP not set (path to the pinned python-3.12.10-embed-amd64.zip)'
  : !existsSync(REAL_ZIP) && `JARVIS_PYTHON_EMBED_ZIP file does not exist: ${REAL_ZIP}`
describe('end to end with the real pinned zip', { skip: realZipSkip || false }, () => {
  test('minimal ships exactly the six members plus ours; full ships all; manifest records profile and excluded', async () => {
    const base = fresh()
    const srcDir = new URL('../python/src', import.meta.url).pathname
    const min = await bundlePythonWorker({ zipPath: REAL_ZIP, out: join(base, 'min'), srcDir, profile: 'minimal' })
    assert.equal(min.fileCount, 15)
    assert.equal(min.excluded.length, 28)
    const m = JSON.parse(readFileSync(join(base, 'min', 'worker-manifest.json'), 'utf8'))
    assert.equal(m.profile, 'minimal')
    assert.deepEqual(m.excluded, min.excluded)
    assert.deepEqual(Object.keys(m.files).filter((k) => !k.startsWith('app/')), ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'python.exe', 'python312._pth', 'python312.dll', 'python312.zip', 'vcruntime140.dll', 'vcruntime140_1.dll'])
    const again = await bundlePythonWorker({ zipPath: REAL_ZIP, out: join(base, 'min'), srcDir, profile: 'minimal' })
    assert.equal(again.manifestSha256, min.manifestSha256)
    await assert.rejects(bundlePythonWorker({ zipPath: REAL_ZIP, out: join(base, 'min'), srcDir, profile: 'full' }), /move it aside/)
    const full = await bundlePythonWorker({ zipPath: REAL_ZIP, out: join(base, 'full'), srcDir, profile: 'full' })
    assert.equal(full.fileCount, 43)
    assert.equal(full.excluded.length, 0)
  })
})

describe('readSizedFile', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'jarvis-sized-')) // left behind on purpose
  const ops = (over = {}) => ({
    openSync: () => 7,
    fstatSync: () => ({ isFile: () => true, size: 10 }),
    readSync: () => 0,
    closeSync: () => {},
    ...over,
  })

  test('a wrong fstat size throws before any read and still closes', () => {
    let reads = 0
    let closed = 0
    const o = ops({ fstatSync: () => ({ isFile: () => true, size: 11 }), readSync: () => (reads++, 0), closeSync: () => closed++ })
    assert.throws(() => readSizedFile('x', 10, o), /bytes, expected/)
    assert.equal(reads, 0)
    assert.equal(closed, 1)
  })

  test('the opened descriptor closes on stat, read and short-read failures', () => {
    for (const failure of ['stat', 'read', 'short']) {
      const closed = []
      const o = ops({
        fstatSync: (fd) => {
          assert.equal(fd, 7)
          if (failure === 'stat') throw new Error('stat failed')
          return { isFile: () => true, size: 10 }
        },
        readSync: (fd) => {
          assert.equal(fd, 7)
          if (failure === 'read') throw new Error('read failed')
          return 0
        },
        closeSync: (fd) => closed.push(fd),
      })
      assert.throws(() => readSizedFile('x', 10, o), /failed|changed/)
      assert.deepEqual(closed, [7], failure)
    }
  })

  test('a directory is refused as not a regular file', () => {
    assert.throws(() => readSizedFile(fresh(), 10), /not a regular file/)
  })

  test('a real file of the wrong size throws', () => {
    const f = join(fresh(), 'a.zip')
    writeFileSync(f, Buffer.alloc(5))
    assert.throws(() => readSizedFile(f, 10), /bytes, expected/)
  })

  test('a real file of the right size is read exactly', () => {
    const f = join(fresh(), 'a.bin')
    writeFileSync(f, Buffer.from('0123456789'))
    assert.equal(readSizedFile(f, 10).toString(), '0123456789')
  })

  test('short reads accumulate, then a premature end throws "changed"', () => {
    const data = Buffer.from('0123456789')
    const chunked = ops({ readSync: (fd, buf, off, len, pos) => (data.copy(buf, off, pos, pos + Math.min(3, len)), Math.min(3, len)) })
    assert.equal(readSizedFile('x', 10, chunked).toString(), '0123456789')
    assert.throws(() => readSizedFile('x', 10, ops({ readSync: () => 0 })), /changed/)
  })
})

describe('backendSources refuses linked source folders', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'jarvis-srclink-'))
  const realSrc = (root) => {
    mkdirSync(join(root, 'jarvis_backend'), { recursive: true })
    return root
  }

  test('a symlinked srcDir throws', () => {
    const root = fresh()
    const real = realSrc(join(root, 'real'))
    symlinkSync(real, join(root, 'src'), 'dir')
    assert.throws(() => backendSources(join(root, 'src')), /must be a real directory/)
  })

  test('a symlinked jarvis_backend throws', () => {
    const root = fresh()
    const real = realSrc(join(root, 'real'))
    mkdirSync(join(root, 'src'))
    symlinkSync(join(real, 'jarvis_backend'), join(root, 'src', 'jarvis_backend'), 'dir')
    assert.throws(() => backendSources(join(root, 'src')), /must be a real directory/)
  })

  test('a missing srcDir throws the same refusal', () => {
    assert.throws(() => backendSources(join(fresh(), 'nope')), /must be a real directory/)
  })
})

describe('THIRD-PARTY-NOTICES.txt licence sections', () => {
  const notices = readFileSync(new URL('./python-worker-notices/THIRD-PARTY-NOTICES.txt', import.meta.url), 'utf8')

  test('the Unicode data licence section carries the fetched text and its SHA-256', () => {
    assert.ok(notices.includes('\nUnicode data licence\n'))
    assert.ok(notices.includes('UNICODE LICENSE V3\n\nCOPYRIGHT AND PERMISSION NOTICE'))
    assert.ok(notices.includes('SHA-256 e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96'))
    assert.ok(notices.includes('UNIDATA_VERSION "15.0.0"'))
    const block = notices.match(/----- BEGIN https:\/\/www\.unicode\.org\/license\.txt [^\n]+\n([\s\S]*?)----- END https:\/\/www\.unicode\.org\/license\.txt -----/)[1]
    assert.equal(Buffer.byteLength(block), 1995)
    assert.equal(createHash('sha256').update(block).digest('hex'), 'e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96')
  })

  test('the Microsoft runtime licence is stated as not established, never reconstructed', () => {
    assert.ok(notices.includes('The licence for these two files is NOT ESTABLISHED'))
    assert.ok(notices.includes('476af70cfdfc26a80338df8264bac5745a9e8b3a37dfd71decbaa56f301c9c22'))
  })
})
