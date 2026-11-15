import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const wi = require('./lib/worker-integrity.cjs')
const { verifyWorker, validManifestKey, buildManifest, canonicalJson, sha256Hex, MANIFEST_NAME } = wi
const { EXPECTED_PROTOCOL } = require('./lib/python-backend.cjs')
const HERE = path.dirname(fileURLToPath(import.meta.url))

const PROTO = 1
const PYV = '3.12.10'
// Never deletes: every tree lives in a fresh unique folder that is left behind.
const fresh = () => mkdtempSync(path.join(tmpdir(), 'jarvis-pkg-test-'))
const put = (root, rel, data) => {
  const to = path.join(root, ...rel.split('/'))
  mkdirSync(path.dirname(to), { recursive: true })
  writeFileSync(to, data)
}

const baseFiles = () => ({
  'python.exe': 'synthetic exe bytes',
  'python312.zip': 'synthetic zip bytes',
  'app/jarvis_backend/__init__.py': '__version__ = "0.1.0"\n',
})

/** Builds resources/python-worker, manifest and pin. `mutate` may edit the manifest object. */
function build({ files = baseFiles(), mutate, manifestRaw, protocol = PROTO, pinOver = {}, skipWrite = [] } = {}) {
  const res = fresh()
  const root = path.join(res, 'python-worker')
  mkdirSync(root)
  for (const [k, v] of Object.entries(files)) if (!skipWrite.includes(k)) put(root, k, v)
  const list = Object.entries(files).map(([p, v]) => ({ path: p, sha256: sha256Hex(Buffer.from(v)), size: Buffer.byteLength(v) }))
  const manifest = buildManifest({
    files: list, protocol, pkg: { name: 'jarvis_backend', version: '0.1.0' },
    sourceRevision: { commit: 'x', dirty: false, fingerprint: 'y' }, python: { version: PYV }, tool: { name: 't' },
  })
  if (mutate) mutate(manifest)
  const bytes = manifestRaw === undefined ? Buffer.from(canonicalJson(manifest)) : manifestRaw
  if (bytes !== null) writeFileSync(path.join(root, MANIFEST_NAME), bytes)
  const pin = { manifestSha256: sha256Hex(Buffer.from(bytes ?? '')), protocol: PROTO, pythonVersion: PYV, ...pinOver }
  return { res, root, pin, manifest, bytes }
}
const check = (t, over = {}) => verifyWorker({ root: t.root, resourcesPath: t.res, pin: t.pin, expectedProtocol: PROTO, ...over })
const fails = (t, reason, over) => {
  const r = check(t, over)
  assert.equal(r.ok, false)
  if (reason instanceof RegExp) assert.match(r.reason, reason)
  else assert.equal(r.reason, reason)
}
/** Rebuilds with a mutated manifest and a pin that matches it (so only the claim is wrong). */
const withManifest = (mutate, extra = {}) => build({ mutate, ...extra })

describe('verifyWorker: happy path and manifest file', () => {
  test('ok tree verifies and returns the canonical root and manifest', () => {
    const t = build()
    const r = check(t)
    assert.equal(r.ok, true)
    assert.equal(r.root, realpathSync(t.root))
    assert.equal(r.manifest.package.version, '0.1.0')
  })
  test('manifest missing', () => fails(build({ manifestRaw: null }), 'manifest_missing'))
  test('manifest hash differs from pin', () => fails(build({ pinOver: { manifestSha256: 'a'.repeat(64) } }), 'manifest_hash'))
  test('corrupt JSON (pinned bytes) is rejected', () => fails(build({ manifestRaw: Buffer.from('{not json') }), 'manifest_invalid'))
  test('oversized manifest (>1 MB) rejected', () => fails(build({ manifestRaw: Buffer.alloc(1024 * 1024 + 1, 0x20) }), 'manifest_invalid'))
  test('wrong schema', () => fails(withManifest((m) => (m.schema = 2)), 'manifest_schema'))
  test('manifest that is a JSON array', () => fails(build({ manifestRaw: Buffer.from('[]') }), 'manifest_schema'))
  test('protocol mismatch in manifest', () => fails(withManifest((m) => (m.protocol = 2)), 'protocol'))
  test('protocol mismatch in pin', () => fails(build({ pinOver: { protocol: 2 } }), 'pin'))
  test('protocol mismatch vs expectedProtocol', () => fails(build(), 'pin', { expectedProtocol: 2 }))
  test('wrong python version in manifest', () => fails(withManifest((m) => (m.python.version = '3.12.9')), 'python_version'))
  test('wrong python version in pin', () => fails(build({ pinOver: { pythonVersion: '3.11.0' } }), 'python_version'))
  test('malformed pin and missing paths', () => {
    const t = build()
    fails(t, 'pin', { pin: null })
    fails(t, 'pin', { pin: { ...t.pin, manifestSha256: 'ZZ' } })
    fails(t, 'paths', { root: undefined })
  })
  test('manifest without package version', () => fails(withManifest((m) => delete m.package.version), 'manifest_package'))
  test('manifest must list python.exe and not itself', () => {
    fails(withManifest((m) => delete m.files['python.exe']), 'manifest_files')
    fails(withManifest((m) => (m.files[MANIFEST_NAME] = { sha256: 'a'.repeat(64), size: 1 })), 'manifest_files')
  })
  test('non-hex sha or bad size in manifest', () => {
    fails(withManifest((m) => (m.files['python.exe'].sha256 = 'G'.repeat(64))), 'manifest_key')
    fails(withManifest((m) => (m.files['python.exe'].size = -1)), 'manifest_key')
    fails(withManifest((m) => (m.files['python.exe'].size = 1.5)), 'manifest_key')
  })
})

