import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  EXIT_LABEL,
  MIC_RELEASE_TIMEOUT_MS,
  launchPlan,
  createTraySlot,
  trayMenuTemplate,
  createWindowControl,
  createMicOwnership,
} = require('./lib/window-control.cjs')
const ready = require('./lib/always-ready.cjs')
const { normalise } = require('./lib/config.cjs')

const quiet = { info() {}, warn() {}, error() {} }

function fakeWindow() {
  return {
    destroyed: false,
    hidden: false,
    isDestroyed() {
      return this.destroyed
    },
    hide() {
      this.hidden = true
    },
  }
}

function harness({ quitting = false, tray = true } = {}) {
  const made = []
  const restored = []
  const wakes = []
  const state = { win: null, quitting, tray, bridgeStarts: 0, flushed: 0 }
  const control = createWindowControl({
    getWindow: () => state.win,
    setWindow: (w) => {
      state.win = w
    },
    create: () => {
      const w = fakeWindow()
      made.push(w)
      return w
    },
    restore: (w) => restored.push(w),
    sendWake: (w) => wakes.push(w),
    startBridge: () => state.bridgeStarts++,
    isQuitting: () => state.quitting,
    trayReady: () => state.tray,
    flush: () => state.flushed++,
    log: quiet,
  })
  return { control, made, restored, wakes, state }
}

const closeEvent = () => ({
  prevented: false,
  preventDefault() {
    this.prevented = true
  },
})

// -- the X and Exit ---------------------------------------------------------

test('tray: the X hides the window instead of quitting', () => {
  const h = harness()
  h.control.open()
  const e = closeEvent()
  assert.equal(h.control.handleClose(e, h.state.win), true)
  assert.equal(e.prevented, true, 'the close was stopped')
  assert.equal(h.state.win.hidden, true)
  assert.equal(h.state.win.isDestroyed(), false, 'the window, and the conversation in it, stay')
  assert.equal(h.state.flushed, 1, 'saved state reaches the disk first')
})

test('tray: once JARVIS is really ending, the X guard lets the window close', () => {
  const h = harness()
  h.control.open()
  h.state.quitting = true
  const e = closeEvent()
  assert.equal(h.control.handleClose(e, h.state.win), false)
  assert.equal(e.prevented, false, 'Exit, a Windows shutdown or an update is never held back')
  assert.equal(h.state.win.hidden, false)
})

test('tray: with no tray icon the X closes normally, so JARVIS can never be stranded', () => {
  const h = harness({ tray: false })
  h.control.open()
  const e = closeEvent()
  assert.equal(h.control.handleClose(e, h.state.win), false)
  assert.equal(e.prevented, false)
})

test('tray: the menu has an explicit Exit JARVIS, and it is the only way out', () => {
  const calls = []
  const actions = {
    open: () => calls.push('open'),
    toggleListening: () => calls.push('toggle'),
    settings: () => calls.push('settings'),
    exit: () => calls.push('exit'),
  }
  const menu = trayMenuTemplate({ status: 'Listening', enabled: true, listeningWanted: true }, actions)
  assert.equal(EXIT_LABEL, 'Exit JARVIS')
  const exit = menu.find((m) => m.label === 'Exit JARVIS')
  assert.ok(exit, 'Exit JARVIS is in the menu')
  assert.equal(exit.click, actions.exit, 'and it runs the exit action, not a close')
  assert.equal(menu.filter((m) => /exit|quit/i.test(m.label ?? '')).length, 1)
  assert.equal(menu.find((m) => m.label === 'Open JARVIS').click, actions.open)
})

// -- restoring ----------------------------------------------------------------

test('tray: opening again reuses the existing window, over and over', () => {
  const h = harness()
  assert.equal(h.control.open(), 'created')
  const first = h.state.win
  for (let i = 0; i < 5; i++) {
    h.control.handleClose(closeEvent(), h.state.win)
    assert.equal(h.control.open(), 'restored')
  }
  assert.equal(h.made.length, 1, 'never a second window')
  assert.equal(h.state.win, first)
  assert.equal(h.restored.length, 5)
  assert.equal(h.state.bridgeStarts, 1, 'the backend is not restarted either')
})

