import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import wakeMod from './lib/wake.cjs'
import ready from './lib/always-ready.cjs'

const { createWakeListener, COOLDOWN_MS, EXIT_NO_RECOGNIZER } = wakeMod
const quiet = { info() {}, warn() {}, error() {} }
const tick = () => new Promise((r) => setImmediate(r))

/** A stand-in for JarvisWake.exe: records what it is told, says what the test says. */
function fakeListener() {
  const spawned = []
  const spawnImpl = (exe, args, opts) => {
    const p = new EventEmitter()
    p.exe = exe
    p.args = args
    p.opts = opts
    p.commands = []
    p.ended = false
    p.killed = false
    p.stdout = new EventEmitter()
    p.stderr = new EventEmitter()
    p.stdin = {
      write: (s) => p.commands.push(s.trim()),
      end: () => {
        p.ended = true
        // The real listener exits on end of input.
        setImmediate(() => p.emit('exit', 0, null))
      },
    }
    p.kill = () => {
      p.killed = true
      p.emit('exit', null, 'SIGTERM')
    }
    p.say = (obj) => p.stdout.emit('data', `${JSON.stringify(obj)}\n`)
    spawned.push(p)
    return p
  }
  return { spawned, spawnImpl }
}

test('always ready: one listener at a time, and it is hidden and owned by JARVIS', () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'C:\\JARVIS\\resources\\wake\\JarvisWake.exe', spawnImpl, log: quiet })
  w.start()
  w.start()
  w.start()
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].opts.windowsHide, true)
  assert.deepEqual(spawned[0].opts.stdio, ['pipe', 'pipe', 'pipe'])
  assert.equal(w.state().state, 'starting')
})

test('always ready: a wake phrase is reported once, and repeats inside the cooldown are not', () => {
  const { spawned, spawnImpl } = fakeListener()
  let t = 1_000_000
  const wakes = []
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet, onWake: (e) => wakes.push(e), now: () => t })
  w.start()
  const p = spawned[0]
  p.say({ event: 'mic', state: 'ok', device: 'Microphone Array' })
  assert.equal(w.state().state, 'listening')
  assert.equal(w.state().device, 'Microphone Array')
  p.say({ event: 'wake', phrase: 'hey jarvis', confidence: 0.91 })
  t += 1000
  p.say({ event: 'wake', phrase: 'hi jarvis', confidence: 0.88 })
  t += COOLDOWN_MS
  p.say({ event: 'wake', phrase: 'hi jarvis', confidence: 0.86 })
  assert.deepEqual(
    wakes.map((x) => x.phrase),
    ['hey jarvis', 'hi jarvis'],
  )
})

test('always ready: only the two wake phrases count; near misses, junk and long lines do nothing', () => {
  const { spawned, spawnImpl } = fakeListener()
  const wakes = []
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet, onWake: (e) => wakes.push(e) })
  w.start()
  const p = spawned[0]
  p.say({ event: 'wake', phrase: 'jarvis', confidence: 0.99 })
  p.say({ event: 'wake', phrase: 'okay jarvis', confidence: 0.99 })
  p.say({ event: 'near', phrase: 'hey jarvis', confidence: 0.4 })
  p.stdout.emit('data', 'not json\n')
  p.stdout.emit('data', `${'x'.repeat(10_000)}\n`)
  p.stdout.emit('data', `{"event":"wake","phrase":"hey jarvis"`) // half a line: not yet
  assert.equal(wakes.length, 0)
  p.stdout.emit('data', `,"confidence":0.9}\n`)
  assert.equal(wakes.length, 1)
})

test('always ready: locked or asleep releases the microphone until every reason has gone', () => {
  const { spawned, spawnImpl } = fakeListener()
  const wakes = []
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet, onWake: (e) => wakes.push(e) })
  w.start()
  const p = spawned[0]
  p.say({ event: 'mic', state: 'ok', device: 'Mic' })
  w.pause('locked')
  w.pause('asleep')
  assert.deepEqual(p.commands, ['pause'])
  assert.equal(w.state().state, 'paused')
  // A wake already on its way while paused is not acted on.
  p.say({ event: 'wake', phrase: 'hey jarvis', confidence: 0.9 })
  assert.equal(wakes.length, 0)
  w.resume('asleep')
  assert.deepEqual(p.commands, ['pause'])
  w.resume('locked')
  assert.deepEqual(p.commands, ['pause', 'resume'])
  p.say({ event: 'listening' })
  assert.equal(w.state().state, 'listening')
})

