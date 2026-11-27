import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { addBootScript, assertNoSecrets, bundleGev, copySource, provenance, readPin, removeRestricted, treeFingerprint, verifyPin, walk } from './scripts/bundle-gev.mjs'
import { EXCLUDED, PATCHES, applyPatchText, applyPatches, isExcluded } from './scripts/vendor-gev.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VENDOR = join(ROOT, 'vendor/gods-eye-view')

const fresh = () => mkdtempSync(join(tmpdir(), 'jarvis-gev-bundle-'))

test('the boot script is added before every other script, and only the built files are touched', () => {
  const dir = fresh()
  const original = '<!DOCTYPE html><html><head>\n<meta charset="UTF-8"><script type="module" src="/assets/app.js"></script></head><body></body></html>'
  writeFileSync(join(dir, 'index.html'), original)
  writeFileSync(join(dir, 'other.txt'), 'unchanged')
  addBootScript(dir)
  const html = readFileSync(join(dir, 'index.html'), 'utf8')
  assert.equal(html, original.replace('<head>', '<head>\n  <script src="/jarvis-boot.js"></script>'))
  assert.deepEqual(walk(dir), ['index.html', 'jarvis-boot.js', 'other.txt'])
  assert.equal(readFileSync(join(dir, 'other.txt'), 'utf8'), 'unchanged')
  assert.ok(html.indexOf('/jarvis-boot.js') < html.indexOf('/assets/app.js'))
  assert.match(readFileSync(join(dir, 'jarvis-boot.js'), 'utf8'), /GEV_APP_BASE_URL = 'http:\/\/127\.0\.0\.1:9\/'/)
  const bad = fresh()
  writeFileSync(join(bad, 'index.html'), '<html></html>')
  assert.throws(() => addBootScript(bad), /no <head>/)
})

test('the dummy HTTP origin is excluded from the globe connection policy', async () => {
  const { createRequire } = await import('node:module')
  const { BROWSER_CSP } = createRequire(import.meta.url)('./lib/gev-protocol.cjs')
  const connect = BROWSER_CSP.split('; ').find((part) => part.startsWith('connect-src '))
  assert.equal(connect, "connect-src 'self' blob: data: https: wss: ws:")
  assert.notEqual(new URL('http://127.0.0.1:9/').origin, new URL('app://gev/').origin)
})

test('a key-shaped string anywhere in the client stops the build', () => {
  const dir = fresh()
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets/a.js'), 'const ok = "AIza"')
  assert.doesNotThrow(() => assertNoSecrets(dir))
  for (const [i, text] of ['k="' + 'AIza' + 'SyA1234567890abcdefghijklmnopqrstu"', 'pk.' + 'eyJ1IjoiYWJjZGVmZ2hpamtsbW5vcCJ9', 'CESIUM_ION_TOKEN=abc'].entries()) {
    writeFileSync(join(dir, `assets/b${i}.js`), text)
    assert.throws(() => assertNoSecrets(dir), /key-shaped/, text)
    writeFileSync(join(dir, `assets/b${i}.js`), 'clean')
  }
})

test('the pin names the audited commit and refuses a different checkout', () => {
  const pin = readPin()
  assert.equal(pin.commit, 'd011646')
  assert.match(pin.packageLockSha256, /^[0-9a-f]{64}$/)
  assert.match(pin.sourceTreeSha256, /^[0-9a-f]{64}$/)
  const other = fresh()
  writeFileSync(join(other, 'package-lock.json'), '{}')
  assert.throws(() => verifyPin(other, pin), /package-lock/)
  const real = process.env.JARVIS_GEV_SRC
  if (real) assert.equal(verifyPin(real, pin).commit, 'd011646')
})

test('the tree fingerprint changes with any file and ignores folder order', () => {
  const a = fresh()
  mkdirSync(join(a, 'src'))
  writeFileSync(join(a, 'src/x.js'), '1')
  const one = treeFingerprint(a)
  writeFileSync(join(a, 'src/y.js'), '2')
  assert.notEqual(treeFingerprint(a), one)
  assert.deepEqual(walk(join(a, 'src')), ['x.js', 'y.js'])
})


test('scratch and output cannot resolve inside the pinned checkout', async () => {
  const root = fresh()
  await assert.rejects(bundleGev({ src: root, out: join(fresh(), 'out'), scratchParent: root }), /inside the checkout/)
  await assert.rejects(bundleGev({ src: root, out: join(root, 'out') }), /inside the checkout/)
})