test('tray: a wake tells the restored page; a plain open does not', () => {
  const h = harness()
  h.control.open()
  h.control.open()
  assert.equal(h.wakes.length, 0)
  h.control.open({ wake: true })
  assert.deepEqual(h.wakes, [h.state.win])
})

test('tray: a window that was destroyed is replaced, once', () => {
  const h = harness()
  h.control.open()
  h.state.win.destroyed = true
  assert.equal(h.control.open(), 'created')
  assert.equal(h.made.length, 2)
  assert.equal(h.state.bridgeStarts, 2)
})

test('tray: nothing opens while JARVIS is exiting', () => {
  const h = harness({ quitting: true })
  assert.equal(h.control.open({ wake: true }), 'ending')
  assert.equal(h.made.length, 0)
})

test('tray: only one tray icon, however often it is asked for', () => {
  let made = 0
  const icons = []
  const slot = createTraySlot(() => {
    made++
    const t = { gone: false, isDestroyed: () => t.gone, destroy: () => { t.gone = true } }
    icons.push(t)
    return t
  }, quiet)
  slot.create()
  slot.create()
  slot.create()
  assert.equal(made, 1)
  assert.equal(slot.get(), icons[0])
  slot.destroy()
  assert.equal(slot.get(), null)
})

test('tray: an icon that cannot be created leaves no tray, not a crash', () => {
  const slot = createTraySlot(() => {
    throw new Error('no shell')
  }, quiet)
  assert.equal(slot.create(), null)
  assert.equal(slot.get(), null)
})

// -- launching ----------------------------------------------------------------

test('startup: a sign-in start stays hidden in the tray', () => {
  assert.equal(launchPlan({ background: true, trayReady: true }), 'tray')
})

test('startup: a manual launch opens the dashboard', () => {
  assert.equal(launchPlan({ background: false, trayReady: true }), 'window')
})

test('startup: with no tray a sign-in start still gives a way in', () => {
  assert.equal(launchPlan({ background: true, trayReady: false }), 'window')
})

test('startup: self-tests and update probes always get their window', () => {
  assert.equal(launchPlan({ background: true, trayReady: true, automated: true }), 'window')
})

function fakeLogin(initial = {}) {
  const values = new Map(Object.entries(initial))
  const calls = []
  return {
    values,
    calls,
    setLoginItemSettings(o) {
      calls.push(o)
      if (o.openAtLogin) values.set(o.name, `${o.path} ${o.args.join(' ')}`)
      else values.delete(o.name)
    },
    getLoginItemSettings(o) {
      const launchItems = [...values]
        .filter(([, cmd]) => cmd.startsWith(o.path))
        .map(([name]) => ({ name, path: o.path, args: [], enabled: !this.disabledInTaskManager }))
      return { openAtLogin: false, launchItems, executableWillLaunchAtLogin: launchItems.length > 0 }
    },
  }
}

test('startup: registering twice leaves one entry, and it runs this exe hidden', () => {
  const app = fakeLogin()
  const where = { name: 'ai.jarvis.automotive' }
  assert.equal(ready.applyStartWithWindows(app, true, where), true)
  assert.equal(ready.applyStartWithWindows(app, true, where), true)
  assert.equal(app.values.size, 1, 'one value, not one per run')
  assert.equal(app.values.get('ai.jarvis.automotive'), `${process.execPath} --background`)
})