describe('verifyWorker: tree contents', () => {
  test('file hash mismatch', () => {
    const t = build()
    writeFileSync(path.join(t.root, 'python.exe'), 'synthetic exe byteZ') // same length
    fails(t, 'hash:python.exe')
  })
  test('size mismatch', () => {
    const t = build()
    writeFileSync(path.join(t.root, 'python.exe'), 'short')
    fails(t, 'size:python.exe')
  })
  test('missing file', () => fails(build({ skipWrite: ['python312.zip'] }), 'file_set'))
  test('extra file', () => {
    const t = build()
    writeFileSync(path.join(t.root, 'evil.dll'), 'x')
    fails(t, 'file_set')
  })
  test('extra nested dir with a file', () => {
    const t = build()
    put(t.root, 'app/jarvis_backend/sub/extra.py', 'x')
    fails(t, 'file_set')
  })
  test('__pycache__ directory with a file', () => {
    const t = build()
    put(t.root, 'app/jarvis_backend/__pycache__/x.pyc', 'x')
    fails(t, 'file_set')
  })
  test('empty extra dir does not smuggle a file (allowed or rejected, never ok with files)', () => {
    const t = build()
    mkdirSync(path.join(t.root, 'emptydir'))
    const r = check(t)
    assert.ok(r.ok === true || r.reason === 'file_set')
  })
  test('symlink file rejected', () => {
    const t = build()
    writeFileSync(path.join(t.res, 'target.txt'), 'x')
    symlinkSync(path.join(t.res, 'target.txt'), path.join(t.root, 'link.txt'))
    fails(t, 'tree_link')
  })
  test('symlink dir rejected', () => {
    const t = build()
    mkdirSync(path.join(t.res, 'elsewhere'))
    symlinkSync(path.join(t.res, 'elsewhere'), path.join(t.root, 'linkdir'), 'dir')
    fails(t, 'tree_link')
  })
  test('symlink replacing a listed file rejected', () => {
    const t = build()
    const real = path.join(t.res, 'real-python.exe')
    writeFileSync(real, 'synthetic exe bytes')
    // swap by creating a fresh tree where python.exe is a link to identical content
    const t2 = build({ skipWrite: ['python.exe'] })
    symlinkSync(real, path.join(t2.root, 'python.exe'))
    fails(t2, 'tree_link')
  })
  test('tree depth beyond limit', () => {
    const t = build()
    put(t.root, 'a/b/c/d/e/f/g/h/i/j/k.txt', 'x')
    fails(t, 'tree_depth')
  })
})

describe('verifyWorker: containment', () => {
  test('root escaping resources via symlinked root', () => {
    const t = build()
    const outside = fresh()
    const link = path.join(outside, 'link-to-root')
    symlinkSync(t.root, link, 'dir')
    // resources = outside, root = a symlink pointing at another resources tree
    fails(t, 'root_outside_resources', { root: link, resourcesPath: outside })
  })
  test('root == resources itself', () => {
    const t = build()
    fails(t, 'root_outside_resources', { root: t.res })
  })
  test('root sibling outside resources', () => {
    const t = build()
    fails(t, 'root_outside_resources', { root: fresh() })
  })
  test('root with .. segments leaving resources', () => {
    const t = build()
    fails(t, 'root_outside_resources', { root: path.join(t.root, '..', '..') })
  })
  test('nonexistent root', () => {
    const t = build()
    fails(t, 'root_outside_resources', { root: path.join(t.res, 'nope') })
  })
})

