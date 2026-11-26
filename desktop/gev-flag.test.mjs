import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fakeElectron } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { init } = require('./lib/gev.cjs')
const main = readFileSync(new URL('./main.cjs', import.meta.url), 'utf8')

test('anything but exactly "1" leaves the globe inert: no handler, no view, no listener', () => {
  for (const value of [undefined, '', '0', 'true', 'yes', ' 1', '1 ', '01', 'on', 1]) {
    const f = fakeElectron()
    const env = value === undefined ? {} : { JARVIS_GEV: value }
    assert.equal(init({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, env }), null, String(value))
    assert.equal(f.handles.size, 0)
    assert.equal(f.appOn.size, 0)
    assert.equal(f.views.length, 0)
  }
  assert.equal(init({ electron: fakeElectron().electron, getWindow: () => null, isTrusted: () => true, env: undefined }), null)
})

test('with the flag on it registers exactly one channel and creates no view until asked', () => {
  const f = fakeElectron()
  const gev = init({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, env: { JARVIS_GEV: '1' }, log: () => {} })
  assert.ok(gev)
  assert.deepEqual([...f.handles.keys()], ['jarvis:gev'])
  assert.deepEqual([...f.appOn.keys()], ['before-quit'])
  assert.equal(f.views.length, 0)
})

test('main.cjs loads the globe only behind the flag, once, and nothing else mentions it', () => {
  const hits = main.split("require('./lib/gev.cjs')")
  assert.equal(hits.length, 2)
  const line = main.split('\n').find((l) => l.includes("./lib/gev.cjs"))
  assert.ok(line.trimStart().startsWith("if (process.env.JARVIS_GEV === '1') require('./lib/gev.cjs')"))
  assert.equal(main.split('JARVIS_GEV').length, 2)
  assert.ok(!/\bgev\b|gev\.cjs|god's eye/i.test(main.replace(line, '')), 'no other gev text in main.cjs')
})

test('the mic and wake files are not touched by the globe', () => {
  for (const f of ['lib/wake.cjs', 'lib/voice.cjs', 'lib/window-control.cjs', 'always-ready.js', 'lib/security.cjs', 'lib/config.cjs', 'lib/credentials.cjs']) {
    assert.ok(!/\bgev\b|gev\.cjs|god's eye/i.test(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')), f)
  }
})

test('test hooks load only for a run started with --always-ready-test, and evaluate nothing they were handed', () => {
  const src = readFileSync(new URL('./lib/gev-selftest.cjs', import.meta.url), 'utf8')
  assert.ok(!/\beval\(|new Function|executeJavaScript\(\s*(?:cmd|String\(cmd)/.test(src), 'only fixed probes run in the page')
  assert.ok(/\.includes\(cmd\?\.cmd\)/.test(src), 'only named commands are accepted')
  const gev = readFileSync(new URL('./lib/gev.cjs', import.meta.url), 'utf8')
  assert.ok(/if \(testDir\) require\('\.\/gev-selftest\.cjs'\)/.test(gev))
  const f = fakeElectron()
  const g = init({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, env: { JARVIS_GEV: '1' }, dir: '', argv: ['JARVIS.exe'], log: () => {} })
  assert.ok(g)
  assert.ok(![...Object.keys(require.cache)].some((k) => k.endsWith('gev-selftest.cjs')), 'not loaded without the flag')
})