test('startup: turning it off removes only JARVIS’s own entry', () => {
  const app = fakeLogin({ OneDrive: 'C:\\OneDrive.exe', 'ai.jarvis.automotive.isolated-test': 'test.exe --background' })
  const where = { name: 'ai.jarvis.automotive' }
  ready.applyStartWithWindows(app, true, where)
  assert.equal(ready.applyStartWithWindows(app, false, where), true)
  assert.equal(app.values.has('ai.jarvis.automotive'), false)
  assert.equal(app.values.get('OneDrive'), 'C:\\OneDrive.exe', 'another program’s entry is untouched')
  assert.equal(app.values.has('ai.jarvis.automotive.isolated-test'), true, 'so is a test build’s')
})

test('startup: an isolated test build cannot replace the installed copy’s entry', () => {
  const app = fakeLogin({ 'ai.jarvis.automotive': 'installed.exe --background' })
  const test = { name: 'ai.jarvis.automotive.isolated-test', extraArgs: ['--always-ready-test=C:\\t'] }
  ready.applyStartWithWindows(app, true, test)
  assert.equal(app.values.get('ai.jarvis.automotive'), 'installed.exe --background')
  assert.equal(app.values.get(test.name), `${process.execPath} --background --always-ready-test=C:\\t`)
})

test('startup: the toggle reads what Windows really has, including a Task Manager disable', () => {
  const app = fakeLogin()
  const where = { name: 'ai.jarvis.automotive' }
  assert.equal(ready.readStartWithWindows(app, where), false)
  ready.applyStartWithWindows(app, true, where)
  assert.equal(ready.readStartWithWindows(app, where), true)
  app.disabledInTaskManager = true
  assert.equal(ready.readStartWithWindows(app, where), false)
})

test('startup: an entry for another copy of the program does not read as ours', () => {
  const app = fakeLogin({ 'ai.jarvis.automotive': 'C:\\old\\JARVIS.exe --background' })
  assert.equal(ready.readStartWithWindows(app, { name: 'ai.jarvis.automotive' }), false)
})

test('startup: only the development install asks to register at first run', () => {
  assert.equal(normalise({}).startWithWindowsOnFirstRun, false)
  assert.equal(normalise({ startWithWindowsOnFirstRun: 'yes' }).startWithWindowsOnFirstRun, false)
  assert.equal(normalise({ startWithWindowsOnFirstRun: true }).startWithWindowsOnFirstRun, true)
  const script = readFileSync(new URL('./scripts/install-dev-win.mjs', import.meta.url), 'utf8')
  assert.match(script, /startWithWindowsOnFirstRun: true/)
})

// -- microphone ownership -------------------------------------------------------

function micHarness() {
  const log = []
  const timers = []
  const told = []
  const wake = {
    paused: false,
    pause: (r) => {
      log.push(`pause:${r}`)
      wake.paused = true
    },
    resume: (r) => {
      log.push(`resume:${r}`)
      wake.paused = false
    },
  }
  const mic = createMicOwnership({
    wake,
    log: quiet,
    tellPage: (v) => told.push(v),
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return t
    },
    clearTimer: (t) => {
      t.cleared = true
    },
  })
  return { mic, wake, told, timers, log }
}

test('microphone: on screen with its voice loop, the page has it and the tray listener waits', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  assert.equal(h.wake.paused, true)
})

test('microphone: the X asks the page to let go, and the listener waits until it has', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.windowHidden()
  assert.deepEqual(h.told, [true, false], 'the page is told')
  assert.equal(h.wake.paused, true, 'no second microphone user during the handover')
  h.mic.pageVoice(false)
  assert.equal(h.wake.paused, false, 'the listener takes it once the page has let go')
  assert.equal(h.timers[0].cleared, true)
})

test('microphone: a hung page cannot keep the tray listener deaf', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.windowHidden()
  assert.equal(h.timers[0].ms, MIC_RELEASE_TIMEOUT_MS)
  h.timers[0].fn()
  assert.equal(h.wake.paused, false)
  assert.equal(h.mic.pageHolds(), false)
})

test('microphone: a page that takes it while hidden is told again to let go', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.windowHidden()
  assert.equal(h.wake.paused, false)
  h.told.length = 0
  h.mic.pageVoice(true)
  assert.deepEqual(h.told, [false])
})