describe('verifyWorker: hostile manifest keys', () => {
  const evil = ['../x', 'a/../../b', 'C:\\x', 'C:x', '/abs', 'a\\b', 'x:stream', 'trailing.', 'trailing ', '', 'a//b', './a', 'a/./b', 'a/b/', 'dir./x', 'a\u0001b', 'a*b']
  for (const key of evil) {
    test(`validManifestKey rejects ${JSON.stringify(key)}`, () => assert.equal(validManifestKey(key), false))
    test(`verifyWorker rejects manifest key ${JSON.stringify(key)}`, () => {
      const t = withManifest((m) => (m.files[key] = { sha256: 'a'.repeat(64), size: 1 }))
      const r = check(t)
      assert.equal(r.ok, false)
      assert.match(r.reason, /^manifest_(key|files)$/)
    })
  }
  test('validManifestKey accepts normal keys and rejects non-strings', () => {
    for (const k of ['python.exe', 'app/jarvis_backend/service.py', 'a-b_c/d.e', '_ctypes.pyd']) assert.equal(validManifestKey(k), true)
    for (const k of [null, undefined, 5, {}, 'x'.repeat(241)]) assert.equal(validManifestKey(k), false)
  })
  test('case-fold duplicate keys rejected', () => {
    const t = withManifest((m) => (m.files['PYTHON.EXE'] = { ...m.files['python.exe'] }))
    fails(t, 'manifest_duplicate')
  })
  test('manifest entry and extra fields cannot change the executable', () => {
    const t = withManifest((m) => {
      m.entry = 'evil.exe'
      m.exe = 'evil.exe'
      m.args = ['-c', 'boom']
      m.files['python.exe'].exe = 'evil.exe'
    })
    const r = check(t)
    assert.equal(r.ok, true)
    assert.deepEqual(Object.keys(r).sort(), ['manifest', 'ok', 'root']) // nothing in the result names an executable
  })
})

describe('buildManifest and canonicalJson', () => {
  const input = (order) => ({
    files: order.map((p) => ({ path: p, sha256: sha256Hex(Buffer.from(p)), size: p.length })),
    protocol: 1, pkg: { name: 'n', version: '1' }, sourceRevision: { commit: 'c', dirty: false, fingerprint: 'f' },
    python: { version: PYV }, tool: { name: 't' },
  })
  test('deterministic, sorted, order independent, same bytes twice', () => {
    const a = canonicalJson(buildManifest(input(['b/z', 'a', 'b/a', 'python.exe'])))
    const b = canonicalJson(buildManifest(input(['python.exe', 'b/a', 'a', 'b/z'])))
    assert.equal(a, b)
    assert.equal(a, canonicalJson(buildManifest(input(['b/z', 'a', 'b/a', 'python.exe']))))
    assert.deepEqual(Object.keys(JSON.parse(a).files), ['a', 'b/a', 'b/z', 'python.exe'])
    assert.ok(a.endsWith('\n'))
  })
  test('canonicalJson sorts object keys recursively', () => {
    const out = canonicalJson({ z: 1, a: { y: 1, b: [{ d: 1, c: 2 }] } })
    assert.deepEqual(Object.keys(JSON.parse(out)), ['a', 'z'])
    assert.ok(out.indexOf('"c"') < out.indexOf('"d"'))
  })
  test('no absolute paths and no timestamps', () => {
    const text = canonicalJson(buildManifest(input(['python.exe', 'a'])))
    assert.doesNotMatch(text, /[A-Za-z]:\\|"\/[a-z]/)
    assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T|timestamp|builtAt|mtime/i)
  })
})

describe('parity with the real sources and build', () => {
  test('EXPECTED_PROTOCOL equals PROTOCOL_VERSION in service.py', () => {
    const src = readFileSync(path.join(HERE, '..', 'python', 'src', 'jarvis_backend', 'service.py'), 'utf8')
    const m = /^PROTOCOL_VERSION\s*=\s*(\d+)\s*$/m.exec(src)
    assert.ok(m)
    assert.equal(EXPECTED_PROTOCOL, Number(m[1]))
  })
  const built = path.join(HERE, 'python-worker-build')
  test('staged build verifies read-only with a pin computed from its bytes', { skip: !existsSync(path.join(built, MANIFEST_NAME)) && 'build not staged' }, () => {
    const bytes = readFileSync(path.join(built, MANIFEST_NAME))
    const manifest = JSON.parse(bytes.toString('utf8'))
    const pin = { manifestSha256: sha256Hex(bytes), protocol: manifest.protocol, pythonVersion: manifest.python.version }
    const r = verifyWorker({ root: built, resourcesPath: HERE, pin, expectedProtocol: EXPECTED_PROTOCOL })
    assert.deepEqual({ ok: r.ok, reason: r.reason }, { ok: true, reason: undefined })
    assert.equal(canonicalJson(manifest), bytes.toString('utf8')) // staged manifest is canonical
  })
})

describe('buildManifest extra fields (profile, excluded)', () => {
  const base = { files: [{ path: 'python.exe', sha256: 'a'.repeat(64), size: 1 }], protocol: 1, pkg: { name: 'p', version: '1' }, sourceRevision: {}, python: { version: '3.12.10' }, tool: {} }
  test('extra fields are included, sorted deterministically, and cannot override core fields', () => {
    const m = buildManifest({ ...base, extra: { profile: 'minimal', excluded: ['_ssl.pyd'], schema: 99, protocol: 99, files: {} } })
    assert.equal(m.profile, 'minimal')
    assert.deepEqual(m.excluded, ['_ssl.pyd'])
    assert.equal(m.schema, 1)
    assert.equal(m.protocol, 1)
    assert.deepEqual(Object.keys(m.files), ['python.exe'])
  })
  test('without extra the manifest has no profile', () => assert.equal('profile' in buildManifest(base), false))
})
