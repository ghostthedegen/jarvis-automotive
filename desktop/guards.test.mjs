// The checks that keep packaging and the Windows scripts on what they mean to
// touch: scripts/build-manifest.mjs (no stale interface in a package) and
// desktop/scripts/test-guard.mjs (no test ever removes or replaces an install
// it did not make).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MANIFEST, sourceState, verifyDist, writeManifest } from '../scripts/build-manifest.mjs'
import {
  checkDevBuild,
  checkTestBuild,
  checkTestCleanup,
  checkTestInstallDir,
  checkTestInstaller,
  protectedDirs,
} from './scripts/test-guard.mjs'

// ------------------------------------------------------------ build manifest

/** A fresh repository with a source file and a built dist/ (ignored), in its own folder. */
function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-manifest-test-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'test')
  writeFileSync(path.join(dir, '.gitignore'), 'dist/\n')
  writeFileSync(path.join(dir, 'app.ts'), 'export const a = 1\n')
  git('add', '.')
  git('commit', '-qm', 'one')
  const dist = path.join(dir, 'dist')
  mkdirSync(path.join(dist, 'assets'), { recursive: true })
  writeFileSync(path.join(dist, 'index.html'), '<script src="assets/app.js"></script>')
  writeFileSync(path.join(dist, 'assets', 'app.js'), 'const a = 1')
  return { dir, dist, git }
}

test('build manifest: a fresh build of the checked-out source packages', () => {
  const { dir, dist } = repo()
  const m = writeManifest(dist, sourceState(dir))
  assert.deepEqual(Object.keys(m.files), ['assets/app.js', 'index.html'])
  assert.equal(m.dirty, false)
  assert.equal(verifyDist(dist, sourceState(dir)).commit, m.commit)
})

test('build manifest: a dist/ with no manifest, from another commit, or from edited source is refused', () => {
  const { dir, dist, git } = repo()
  assert.throws(() => verifyDist(dist, sourceState(dir)), new RegExp(`no ${MANIFEST}`))

  writeManifest(dist, sourceState(dir))
  writeFileSync(path.join(dir, 'app.ts'), 'export const a = 2\n')
  assert.throws(() => verifyDist(dist, sourceState(dir)), /built from different source/, 'edited after the build')
  git('commit', '-qam', 'two')
  assert.throws(() => verifyDist(dist, sourceState(dir)), /was built from commit [0-9a-f]{12}, not the checked-out/, 'a newer commit')

  writeManifest(dist, sourceState(dir))
  writeFileSync(path.join(dir, 'new.ts'), 'export {}\n')
  assert.throws(() => verifyDist(dist, sourceState(dir)), /different source/, 'a new untracked file counts')
})

test('build manifest: an incomplete or altered dist/ is refused', () => {
  const { dir, dist } = repo()
  writeManifest(dist, sourceState(dir))
  writeFileSync(path.join(dist, 'assets', 'app.js'), 'const a = 999')
  assert.throws(() => verifyDist(dist, sourceState(dir)), /changed since it was built: assets\/app\.js/)

  writeManifest(dist, sourceState(dir))
  writeFileSync(path.join(dist, 'assets', 'stale.js'), 'old')
  assert.throws(() => verifyDist(dist, sourceState(dir)), /files the build did not make: assets\/stale\.js/)

  // A file the build made that is no longer there.
  const m = writeManifest(dist, sourceState(dir))
  m.files['assets/chunk.js'] = 'e3b0'
  writeFileSync(path.join(dist, MANIFEST), JSON.stringify(m))
  assert.throws(() => verifyDist(dist, sourceState(dir)), /incomplete: assets\/chunk\.js missing/)
})

test('build manifest: a build that did not produce index.html writes no manifest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-manifest-test-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir })
  mkdirSync(path.join(dir, 'dist'))
  assert.throws(() => writeManifest(path.join(dir, 'dist'), sourceState(dir)), /no index\.html/)
})

// ------------------------------------------------------------- test guards

const LOCAL = 'C:\\Users\\me\\AppData\\Local'
const TEST_DIR = `${LOCAL}\\Programs\\JARVIS-Update-Test`
const testInfo = { name: 'JARVIS Update Test', appId: 'ai.jarvis.automotive.updatetest', channel: 'test' }

test('update test: only a test-identity, test-channel build and installer are used', () => {
  assert.equal(checkTestBuild(testInfo), null)
  assert.match(checkTestBuild({ name: 'JARVIS', appId: 'ai.jarvis.automotive', channel: '' }), /not the "JARVIS Update Test" test identity/)
  assert.match(checkTestBuild({ ...testInfo, channel: 'stable' }), /"stable" channel, not "test"/)
  assert.match(checkTestBuild(null), /no build-info/)
  assert.equal(checkTestInstaller('JARVIS Update Test'), null)
  assert.match(checkTestInstaller('JARVIS'), /for "JARVIS", not "JARVIS Update Test"/)
  assert.match(checkTestInstaller(''), /no product name/)
})

test('update test: installs only into its own folder', () => {
  assert.equal(checkTestInstallDir(TEST_DIR, LOCAL), null)
  for (const dir of protectedDirs(LOCAL)) assert.ok(checkTestInstallDir(dir, LOCAL), dir)
  assert.ok(checkTestInstallDir('D:\\Elsewhere\\JARVIS-Update-Test', LOCAL))
})

test('update test: never uninstalls an install it did not make, or from anywhere unexpected', () => {
  const ok = { owned: true, dir: TEST_DIR, installDir: TEST_DIR, hasTestExe: true, localAppData: LOCAL }
  assert.equal(checkTestCleanup(ok), null)
  assert.equal(checkTestCleanup({ ...ok, dir: `${TEST_DIR}\\` }), null, 'a trailing separator is the same folder')
  assert.match(checkTestCleanup({ ...ok, owned: false }), /did not install it/, 'an install already there before the run')
  assert.match(checkTestCleanup({ ...ok, dir: `${LOCAL}\\Programs\\JARVIS-Dev` }), /protected folder/)
  assert.match(checkTestCleanup({ ...ok, dir: `${LOCAL}\\Programs\\JARVIS` }), /protected folder/)
  assert.match(checkTestCleanup({ ...ok, dir: 'D:\\Other' }), /registered at D:\\Other, not/)
  assert.match(checkTestCleanup({ ...ok, dir: `${TEST_DIR}\n${TEST_DIR}` }), /registered at/, 'two registrations: unclear, refused')
  assert.match(checkTestCleanup({ ...ok, hasTestExe: false }), /does not hold JARVIS-Update-Test\.exe/)
  assert.match(checkTestCleanup({ ...ok, dir: '' }), /nothing is registered/)
})

test('install-dev: JARVIS (Dev) takes only a local JARVIS build of the source as it is now', () => {
  const source = { commit: 'a'.repeat(40), fingerprint: 'f1' }
  const dev = { name: 'JARVIS', appId: 'ai.jarvis.automotive', channel: '', commit: source.commit, source: 'f1' }
  assert.equal(checkDevBuild(dev, source), null)
  assert.match(checkDevBuild({ ...dev, ...testInfo }, source), /not JARVIS — probably left by the update test/)
  assert.match(checkDevBuild({ ...dev, channel: 'stable' }, source), /"stable"-channel build/)
  assert.match(checkDevBuild({ ...dev, commit: 'b'.repeat(40) }, source), /built from bbbbbbbbbbbb, not the checked-out/)
  assert.match(checkDevBuild({ ...dev, source: 'f0' }, source), /files have changed since/)
  assert.match(checkDevBuild(null, source), /no build-info/)
})