test('checkout dependencies are ignored and scratch install uses the lockfile with a scrubbed environment', () => {
  const src = fresh()
  const dest = join(fresh(), 'copy')
  mkdirSync(join(src, 'node_modules'))
  writeFileSync(join(src, 'node_modules', 'dependency'), 'original')
  let called = false
  copySource(src, dest, (command, args, options) => {
    called = true
    assert.equal(command, 'npm')
    assert.deepEqual(args, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
    assert.equal(options.cwd, dest)
    assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'PATH', 'npm_config_cache'])
    assert.ok(!existsSync(join(dest, 'node_modules')))
  })
  assert.ok(called)
  assert.equal(readFileSync(join(src, 'node_modules', 'dependency'), 'utf8'), 'original')
})

test('fingerprint includes root entry and other copied files', () => {
  const root = fresh()
  writeFileSync(join(root, 'index.html'), 'original')
  const original = treeFingerprint(root)
  writeFileSync(join(root, 'index.html'), 'changed')
  assert.notEqual(treeFingerprint(root), original)
  const changed = treeFingerprint(root)
  writeFileSync(join(root, 'style.css'), 'new')
  assert.notEqual(treeFingerprint(root), changed)
})

test('the build defaults to the vendored source and the vendored tree matches its pin', () => {
  const text = readFileSync(join(ROOT, 'desktop/scripts/bundle-gev.mjs'), 'utf8')
  assert.match(text, /src = resolve\(src \|\| VENDOR_DIR\)/)
  assert.match(text, /JARVIS_GEV_SRC \|\| undefined/)
  const pin = readPin()
  assert.equal(verifyPin(VENDOR, pin).commit, 'd011646')
  assert.match(pin.vendorTreeSha256, /^[0-9a-f]{64}$/)
  assert.notEqual(pin.vendorTreeSha256, pin.sourceTreeSha256)
})

test('build provenance comes from the fingerprint that matched, never from the folder path, and claims no byte-identical output', () => {
  const pin = readPin()
  const v = verifyPin(VENDOR, pin)
  assert.equal(v.source, 'vendor')
  assert.equal(v.inputTreeSha256, pin.vendorTreeSha256)
  // A tree anywhere on disk that matches the upstream fingerprint is an upstream checkout, whatever its path.
  const up = fresh()
  writeFileSync(join(up, 'package-lock.json'), '{"lock":1}')
  writeFileSync(join(up, 'index.html'), 'upstream')
  const upPin = { ...pin, packageLockSha256: createHash('sha256').update('{"lock":1}').digest('hex'), sourceTreeSha256: treeFingerprint(up) }
  const u = verifyPin(up, upPin)
  assert.equal(u.source, 'upstream-checkout')
  assert.equal(u.inputTreeSha256, upPin.sourceTreeSha256)
  writeFileSync(join(up, 'index.html'), 'edited')
  assert.throws(() => verifyPin(up, upPin), /does not match PIN/)
  const info = provenance(v, { removed: [], patched: ['a.js'], nodeVersion: 'v24.0.0' })
  assert.deepEqual(Object.keys(info).sort(), ['commit', 'inputTreeSha256', 'packageLockSha256', 'patched', 'removedRestricted', 'reproducibility', 'source', 'toolchain'])
  assert.equal(info.source, 'vendor')
  assert.deepEqual(info.toolchain, { node: 'v24.0.0' })
  assert.match(info.reproducibility, /not claimed byte-identical/)
  assert.equal(provenance(u, { removed: ['x'], patched: [] }).source, 'upstream-checkout')
  const text = readFileSync(join(ROOT, 'desktop/scripts/bundle-gev.mjs'), 'utf8')
  assert.ok(!/src === VENDOR_DIR/.test(text), 'the source label is not inferred from the path')
})

