import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import {
  PIN_IN_ASAR, applyWorkerConfig, checkAsarPin, makeAfterPack, resolvePackOut, pinMetadata, buildExtraMetadata, PIN_KEY, LEFTOVER_PIN_NOTICE,
} from './scripts/pack-python-worker.mjs'

const require = createRequire(import.meta.url)
const { verifyWorker, sha256Hex, canonicalJson, buildManifest } = require('./lib/worker-integrity.cjs')
const { EXPECTED_PROTOCOL } = require('./lib/python-backend.cjs')
const fresh = () => mkdtempSync(join(tmpdir(), 'jarvis-pack-test-')) // left behind on purpose: nothing here deletes

describe('JARVIS_PACK_OUT', () => {
  const repo = join(fresh(), 'repo')
  mkdirSync(join(repo, 'desktop'), { recursive: true })
  const opts = { repoRoot: repo, platform: process.platform }
  const out = (v) => resolvePackOut({ JARVIS_PACK_OUT: v }, opts)
  test('accepted: unset, empty, release names, absolute outside, absolute release-x inside', () => {
    assert.equal(resolvePackOut({}, opts), 'release')
    assert.equal(out(''), 'release')
    for (const ok of ['release', 'release-hardened', 'release-hardened6']) assert.equal(out(ok), ok)
    const elsewhere = join(fresh(), 'pack-out')
    assert.equal(out(elsewhere), elsewhere)
    assert.equal(out(join(repo, 'release-x')), 'release-x')
    assert.equal(out(join(repo, 'release')), 'release')
  })
  test('refused: other relative values, other repo folders, root, ancestors, filesystem root', () => {
    const bad = ['checkpoint', 'out', 'desktop', 'node_modules', 'release/sub', '../release-x', 'release-', 'release-x.', '.release', 'release-x y', 'a..b',
      `release-${'x'.repeat(60)}`, join(repo, 'checkpoint'), join(repo, 'desktop', 'out'), join(repo, 'release', 'sub'), repo, dirname(repo), dirname(dirname(repo)), '/']
    for (const v of bad) assert.throws(() => out(v), /JARVIS_PACK_OUT/, v)
  })
  test('refused: a symlink outside the repo that points into it', (t) => {
    const link = join(fresh(), 'link')
    try { symlinkSync(join(repo, 'desktop'), link) } catch (e) {
      if (['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) return t.skip(`symlink creation not available: ${e.code}`)
      throw e
    }
    assert.throws(() => out(link), /JARVIS_PACK_OUT/)
    assert.throws(() => out(join(link, 'deeper')), /JARVIS_PACK_OUT/)
  })

  test('local outputs and default cannot bypass symlink containment', () => {
    const root = fresh()
    const target = join(root, 'repo')
    mkdirSync(join(target, 'desktop'), { recursive: true })
    symlinkSync(join(target, 'desktop'), join(target, 'release'), 'dir')
    const options = { repoRoot: target }
    for (const value of [undefined, '', 'release', join(target, 'release')]) {
      assert.throws(() => resolvePackOut({ JARVIS_PACK_OUT: value }, options), /JARVIS_PACK_OUT/)
    }
    symlinkSync(join(target, 'release-x'), join(root, 'alias'), 'dir')
    // Create the target after the link so the alias is resolved by realpath.
    mkdirSync(join(target, 'release-x'))
    assert.throws(() => resolvePackOut({ JARVIS_PACK_OUT: join(root, 'alias') }, options), /JARVIS_PACK_OUT/)
    symlinkSync(root, join(target, 'release-outside'), 'dir')
    assert.throws(() => resolvePackOut({ JARVIS_PACK_OUT: 'release-outside' }, options), /JARVIS_PACK_OUT/)
  })
  test('dangling redirects and link loops fail closed', () => {
    const root = fresh()
    symlinkSync(join(repo, 'not-created'), join(root, 'dangling'), 'dir')
    assert.throws(() => out(join(root, 'dangling', 'tail')), /cannot resolve output symlink/)
    symlinkSync(join(root, 'loop'), join(root, 'loop'), 'dir')
    assert.throws(() => out(join(root, 'loop', 'tail')), /ELOOP/)
  })
  test('relative repoRoot and a non-existing external tail resolve correctly', () => {
    const options = { repoRoot: '.' }
    assert.equal(resolvePackOut({ JARVIS_PACK_OUT: join(process.cwd(), 'release-check') }, options), 'release-check')
    const external = join(fresh(), 'missing', 'deep', 'output')
    assert.equal(resolvePackOut({ JARVIS_PACK_OUT: external }, options), external)
  })
  test('Windows containment is case-insensitive and absolute output survives downstream path construction', () => {
    const options = { repoRoot: 'C:\\Repo', platform: 'win32' }
    assert.equal(resolvePackOut({ JARVIS_PACK_OUT: 'c:\\REPO\\release-check' }, options), 'release-check')
    for (const v of ['c:\\repo', 'C:\\', 'c:\\REPO\\desktop']) {
      assert.throws(() => resolvePackOut({ JARVIS_PACK_OUT: v }, options), /JARVIS_PACK_OUT/)
    }
    const outDir = resolvePackOut({ JARVIS_PACK_OUT: 'D:\\builds\\jarvis' }, options)
    const c = applyWorkerConfig({}, { enabled: false, outDir, listLib: () => [] })
    assert.equal(c.directories.output, outDir)
    assert.equal(win32.normalize(`${outDir}/win-unpacked/resources/app.asar`), 'D:\\builds\\jarvis\\win-unpacked\\resources\\app.asar')
  })

})

describe('pin metadata (package.json extraMetadata)', () => {
  const worker = { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10', fileCount: 15, out: '/x' }
  test('carries exactly the three pin fields, nothing else', () => {
    assert.deepEqual(pinMetadata(worker, 1), { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10' })
  })
  test('refuses a protocol that is not the bridge EXPECTED_PROTOCOL, and malformed fields', () => {
    assert.throws(() => pinMetadata({ ...worker, protocol: 2 }, 1), /not the bridge's EXPECTED_PROTOCOL 1/)
    assert.throws(() => pinMetadata({ ...worker, manifestSha256: 'ABC' }, 1), /malformed/)
    assert.throws(() => pinMetadata({ ...worker, pythonVersion: '' }, 1), /malformed/)
  })
  test('flag on adds jarvisPythonWorker next to the version; flag off has no such key', () => {
    const pin = pinMetadata(worker, 1)
    assert.deepEqual(buildExtraMetadata('0.1.2', pin), { version: '0.1.2', [PIN_KEY]: pin })
    assert.deepEqual(buildExtraMetadata('0.1.2', null), { version: '0.1.2' })
    assert.equal(PIN_KEY in buildExtraMetadata('0.1.2', null), false)
  })
})

describe('the bridge reads its pin from its own package.json', () => {
  const { loadPinDefault, pinFromPackageJson } = require('./lib/python-backend.cjs')
  const good = { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10' }
  const read = (pkg) => () => (typeof pkg === 'string' ? pkg : JSON.stringify(pkg))
  test('valid metadata gives the pin', () => assert.deepEqual(loadPinDefault(read({ name: 'x', jarvisPythonWorker: good })), good))
  test('missing, malformed or extra fields give null', () => {
    const cases = [
      { name: 'x' }, { jarvisPythonWorker: null }, { jarvisPythonWorker: [] }, { jarvisPythonWorker: 'x' },
      { jarvisPythonWorker: { ...good, extra: 1 } }, { jarvisPythonWorker: { manifestSha256: good.manifestSha256, protocol: 1 } },
      { jarvisPythonWorker: { ...good, protocol: '1' } }, { jarvisPythonWorker: { ...good, manifestSha256: 5 } }, { jarvisPythonWorker: { ...good, pythonVersion: null } },
    ]
    for (const c of cases) assert.equal(loadPinDefault(read(c)), null, JSON.stringify(c))
    assert.equal(pinFromPackageJson(null), null)
  })
  test('unreadable or non-JSON package.json gives null', () => {
    assert.equal(loadPinDefault(() => { throw new Error('ENOENT') }), null)
    assert.equal(loadPinDefault(read('{not json')), null)
  })
  test('the default reads <app>/package.json (two levels above desktop/lib) and the repo one has no pin', () => {
    assert.equal(loadPinDefault(), null)
    const seen = []
    loadPinDefault((f) => { seen.push(f.replaceAll('\\', '/')); return '{}' })
    assert.match(seen[0], /\/package\.json$/)
    assert.equal(seen[0].endsWith('/desktop/lib/../../package.json') || !seen[0].includes('/lib/'), true)
  })
  test('a packaged bridge with no metadata reports packaged', async () => {
    const { createPythonBackend } = require('./lib/python-backend.cjs')
    const b = createPythonBackend({ enabled: true, isPackaged: true, resourcesPath: '/nowhere', loadPin: () => loadPinDefault(read({})), log: () => {} })
    assert.deepEqual(await b.start(), { ok: false, reason: 'packaged' })
  })
})

describe('electron-builder config', () => {
  const base = { directories: { output: 'release', buildResources: 'desktop/build' }, files: ['package.json', 'desktop/lib/*.cjs'], extraResources: [{ from: 'a', to: 'b' }], afterPack: 'x' }
  const listLib = () => ['a.cjs', 'python-worker-pin.cjs', 'z.cjs']
  test('flag off: no worker, the source-tree pin is excluded, output unchanged', () => {
    const c = applyWorkerConfig(base, { enabled: false, workerOut: 'desktop/python-worker-build', outDir: 'release', listLib })
    assert.deepEqual(c.files, ['package.json', 'desktop/lib/a.cjs', 'desktop/lib/z.cjs', `!${PIN_IN_ASAR}`])
    assert.deepEqual(c.extraResources, base.extraResources)
    assert.deepEqual(c.directories, base.directories)
    assert.ok(!c.files.some((f) => typeof f === 'object'))
  })
  test('flag on: no FileSet and no pin module, exclusion present, worker folder added', () => {
    const c = applyWorkerConfig(base, { enabled: true, workerOut: 'desktop/python-worker-build-hardened', outDir: 'release', listLib })
    assert.ok(!c.files.some((f) => typeof f === 'object'))
    assert.ok(c.files.includes('!desktop/lib/python-worker-pin.cjs'))
    assert.ok(!c.files.includes('desktop/lib/*.cjs'), 'the glob is expanded')
    assert.ok(!c.files.includes(PIN_IN_ASAR), 'the source-tree pin is never listed')
    assert.ok(c.files.includes('desktop/lib/a.cjs') && c.files.includes('desktop/lib/z.cjs'))
    assert.deepEqual(c.extraResources, [...base.extraResources, { from: 'desktop/python-worker-build-hardened', to: 'python-worker' }])
  })
  test('JARVIS_PACK_OUT sets directories.output without touching the input', () => {
    const c = applyWorkerConfig(base, { enabled: false, outDir: 'release-hardened', listLib })
    assert.equal(c.directories.output, 'release-hardened')
    assert.equal(c.directories.buildResources, 'desktop/build')
    assert.equal(base.directories.output, 'release')
    assert.deepEqual(base.files, ['package.json', 'desktop/lib/*.cjs'])
  })
  test('the default lib listing is the real desktop/lib without the pin', () => {
    const c = applyWorkerConfig(base, { enabled: false, outDir: 'release' })
    const libs = c.files.filter((f) => typeof f === 'string' && f.startsWith('desktop/lib/'))
    assert.ok(libs.includes('desktop/lib/python-backend.cjs') && libs.includes('desktop/lib/worker-integrity.cjs'))
    assert.ok(!libs.includes(PIN_IN_ASAR))
    assert.ok(libs.every((f) => f.endsWith('.cjs') && !f.includes('*')))
  })
  test('the leftover-pin notice says it is inert and not deleted', () => assert.match(LEFTOVER_PIN_NOTICE, /inert.*not deleted/))
})

describe('afterPack hook (fakes)', () => {
  const pin = { manifestSha256: 'c'.repeat(64), protocol: 1, pythonVersion: '3.12.10' }
  const ctx = { appOutDir: '/out/win-unpacked' }
  const mk = (over = {}) => {
    const calls = []
    const hook = makeAfterPack({
      baseHook: async () => calls.push('base'),
      enabled: true, pin, expectedProtocol: EXPECTED_PROTOCOL,
      verifyWorker: (a) => { calls.push(['verify', a]); return { ok: true } },
      checkAsar: (a) => { calls.push(['asar', a]); return 'ok' },
      log: () => {},
      ...over,
    })
    return { hook, calls }
  }
  test('runs the existing hook first, then verifies with the bridge protocol and the pin', async () => {
    const { hook, calls } = mk()
    await hook(ctx)
    assert.equal(calls[0], 'base')
    const [, v] = calls[1]
    assert.equal(v.expectedProtocol, EXPECTED_PROTOCOL)
    assert.equal(v.pin, pin)
    assert.match(v.root.replaceAll('\\', '/'), /\/out\/win-unpacked\/resources\/python-worker$/)
    assert.match(v.resourcesPath.replaceAll('\\', '/'), /\/out\/win-unpacked\/resources$/)
    assert.equal(calls[2][1].pin, pin)
  })
  test('a failed verification aborts (throws) after the base hook', async () => {
    const { hook, calls } = mk({ verifyWorker: () => ({ ok: false, reason: 'hash:python.exe' }) })
    await assert.rejects(hook(ctx), /before any target was built: hash:python\.exe/)
    assert.equal(calls[0], 'base')
  })
  test('a failing base hook stops everything', async () => {
    const calls = []
    const { hook } = mk({ baseHook: async () => { throw new Error('icon') }, verifyWorker: () => calls.push('v') })
    await assert.rejects(hook(ctx), /icon/)
    assert.deepEqual(calls, [])
  })
  test('flag off: no worker verification, asar must hold no pin', async () => {
    const { hook, calls } = mk({ enabled: false, pin: null })
    await hook(ctx)
    assert.deepEqual(calls.map((c) => (Array.isArray(c) ? c[0] : c)), ['base', 'asar'])
    assert.equal(calls[1][1].pin, null)
  })
  test('protocol mismatch between the Python-derived pin and the bridge fails the real verifier (afterPack path)', async () => {
    const root = fresh()
    const res = join(root, 'win-unpacked', 'resources')
    mkdirSync(join(res, 'python-worker'), { recursive: true })
    writeFileSync(join(res, 'python-worker', 'python.exe'), 'x')
    const manifest = buildManifest({
      files: [{ path: 'python.exe', sha256: sha256Hex(Buffer.from('x')), size: 1 }], protocol: EXPECTED_PROTOCOL + 1,
      pkg: { name: 'jarvis_backend', version: '1' }, sourceRevision: {}, python: { version: '3.12.10' }, tool: {},
    })
    const bytes = Buffer.from(canonicalJson(manifest))
    writeFileSync(join(res, 'python-worker', 'worker-manifest.json'), bytes)
    const mismatched = { manifestSha256: sha256Hex(bytes), protocol: EXPECTED_PROTOCOL + 1, pythonVersion: '3.12.10' }
    const hook = makeAfterPack({ baseHook: async () => {}, enabled: true, pin: mismatched, expectedProtocol: EXPECTED_PROTOCOL, verifyWorker, checkAsar: () => 'ok', log: () => {} })
    await assert.rejects(hook({ appOutDir: join(root, 'win-unpacked') }), /failed verification before any target was built: pin/)
  })
})

describe('checkAsarPin (fakes)', () => {
  const asar = '/o/resources/app.asar'
  const pin = { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10' }
  const io = (hasModule, meta) => ({ exists: () => true, list: () => (hasModule ? ['package.json', PIN_IN_ASAR] : ['package.json']), readPackageJson: () => meta })
  test('flag on: package.json carries exactly the pin, and no pin module is inside', () => {
    assert.equal(checkAsarPin({ asarPath: asar, pin, ...io(false, { version: '1', [PIN_KEY]: { ...pin } }) }), 'pin in package.json matches')
    assert.throws(() => checkAsarPin({ asarPath: asar, pin, ...io(false, { version: '1' }) }), /is not the pin of this build/)
    assert.throws(() => checkAsarPin({ asarPath: asar, pin, ...io(false, { [PIN_KEY]: { ...pin, manifestSha256: 'b'.repeat(64) } }) }), /is not the pin of this build/)
    assert.throws(() => checkAsarPin({ asarPath: asar, pin, ...io(false, { [PIN_KEY]: { ...pin, extra: 1 } }) }), /is not the pin of this build/)
    assert.throws(() => checkAsarPin({ asarPath: asar, pin, ...io(true, { [PIN_KEY]: pin }) }), /no pin module may ship/)
    assert.throws(() => checkAsarPin({ asarPath: asar, pin, exists: () => false }), /not found/)
  })
  test('flag off: no pin module and no jarvisPythonWorker key', () => {
    assert.equal(checkAsarPin({ asarPath: asar, pin: null, ...io(false, { version: '1' }) }), 'no pin in asar')
    assert.throws(() => checkAsarPin({ asarPath: asar, pin: null, ...io(true, {}) }), /no pin module may ship/)
    assert.throws(() => checkAsarPin({ asarPath: asar, pin: null, ...io(false, { [PIN_KEY]: pin }) }), /not being packed/)
    assert.equal(checkAsarPin({ asarPath: asar, pin: null, exists: () => false }), 'no asar to check')
  })
})

describe('pack.mjs wiring (static)', () => {
  const src = readFileSync(new URL('./scripts/pack.mjs', import.meta.url), 'utf8')
  test('uses the validated out dirs, the bridge protocol, the afterPack hook, and no release/ literals in code', () => {
    assert.match(src, /resolvePackOut\(process\.env\)/)
    assert.match(src, /resolveWorkerOut\(process\.env\)/)
    assert.match(src, /config\.afterPack = makeAfterPack\(/)
    assert.match(src, /assertProtocolMatch\(parseProtocol\(/)
    assert.match(src, /expectedProtocol: bridgeProtocol\(\)/)
    const code = src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
    assert.doesNotMatch(code, /release\/(win-unpacked|builder-overrides)/)
    assert.doesNotMatch(code, /stagePin|pinDir|staging/)
    assert.match(code, /extraMetadata: buildExtraMetadata\(version, workerPin\)/)
  })
  test('the success line comes after afterPack, the post-build check and the asar check', () => {
    const i = src.indexOf('await build(')
    assert.ok(i > 0 && src.indexOf('verifyWorker({', i) > i && src.indexOf('checkAsarPin({', i) > i && src.indexOf('verified in', i) > src.indexOf('checkAsarPin({', i))
  })
})

describe('repository hygiene', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

  test('.gitignore ignores the stale pin staging folder', () => {
    const lines = read('../.gitignore').split('\n')
    assert.ok(lines.includes('desktop/python-worker-pin-staging/'))
  })

  // Tiny scanner: reports a line-initial block-comment opener seen while already inside a block comment.
  // Skips quotes, template text, line comments and (after an operator/open bracket) regex literals.
  const nestedOpeners = (src) => {
    const found = []
    let i = 0
    let inBlock = false
    let prev = ''
    while (i < src.length) {
      const c = src[i]
      const two = src.slice(i, i + 2)
      if (inBlock) {
        if (two === '*/') {
          inBlock = false
          i += 2
        } else {
          if (two === '/*' && /(^|\n)[ \t]*$/.test(src.slice(Math.max(0, i - 80), i))) found.push(i) // line-initial opener; prose globs like lib/*.cjs are fine
          i += 1
        }
        continue
      }
      if (two === '/*') {
        inBlock = true
        i += 2
      } else if (two === '//') i = src.indexOf('\n', i) === -1 ? src.length : src.indexOf('\n', i)
      else if (c === "'" || c === '"' || c === '`') {
        i += 1
        while (i < src.length && src[i] !== c && (c === '`' || src[i] !== '\n')) i += src[i] === '\\' ? 2 : 1
        i += 1
        prev = c
      } else if (c === '/' && /[(,=:[!&|?{};]|^$/.test(prev)) {
        i += 1
        while (i < src.length && src[i] !== '/' && src[i] !== '\n') i += src[i] === '\\' ? 2 : src[i] === '[' ? (src.indexOf(']', i) - i + 1 || 1) : 1
        i += 1
        prev = '/'
      } else {
        if (!/\s/.test(c)) prev = c
        i += 1
      }
    }
    return found
  }

  test('the scanner flags a nested opener and ignores globs in strings', () => {
    assert.equal(nestedOpeners('/**\n/** inner */\nconst a = 1').length, 1)
    assert.equal(nestedOpeners("/** ok */\nconst g = 'desktop/lib/*.cjs' // a /* b\nconst r = /a\\/*b/\n").length, 0)
  })

  test('no worker script or lib file has a block comment opened inside a block comment', () => {
    for (const f of ['scripts/pack-python-worker.mjs', 'scripts/bundle-python-worker.mjs', 'scripts/python-worker-zip.mjs', 'scripts/python-worker-live-win.mjs', 'lib/python-backend.cjs', 'lib/worker-integrity.cjs']) {
      assert.deepEqual(nestedOpeners(read(f)), [], f)
    }
  })
})