test('microphone: coming back gives it to the page, with one listener throughout', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.windowHidden()
  h.mic.pageVoice(false)
  h.mic.windowShown()
  assert.equal(h.told.at(-1), true, 'the page is told to resume')
  h.mic.pageVoice(true)
  assert.equal(h.wake.paused, true)
  assert.equal(h.timers.filter((t) => !t.cleared).length, 0, 'no release timer left behind')
})

test('microphone: hiding repeatedly tells the page once and starts one timer', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.windowHidden()
  h.mic.windowHidden()
  h.mic.windowHidden()
  assert.equal(h.told.filter((v) => v === false).length, 1)
  assert.equal(h.timers.length, 1)
})

test('microphone: a page reload or crash releases it whatever it said last', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.pageGone()
  assert.equal(h.wake.paused, false)
  assert.equal(h.mic.pageHolds(), false)
})

test('microphone: a claim that went stale, or a start that failed, gives back only what it owns', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = app.indexOf('const startListening = async')
  const body = app.slice(start, app.indexOf('const stopListening', start))
  assert.match(body, /MicReleasedError\) \{[\s\S]{0,120}if \(gen === voiceGen\.current\) desktop\(\)\?\.alwaysReady\?\.voiceActive\?\.\(false\)/)
  assert.match(body, /catch \(err\) \{[\s\S]{0,200}if \(gen === voiceGen\.current\) \{\s*releaseMic\(\)\s*desktop\(\)\?\.alwaysReady\?\.voiceActive\?\.\(false\)\s*\}\s*throw err/)
})

test('microphone: the page claims it before opening it, so the listener has already stood down', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = app.indexOf('const startListening = async')
  const claim = app.indexOf('await desktop()?.alwaysReady?.claimMic?.()', start)
  const capture = app.indexOf('await startAnalyser()', start)
  assert.ok(claim > start && claim < capture, 'claimed before the microphone is opened')
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  assert.equal(h.wake.paused, true)
})

test('microphone: the clap listener claims it before opening it, and not from the tray', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = app.indexOf("if (phase !== 'offline' || !store.getState().voiceMode) return")
  assert.ok(start > 0, 'the clap effect is found')
  const body = app.slice(start, app.indexOf('// -- Always Ready', start))
  const tray = body.indexOf('if (inTray.current) return')
  const claim = body.indexOf('await desktop()?.alwaysReady?.claimMic?.()')
  const listen = body.indexOf('await listenForClap(')
  assert.ok(tray >= 0 && tray < claim, 'nothing is claimed while in the tray')
  assert.ok(claim > 0 && claim < listen, 'claimed before the clap listener opens the microphone')
  // The cleanup must not take the microphone back from a voice loop that has it.
  assert.match(body, /if \(!store\.getState\(\)\.voiceMode\) desktop\(\)\?\.alwaysReady\?\.voiceActive\?\.\(false\)/)
})

test('microphone: hide stops the clap listener and restore re-evaluates it', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = app.indexOf("if (phase !== 'offline' || !store.getState().voiceMode) return")
  const clap = app.slice(start, app.indexOf('// -- Always Ready', start))
  assert.match(clap, /if \(gone \|\| inTray\.current\) return/)
  assert.match(clap, /if \(gone \|\| inTray\.current\) l\.stop\(\)/)
  assert.match(clap, /\[phase, trayGeneration\]/)
  const tray = app.slice(app.indexOf('// -- closed to the tray'))
  assert.match(tray, /if \(!visible\) stopClap\.current\?\.\(\)/)
  assert.match(tray, /setTrayGeneration\(\(generation\) => generation \+ 1\)/)
})

// -- dashboard car ----------------------------------------------------------------

