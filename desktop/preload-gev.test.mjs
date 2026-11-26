import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

function loadPreload(env) {
  const calls = []
  const listeners = new Map()
  let exposed
  const electron = {
    contextBridge: { exposeInMainWorld: (_n, api) => (exposed = api) },
    ipcRenderer: {
      invoke: (...a) => (calls.push(a), Promise.resolve(null)),
      send: () => {},
      on: (ch, fn) => listeners.set(ch, fn),
      removeListener: (ch) => listeners.delete(ch),
    },
  }
  const src = readFileSync(path.join(HERE, 'preload.cjs'), 'utf8')
  const fn = vm.runInThisContext(`(function (require, process) {${src}\n})`)
  fn((id) => (id === 'electron' ? electron : require(id)), { argv: [], platform: 'linux', versions: {}, env })
  return { exposed, calls, listeners }
}

const BASELINE = ['isDesktop', 'platform', 'versions', 'bridgeUrl', 'bridgeKey', 'openExternal', 'log', 'voice', 'garage', 'diagnostics', 'gev', 'alwaysReady', 'exit', 'startup', 'closeToTray', 'ai', 'voiceprint', 'updates']

test('the gev bridge is always the same frozen object, whatever JARVIS_GEV says', () => {
  for (const env of [undefined, {}, { JARVIS_GEV: '0' }, { JARVIS_GEV: 'true' }, { JARVIS_GEV: ' 1' }, { JARVIS_GEV: '1' }]) {
    const { exposed } = loadPreload(env)
    assert.deepEqual(Object.keys(exposed), BASELINE)
    assert.deepEqual(Object.keys(exposed.gev), ['call', 'onState'])
    assert.ok(Object.isFrozen(exposed.gev) && Object.isFrozen(exposed))
  }
})

test('gev: exactly call and onState, on the one channel', async () => {
  const { exposed, calls, listeners } = loadPreload({ JARVIS_GEV: '1' })
  await exposed.gev.call({ action: 'status' })
  await exposed.gev.call('not an object')
  await exposed.gev.call(null)
  assert.deepEqual(calls, [['jarvis:gev', { action: 'status' }], ['jarvis:gev', {}], ['jarvis:gev', {}]])
  for (const k of ['invoke', 'send', 'ipcRenderer', 'channel']) assert.equal(exposed.gev[k], undefined, k)
  let seen
  const off = exposed.gev.onState((s) => (seen = s))
  listeners.get('jarvis:gev-state')({}, { phase: 'ready' })
  assert.deepEqual(seen, { phase: 'ready' })
  off()
  assert.equal(listeners.has('jarvis:gev-state'), false)
  assert.equal(typeof exposed.gev.onState('nope'), 'function')
})

test('preload.cjs reads no environment for the globe', () => {
  assert.ok(!/JARVIS_GEV/.test(readFileSync(path.join(HERE, 'preload.cjs'), 'utf8')))
})
