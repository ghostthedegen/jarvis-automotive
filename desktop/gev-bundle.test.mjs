import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addBootScript, assertNoSecrets, bundleGev, copySource, readPin, treeFingerprint, verifyPin, walk } from './scripts/bundle-gev.mjs'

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

test('scratch dependencies are independent files', () => {
  const src = fresh()
  const dest = join(fresh(), 'copy')
  mkdirSync(join(src, 'node_modules'))
  writeFileSync(join(src, 'node_modules', 'dependency'), 'original')
  copySource(src, dest)
  writeFileSync(join(dest, 'node_modules', 'dependency'), 'changed')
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
