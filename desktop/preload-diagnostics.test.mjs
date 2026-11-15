import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

function loadPreload() {
  const calls = []
  let exposed
  const electron = {
    contextBridge: { exposeInMainWorld: (_n, api) => (exposed = api) },
    ipcRenderer: { invoke: (...a) => (calls.push(a), Promise.resolve(null)), send: () => {}, on: () => {}, removeListener: () => {} },
  }
  const src = readFileSync(path.join(HERE, 'preload.cjs'), 'utf8')
  const fn = vm.runInThisContext(`(function (require, process) {${src}\n})`)
  fn((id) => (id === 'electron' ? electron : require(id)), { argv: [], platform: 'linux', versions: {} })
  return { exposed, calls }
}

test('diagnostics exposes exactly validateSnapshot on the named channel', async () => {
  const { exposed, calls } = loadPreload()
  assert.deepEqual(Object.keys(exposed.diagnostics), ['validateSnapshot'])
  assert.ok(Object.isFrozen(exposed.diagnostics))
  const snap = { dtcs: ['P0299'] }
  await exposed.diagnostics.validateSnapshot(snap)
  assert.deepEqual(calls, [['jarvis:diagnostics-validate-snapshot', snap]])
  assert.equal(exposed.diagnostics.request, undefined)
  assert.equal(exposed.diagnostics.invoke, undefined)
})

test('renderer cannot select a Python method or IPC channel through diagnostics', async () => {
  const { exposed, calls } = loadPreload()
  assert.ok(Object.isFrozen(exposed))
  for (const key of ['ipcRenderer', 'invoke', 'send', 'request', 'python', 'require', 'process']) {
    assert.equal(exposed[key], undefined, key)
  }
  assert.throws(() => { exposed.diagnostics.invoke = () => {} }, TypeError)
  await exposed.diagnostics.validateSnapshot({ method: 'shutdown', params: {} }, 'jarvis:garage')
  assert.equal(calls[0][0], 'jarvis:diagnostics-validate-snapshot')
  assert.equal(calls[0].length, 2)
})