test('the vendored tree holds no restricted path, key file, install, test or oversized file', () => {
  for (const [rel] of EXCLUDED) assert.ok(!existsSync(join(VENDOR, rel)), `${rel} must not be vendored`)
  const files = walk(VENDOR)
  assert.ok(files.length > 1000)
  for (const f of files) {
    assert.ok(!isExcluded(f), f)
    assert.ok(!/(^|\/)(node_modules|dist|\.git|\.gev-cache|\.gev-logs)\//.test(f) && !/(^|\/)\.env/.test(f), f)
    assert.ok(!/local_data\/telegeography|public\/events|bhote-?koshi|nepal(EvidencePack|\.js)|cctv_ground_heights|quebec-cameras/i.test(f), f)
    assert.ok(!/\.(test|spec)\.m?js$/.test(f), f)
    assert.ok(statSync(join(VENDOR, f)).size < 50 * 1024 * 1024, f)
  }
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'DATA_SOURCES.md', 'package-lock.json', 'JARVIS-VENDOR.md']) assert.ok(files.includes(f), f)
  assert.match(readFileSync(join(VENDOR, 'LICENSE'), 'utf8'), /MIT License/)
  const note = readFileSync(join(VENDOR, 'JARVIS-VENDOR.md'), 'utf8')
  assert.match(note, /d011646553a98b1b622e67d2f4a9eddcc2dbb21b/)
  for (const [rel] of EXCLUDED) assert.ok(note.includes(rel.replace(/\/$/, '')), `${rel} is documented`)
})

test('restricted paths are removed from a scratch copy of a full checkout, and the stand-ins exist and say so', () => {
  const work = fresh()
  mkdirSync(join(work, 'public/events/bhote-koshi-2026'), { recursive: true })
  writeFileSync(join(work, 'public/events/bhote-koshi-2026/event.json'), '{}')
  mkdirSync(join(work, 'config'), { recursive: true })
  writeFileSync(join(work, 'config/cctv_sources.tallinn.json'), '[]')
  writeFileSync(join(work, 'config/keep.json'), '[]')
  const removed = removeRestricted(work)
  assert.deepEqual(removed.sort(), ['config/cctv_sources.tallinn.json', 'public/events'])
  assert.ok(existsSync(join(work, 'config/keep.json')))
  for (const f of ['plugin.mjs', 'bhoteKoshiEvent.js', 'bhoteKoshiLocator.js', 'bhoteKoshiPanelStore.js', 'BhoteKoshiPanel.js', 'nepalScenePresentation.js', 'unavailableLayer.js', 'submarineCablesBundledSource.js']) assert.ok(existsSync(join(ROOT, 'desktop/gev/vendor-stubs', f)), f)
  assert.match(readFileSync(join(ROOT, 'desktop/gev/vendor-stubs/submarineCablesBundledSource.js'), 'utf8'), /not included/)
  const keys = readFileSync(join(ROOT, '.gitignore'), 'utf8')
  for (const g of ['vendor/gods-eye-view/node_modules/', 'vendor/gods-eye-view/dist/', 'vendor/gods-eye-view/.env*']) assert.ok(keys.includes(g), g)
})

test('no Bhote Koshi or Nepal module or story text is vendored, every edit is applied, and the stand-in layers register unavailable', async () => {
  const files = walk(VENDOR)
  assert.deepEqual(files.filter((f) => /bhote|nepal/i.test(f)), [])
  assert.deepEqual(applyPatches(VENDOR), [], 'already applied: idempotent')
  for (const p of PATCHES) assert.ok(p.patched(readFileSync(join(VENDOR, p.file), 'utf8')), p.file)
  for (const f of ['src/scenes/recipes.js', 'src/stories/catalog.js', 'src/stories/storyMeta.js', 'src/data/dataCredits.js', 'src/tools/index.js', 'style.css']) {
    assert.doesNotMatch(readFileSync(join(VENDOR, f), 'utf8'), /bhote|koshi|nepal|geo-pera/i, f)
  }
  const { createUnavailableLayer } = await import(join(ROOT, 'desktop/gev/vendor-stubs/unavailableLayer.js'))
  const l = createUnavailableLayer('bhote-koshi-2026', 'x')
  assert.equal(l.id, 'bhote-koshi-2026')
  assert.equal(l.getStats().status, 'unavailable')
  assert.equal(l.getCinematicState(), null)
  await l.enable()
})