test('always ready: a pause asked for before the listener started applies from its start', () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.pause('locked')
  w.start()
  // On its command line, so the microphone is never opened first.
  assert.ok(spawned[0].args.includes('--paused'))
  assert.deepEqual(spawned[0].commands, [])
})

test('always ready: a listener restarted while locked starts paused; one started unlocked does not', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  assert.ok(!spawned[0].args.includes('--paused'))
  w.pause('locked')
  spawned[0].emit('exit', 1, null)
  await new Promise((r) => setTimeout(r, 1100))
  assert.equal(spawned.length, 2)
  assert.ok(spawned[1].args.includes('--paused'))
  await w.stop()
})

test('always ready: a wake still on its way after Stop Listening, or from a replaced listener, does nothing', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const wakes = []
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet, onWake: (e) => wakes.push(e) })
  w.start()
  const old = spawned[0]
  const stopping = w.stop()
  old.say({ event: 'wake', phrase: 'hey jarvis', confidence: 0.9 })
  await stopping
  w.start()
  // The first listener's last words arrive after the second has started.
  old.say({ event: 'wake', phrase: 'hey jarvis', confidence: 0.9 })
  assert.equal(wakes.length, 0)
  spawned[1].say({ event: 'wake', phrase: 'hi jarvis', confidence: 0.9 })
  assert.deepEqual(
    wakes.map((x) => x.phrase),
    ['hi jarvis'],
  )
  await w.stop()
})

test('always ready: the microphone counts as released only when the listener says so', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  w.pause('window')
  let released = false
  const waiting = w.micReleased(5000).then(() => {
    released = true
  })
  await tick()
  assert.equal(released, false, 'told to pause is not the same as having stopped')
  spawned[0].say({ event: 'paused' })
  await waiting
  assert.equal(released, true)
  await w.micReleased(5000) // already released: resolves at once
})

test('always ready: a hung listener is ended, so it cannot keep the microphone from the window', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  w.pause('window')
  await w.micReleased(5) // never acknowledged
  assert.equal(spawned[0].killed, true)
  assert.equal(w.running(), false, 'nothing is left holding it')
})

test('always ready: the claim waits for the hung listener to be gone, not just told to go', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  w.pause('window')
  spawned[0].kill = () => {
    spawned[0].killed = true // exits later, as a real process does
  }
  let released = false
  const waiting = w.micReleased(1, 5000).then(() => {
    released = true
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(spawned[0].killed, true)
  assert.equal(released, false, 'still running, so still waiting')
  spawned[0].emit('exit', null, 'SIGTERM')
  await waiting
  assert.equal(released, true)
})

test('always ready: with no listener running there is nothing to wait for', async () => {
  const { spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  await w.micReleased(5000)
})

test('always ready: microphone problems are states, not crashes', () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  const p = spawned[0]
  p.say({ event: 'mic', state: 'none', device: '' })
  assert.equal(w.state().state, 'no-microphone')
  p.say({ event: 'mic', state: 'blocked', device: '' })
  assert.equal(w.state().state, 'blocked')
  p.say({ event: 'mic', state: 'ok', device: 'USB Headset' })
  assert.equal(w.state().state, 'listening')
  assert.equal(w.state().device, 'USB Headset')
  assert.equal(spawned.length, 1)
})

test('always ready: stop asks politely, ends the lifeline, and resolves when it has gone', async () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  await w.stop()
  const p = spawned[0]
  assert.deepEqual(p.commands, ['quit'])
  assert.equal(p.ended, true)
  assert.equal(p.killed, false)
  assert.equal(w.state().state, 'off')
  assert.equal(w.running(), false)
  // Stopped on purpose: never restarted.
  await tick()
  assert.equal(spawned.length, 1)
})

