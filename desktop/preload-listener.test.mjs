import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
test('listener hook accepts only boolean state and removes its listener', () => {
  let api, listener, removed
  const ipcRenderer = {
    on: (channel, fn) => { assert.equal(channel, 'jarvis:ar-listener'); listener = fn },
    removeListener: (channel, fn) => { assert.equal(channel, 'jarvis:ar-listener'); removed = fn },
  }
  const source = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8')
  const load = vm.runInThisContext(`(function(require, process) {${source}\n})`)
  load((name) => name === 'electron' ? { contextBridge: { exposeInMainWorld: (_name, value) => { api = value } }, ipcRenderer } : require(name), { argv: [], platform: 'linux', versions: {} })
  assert.ok(Object.isFrozen(api.alwaysReady))
  const received = []
  const off = api.alwaysReady.onListener((value) => received.push(value))
  for (const payload of [null, {}, { listening: 'true' }, { listening: 1 }, { listening: true }, { listening: false }]) listener({}, payload)
  assert.deepEqual(received, [true, false])
  off()
  assert.equal(removed, listener)
})