const patchFor = (file) => PATCHES.find((p) => p.file === file)
const RECIPES_SAMPLE = [
  "import { x } from '../x.js';\nimport { expandNepalEvidencePack } from './nepalEvidencePack.js';\n",
  'const BHOTE_KOSHI_NEPAL_BASE_RECIPE = Object.freeze({ a: 1 });\nconst BHOTE_KOSHI_NEPAL_BOOTSTRAP_RECIPE = 1;\n',
  'const EVENT_RECIPES = [BHOTE_KOSHI_NEPAL_BOOTSTRAP_RECIPE];\n\nconst PUBLIC_SCENE_RECIPES = [];\n',
  'export const SCENE_APPEND_RECIPES = BHOTE_KOSHI_NEPAL_APPEND_RECIPE\n  ? [BHOTE_KOSHI_NEPAL_APPEND_RECIPE]\n  : [];\n',
  "const T = new Set([\n  msg('Global Incident Context'),\n  msg('Nepal-Focused Globe Rotation'),\n  msg('Bhote Koshi Flood Path'),\n  msg('Final view'),\n]);\n",
].join('')

test('every upstream-file patch fails closed: unpatched sample is patched, patched is idempotent, a missing or doubled anchor throws', () => {
  const recipes = patchFor('src/scenes/recipes.js')
  const done = applyPatchText(recipes, RECIPES_SAMPLE)
  assert.ok(recipes.patched(done))
  assert.match(done, /const EVENT_RECIPES = \[\];/)
  assert.match(done, /Global Incident Context/)
  assert.doesNotMatch(done, /bhote|nepal/i)
  assert.equal(applyPatchText(recipes, done), done, 'idempotent')
  assert.throws(() => applyPatchText(recipes, 'export const unrelated = 1;\n'), /anchor/)
  assert.throws(() => applyPatchText(recipes, RECIPES_SAMPLE + "const BHOTE_KOSHI_NEPAL_BASE_RECIPE = Object.freeze({ b: 2 });\n"), /exactly once/)
  const css = patchFor('style.css')
  assert.equal(applyPatchText(css, "a{}\n@import './src/ui/styles/bhote-koshi.css';\nb{}\n"), 'a{}\nb{}\n')
  assert.throws(() => applyPatchText(css, "a{}\n/* the import moved: bhote-koshi */\n"), /anchor/)
  const locale = patchFor('src/i18n/locales/de.json')
  const out = applyPatchText(locale, JSON.stringify({ Keep: 'a', 'Bhote Koshi Flood Path': 'b', 'Nepal Flood Incident': 'c' }, null, 2) + '\n')
  assert.deepEqual(JSON.parse(out), { Keep: 'a' })
  for (const p of PATCHES) assert.ok(p.patched(applyPatchText(p, p.file.endsWith('.json') ? '{}\n' : readFileSync(join(VENDOR, p.file), 'utf8'))), p.file)
  for (const p of PATCHES.filter((q) => !q.file.endsWith('.json') && q.file !== 'style.css')) assert.throws(() => applyPatchText(p, 'export const unrelated = 1;\nbhote\n'), /anchor|patched form/, p.file)
})

test('a cut patch throws on a missing or duplicated END anchor, and ignores an end anchor that sits before the start', () => {
  const recipes = patchFor('src/scenes/recipes.js')
  const noEnd = RECIPES_SAMPLE.replace('const PUBLIC_SCENE_RECIPES = [', 'const OTHER = [')
  assert.throws(() => applyPatchText(recipes, noEnd), /\(end\)/)
  const twoEnds = RECIPES_SAMPLE.replace('const PUBLIC_SCENE_RECIPES = [];\n', 'const PUBLIC_SCENE_RECIPES = [];\nconst PUBLIC_SCENE_RECIPES = [];\n')
  assert.throws(() => applyPatchText(recipes, twoEnds), /exactly once: recipes\.js event recipes \(end\)/)
  const early = 'const PUBLIC_SCENE_RECIPES = [];\n' + RECIPES_SAMPLE
  assert.ok(recipes.patched(applyPatchText(recipes, early)))
})

test('applyPatches throws when a patch target is missing, and reports only the files it changed', () => {
  const root = fresh()
  assert.throws(() => applyPatches(root), /patch target missing/)
  mkdirSync(join(root, 'sub'), { recursive: true })
  writeFileSync(join(root, 'sub/a.css'), 'x @import y z')
  const one = [{ file: 'sub/a.css', patched: (t) => !t.includes('@import'), apply: (t) => t.replace('@import y ', '') }]
  assert.deepEqual(applyPatches(root, one), ['sub/a.css'])
  assert.deepEqual(applyPatches(root, one), [])
  const broken = [{ file: 'sub/a.css', patched: () => false, apply: (t) => t }]
  assert.throws(() => applyPatches(root, broken), /did not reach/)
})
