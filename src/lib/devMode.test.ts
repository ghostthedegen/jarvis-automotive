import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEVELOPER_MODE_KEY, loadDeveloperMode, saveDeveloperMode } from './devMode'

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

test('developer mode is off when nothing has been saved', () => {
  assert.equal(loadDeveloperMode(memory()), false)
  assert.equal(loadDeveloperMode(null), false)
})

test('developer mode survives a restart', () => {
  const s = memory()
  saveDeveloperMode(true, s)
  assert.equal(s.getItem(DEVELOPER_MODE_KEY), 'on')
  assert.equal(loadDeveloperMode(s), true)
  saveDeveloperMode(false, s)
  assert.equal(loadDeveloperMode(s), false)
})

test('an unreadable or odd stored value reads as off', () => {
  const s = memory()
  s.setItem(DEVELOPER_MODE_KEY, 'true')
  assert.equal(loadDeveloperMode(s), false)
  const broken = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('blocked')
    },
  }
  assert.equal(loadDeveloperMode(broken), false)
  assert.doesNotThrow(() => saveDeveloperMode(true, broken))
})

test('a blocked localStorage getter reads as off and does not throw', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError')
    },
  })
  try {
    assert.equal(loadDeveloperMode(), false)
    assert.doesNotThrow(() => saveDeveloperMode(true))
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})