// The Living Particle redesign shows only the core on Home: the car is no
// longer drawn. The asset stays in the repository and must still be clean.
test('dashboard car: no longer drawn, and the kept asset is original and cheap to draw', () => {
  const svg = readFileSync(new URL('../public/images/dashboard/jarvis-coupe.svg', import.meta.url), 'utf8')
  const shell = readFileSync(new URL('../src/ui/Shell.tsx', import.meta.url), 'utf8')
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(shell, /images\/dashboard\/jarvis-coupe\.svg/, 'idle Home shows only the core')
  assert.match(yml, /- dist\/\*\*\/\*/, 'public/ is built into dist/, which is packaged')
  assert.ok(existsSync(new URL('../public/images/dashboard/jarvis-coupe.svg', import.meta.url)))
  for (const [, id] of svg.matchAll(/\sid="([^"]+)"/g)) assert.match(id, /^jvc-/, `namespaced id: ${id}`)
  assert.doesNotMatch(svg, /<(image|script|foreignObject|animate)/i, 'no embedded image, script or animation')
  assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org)/, 'no external reference')
  assert.equal((svg.match(/<filter/g) ?? []).length, 1, 'a single small blur')
})

// -- in-window standby: the page lets go of the microphone when dormant, takes it on wake ----------

test('standby: dormant on screen releases the microphone to the tray listener; a wake claims it back', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(true)
  assert.equal(h.wake.paused, true)
  h.mic.pageVoice(false) // dormant: the page releases, window still on screen
  assert.equal(h.wake.paused, false, 'the tray listener hears the wake phrase')
  assert.equal(h.timers.filter((t) => !t.cleared).length, 0)
  h.mic.pageVoice(true) // wake: claim
  assert.equal(h.wake.paused, true, 'one owner again, no duplicate capture')
})

test('standby: repeated dormant and wake cycles keep exactly one owner at each step', () => {
  const h = micHarness()
  h.mic.windowShown()
  for (let i = 0; i < 5; i++) {
    h.mic.pageVoice(true)
    assert.equal(h.wake.paused, true)
    h.mic.pageVoice(false)
    assert.equal(h.wake.paused, false)
  }
  assert.equal(h.told.length, 1, 'the page is told of the window once, not on each cycle')
})

test('standby: hiding while dormant leaves the tray listener running; restoring does not pause it until the page claims', () => {
  const h = micHarness()
  h.mic.windowShown()
  h.mic.pageVoice(false)
  h.mic.windowHidden()
  assert.equal(h.wake.paused, false)
  assert.equal(h.timers.length, 0, 'nothing to wait for: the page holds nothing')
  h.mic.windowShown()
  assert.equal(h.wake.paused, false, 'dormant page: the listener keeps it')
  h.mic.pageVoice(true)
  assert.equal(h.wake.paused, true)
})

test('standby: a release never takes a microphone the page does not hold, and a late release after hide is harmless', () => {
  const h = micHarness()
  h.mic.pageVoice(false)
  assert.equal(h.wake.paused, false)
  h.mic.windowShown()
  h.mic.pageVoice(true)
  h.mic.windowHidden()
  h.mic.pageVoice(false)
  h.mic.pageVoice(false)
  assert.equal(h.wake.paused, false)
})

test('standby: the page releases only through the same dormant path, never while a conversation is live (source guards)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const sm = app.indexOf('const syncMic = ')
  const body = app.slice(sm, app.indexOf('// -- power on', sm))
  assert.match(body, /micDecision\(/)
  assert.match(body, /pending\(\) \|\| voice\.current\.held\(\)/, 'words on their way are not thrown away')
  assert.match(body, /stopListening\(\)/)
  assert.match(app, /const afterAnswer = /)
  assert.match(app, /if \(ms > 0\) return listen\(ms\)/, 'a follow-up of Off goes to standby')
  const v = readFileSync(new URL('../src/lib/voiceStandby.ts', import.meta.url), 'utf8')
  assert.match(v, /if \(i\.phase === 'dormant'\) return i\.trayStandby \? 'release' : 'hold'/)
})