test('always ready: a crashed listener comes back, and one that keeps crashing is given up on', async () => {
  const { spawned, spawnImpl } = fakeListener()
  let t = 0
  const timers = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms })
    return { unref() {} }
  }
  try {
    const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet, now: () => t })
    w.start()
    for (let i = 0; i < 5; i++) {
      spawned.at(-1).emit('exit', 1, null)
      assert.equal(w.state().state, 'starting')
      timers.shift().fn()
      t += 1000
    }
    assert.equal(spawned.length, 6)
    spawned.at(-1).emit('exit', 1, null)
    assert.equal(w.state().state, 'failed')
    assert.equal(timers.length, 0)
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})

test('always ready: no English recogniser is reported, not retried', () => {
  const { spawned, spawnImpl } = fakeListener()
  const w = createWakeListener({ exePath: 'x', spawnImpl, log: quiet })
  w.start()
  spawned[0].emit('exit', EXIT_NO_RECOGNIZER, null)
  assert.equal(w.state().state, 'unavailable')
  assert.equal(spawned.length, 1)
})

test('always ready: a listener that cannot be started is not a crash of JARVIS', () => {
  const w = createWakeListener({
    exePath: 'x',
    spawnImpl: () => {
      throw new Error('ENOENT')
    },
    log: quiet,
  })
  assert.doesNotThrow(() => w.start())
  assert.equal(w.state().state, 'starting')
  void w.stop()
})

test('always ready settings: off by default, only real booleans turn anything on', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-ar-'))
  const store = ready.createAlwaysReadyStore({ dir, log: quiet })
  assert.deepEqual(store.load(), { enabled: false, startWithWindows: false })
  writeFileSync(store.file, JSON.stringify({ enabled: 'yes', startWithWindows: 1 }))
  assert.deepEqual(store.load(), { enabled: false, startWithWindows: false })
  writeFileSync(store.file, '{ broken')
  assert.deepEqual(store.load(), { enabled: false, startWithWindows: false })
  assert.equal(store.save({ enabled: true, startWithWindows: false, extra: 'dropped' }), true)
  assert.deepEqual(store.load(), { enabled: true, startWithWindows: false })
  assert.equal(JSON.parse(readFileSync(store.file, 'utf8')).extra, undefined)
})

test('always ready settings: a folder that cannot be written keeps the old setting', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-ar-'))
  const blocker = path.join(dir, 'file')
  writeFileSync(blocker, '')
  const store = ready.createAlwaysReadyStore({ dir: path.join(blocker, 'sub'), log: quiet })
  assert.equal(store.save({ enabled: true }), false)
  assert.deepEqual(store.load(), { enabled: false, startWithWindows: false })
})

test('always ready: start with Windows runs this JARVIS.exe, in the tray, and is removed when off', () => {
  const calls = []
  let on = false
  const app = {
    setLoginItemSettings: (o) => {
      calls.push(o)
      on = o.openAtLogin
    },
    getLoginItemSettings: () => ({ openAtLogin: on }),
  }
  assert.equal(ready.applyStartWithWindows(app, true), true)
  assert.deepEqual(calls[0], { path: process.execPath, args: ['--background'], openAtLogin: true, enabled: true })
  assert.equal(ready.applyStartWithWindows(app, false), true)
  assert.equal(calls[1].openAtLogin, false)
})

test('always ready: the status says what is happening in plain words', () => {
  const off = { enabled: false, startWithWindows: false }
  const on = { enabled: true, startWithWindows: false }
  assert.equal(ready.describe(off, { state: 'listening' }, { listeningWanted: true }), 'Always Ready is off')
  assert.match(ready.describe(on, { state: 'listening', device: 'Mic' }, { listeningWanted: true }), /^Listening for “Hey Jarvis” on Mic$/)
  assert.match(ready.describe(on, { state: 'listening' }, { listeningWanted: false }), /stopped from the tray/)
  assert.match(ready.describe(on, { state: 'blocked' }, { listeningWanted: true }), /privacy/)
  assert.match(ready.describe(on, { state: 'no-microphone' }, { listeningWanted: true }), /No microphone/)
  assert.match(ready.describe(on, { state: 'paused' }, { listeningWanted: true }), /locked or asleep/)
  assert.match(ready.describe(on, { state: 'paused', detail: 'window' }, { listeningWanted: true }), /JARVIS is open and listening/)
  assert.match(ready.describe(on, { state: 'paused', detail: 'locked, window' }, { listeningWanted: true }), /locked or asleep/)
})
