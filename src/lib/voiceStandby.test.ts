import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { HANDOVER_RETRIES, HANDOVER_RETRY_BUSY_MS, HANDOVER_RETRY_MS, micDecision, trayStandbyAvailable, RELEASE_AFTER_MS } from './voiceStandby.ts'

const on = { voiceMode: true, inTray: false, trayStandby: true }

test('standby: dormant with the tray listener available releases; anything else holds or leaves it', () => {
  assert.equal(micDecision({ ...on, phase: 'dormant' }), 'release')
  assert.equal(micDecision({ ...on, phase: 'listening' }), 'hold', 'wake or Space: claim it back')
  assert.equal(micDecision({ ...on, phase: 'thinking' }), 'hold')
  assert.equal(micDecision({ ...on, phase: 'speaking' }), 'hold')
  assert.equal(micDecision({ ...on, phase: 'dormant', trayStandby: false }), 'hold', 'fallback: the page listens itself')
  assert.equal(micDecision({ ...on, phase: 'dormant', voiceMode: false }), 'keep')
  assert.equal(micDecision({ ...on, phase: 'dormant', inTray: true }), 'keep', 'hidden: the tray rule already holds')
  assert.equal(micDecision({ ...on, phase: 'boot' }), 'keep')
  assert.equal(micDecision({ ...on, phase: 'offline' }), 'keep')
})

test('standby: repeated dormant and wake cycles give the same answers each time', () => {
  const seq = ['dormant', 'listening', 'dormant', 'thinking', 'speaking', 'dormant']
  const got = seq.map((phase) => micDecision({ ...on, phase }))
  assert.deepEqual(got, ['release', 'hold', 'release', 'hold', 'hold', 'release'])
  assert.ok(RELEASE_AFTER_MS >= 1000 && RELEASE_AFTER_MS <= 3000)
})

const api = (alwaysReady: boolean) =>
  ({ alwaysReady: { claimMic: () => {}, voiceActive: () => {}, onWake: () => () => {}, onListener: () => () => {} }, startup: { get: async () => ({ enabled: true, alwaysReady }) } }) as never
const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

test('listener notification confirms the wake listener’s actual listening state', () => {
  const main = readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8')
  const expression = main.match(/listening: (state\.listener === '[^']+')/)
  assert.ok(expression, 'main sends a listener-state comparison')
  const notified = new Function('state', `return ${expression[1]}`) as (state: { listener: string }) => boolean
  assert.equal(notified({ listener: 'starting' }), false)
  assert.equal(notified({ listener: 'listening' }), true, 'the wake listener reports listening when capture is ready')
})

test('fallback choice: the tray listener stands in only with Always Ready on, on Windows, with the channels present', async () => {
  assert.equal(await trayStandbyAvailable(api(true), win), true)
  assert.equal(await trayStandbyAvailable(api(false), win), false, 'Always Ready off')
  assert.equal(await trayStandbyAvailable(api(true), 'Mozilla/5.0 (X11; Linux x86_64)'), false, 'not Windows')
  assert.equal(await trayStandbyAvailable(null, win), false, 'a plain browser')
  assert.equal(await trayStandbyAvailable({ alwaysReady: {} } as never, win), false)
  const broken = { alwaysReady: { claimMic() {}, voiceActive() {}, onWake() {} }, startup: { get: async () => Promise.reject(new Error('x')) } } as never
  assert.equal(await trayStandbyAvailable(broken, win), false)
})

// Execute the actual App handover closures with a deterministic clock and fake
// microphone. This keeps the race tests tied to the code wired into the UI.
function trialHarness() {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
  const closures = app.slice(app.indexOf('  const cancelHandover ='), app.indexOf('  // -- power on'))
  const listenerStart = app.indexOf('    const unsubscribeListener = onListener?.((listening) => {')
  const listenerBody = app.slice(app.indexOf('\n', listenerStart) + 1, app.indexOf('\n    })', listenerStart))
  let time = 0
  let serial = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const setTimer = (fn: () => void, ms: number) => { const id = ++serial; timers.set(id, { at: time + ms, fn }); return id }
  const clearTimer = (id: number) => { timers.delete(id) }
  const state = { phase: 'dormant', voiceMode: true }
  const refs = {
    inTray: { current: false }, trayStandby: { current: true }, startingVoice: { current: false },
    voice: { current: { pending: () => false, held: () => false } as null | { pending: () => boolean; held: () => boolean } },
    releaseTimer: { current: null as number | null }, handover: { current: null }, handoverFailed: { current: false }, retryTimer: { current: null as number | null }, handoverRetries: { current: 0 },
  }
  let starts = 0
  let stops = 0
  let trayCaptures = false
  const startListening = async () => {
    assert.equal(refs.voice.current, null, 'never open a second page capture')
    trayCaptures = false // claimMic pauses the tray before capture
    refs.voice.current = { pending: () => false, held: () => false }
    starts++
  }
  const stopListening = () => { refs.voice.current = null; trayCaptures = true; stops++ }
  const factory = new Function('store', ...Object.keys(refs), 'micDecision', 'startListening', 'stopListening', 'setTimeout', 'clearTimeout', 'RELEASE_AFTER_MS', 'HANDOVER_RETRIES', 'HANDOVER_RETRY_BUSY_MS', 'HANDOVER_RETRY_MS', 'Date', 'console',
    `${closures}\nreturn { syncMic, cancelHandover, report: (listening) => { ${listenerBody} } }`)
  const c = factory({ getState: () => state }, ...Object.values(refs), micDecision, startListening, stopListening, setTimer, clearTimer, RELEASE_AFTER_MS, HANDOVER_RETRIES, HANDOVER_RETRY_BUSY_MS, HANDOVER_RETRY_MS, { now: () => time }, { info() {} }) as {
    syncMic: () => void; cancelHandover: () => void; report: (value: boolean) => void
  }
  const advance = (ms: number) => {
    const end = time + ms
    while (true) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      time = due[1].at; timers.delete(due[0]); due[1].fn()
    }
    time = end
    assert.ok(!(refs.voice.current && trayCaptures), 'page and tray never capture together')
  }
  return { ...c, refs, state, advance, get starts() { return starts }, get stops() { return stops } }
}

test('real wake states drive the standby trial through resume, confirmation, pause and failure', () => {
  const { createWakeListener } = createRequire(import.meta.url)('../../desktop/lib/wake.cjs')
  const main = readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8')
  const expression = main.match(/listening: (state\.listener === '[^']+')/)
  assert.ok(expression)
  const notified = new Function('state', `return ${expression[1]}`) as (state: { listener: string }) => boolean
  for (const ending of ['paused', 'failed', 'off'] as const) {
    const h = trialHarness()
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      stdin: { write() {}, end() {} }, kill() {},
    })
    const states: string[] = []
    const wake = createWakeListener({
      exePath: 'fake', spawnImpl: () => proc, log: { info() {}, warn() {} },
      onState: (s: { state: string }) => { states.push(s.state); h.report(notified({ listener: s.state })) },
    })
    const emit = (event: object) => proc.stdout.emit('data', `${JSON.stringify(event)}\n`)
    wake.start()
    wake.pause('page')
    h.syncMic(); h.advance(RELEASE_AFTER_MS)
    wake.resume('page')
    assert.equal(states.at(-1), 'starting')
    assert.equal(h.starts, 0)
    emit({ event: 'listening' })
    assert.equal(states.at(-1), 'listening')
    h.advance(3000)
    assert.equal(h.starts, 0)
    if (ending === 'paused') wake.pause('locked')
    else if (ending === 'failed') proc.emit('exit', 4, null)
    else { void wake.stop(); proc.emit('exit', 0, null) }
    assert.equal(states.at(-1), ending)
    assert.equal(h.starts, 1, `${ending} reclaims after confirmation`)
    assert.equal(h.refs.handoverFailed.current, true)
  }
  for (const ending of ['failed', 'off'] as const) {
    const h = trialHarness()
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      stdin: { write() {}, end() {} }, kill() {},
    })
    const wake = createWakeListener({
      exePath: 'fake', spawnImpl: () => proc, log: { info() {}, warn() {} },
      onState: (s: { state: string }) => h.report(notified({ listener: s.state })),
    })
    wake.start(); wake.pause('page')
    h.syncMic(); h.advance(RELEASE_AFTER_MS); wake.resume('page')
    if (ending === 'failed') proc.emit('exit', 4, null)
    else { void wake.stop(); proc.emit('exit', 0, null) }
    h.advance(2999)
    assert.equal(h.starts, 0)
    h.advance(1)
    assert.equal(h.starts, 1, `${ending} before confirmation reclaims at the deadline`)
  }
})

test('trial: false before confirmation (the listener starting) keeps the trial alive; true within 3 s confirms', () => {
  const h = trialHarness()
  h.syncMic(); h.advance(1500)
  h.report(false)
  h.advance(100)
  assert.equal(h.starts, 0, 'not reclaimed 100 ms in: the listener is only starting')
  assert.equal(h.refs.voice.current, null)
  assert.equal(h.refs.handoverFailed.current, false)
  h.advance(900)
  h.report(false)
  h.report(true)
  h.advance(5000)
  assert.equal(h.starts, 0, 'confirmed: the tray keeps the microphone')
  assert.equal(h.refs.voice.current, null)
})

test('trial: false after confirmation reclaims at once; with no report the 3 s timeout reclaims', () => {
  const h = trialHarness()
  h.syncMic(); h.advance(1500); h.report(true); h.report(false)
  assert.equal(h.starts, 1)
  assert.ok(h.refs.voice.current)
  assert.equal(h.refs.handoverFailed.current, true)
  const t = trialHarness()
  t.syncMic(); t.advance(1500); t.report(false); t.advance(2999)
  assert.equal(t.starts, 0)
  t.advance(1)
  assert.equal(t.starts, 1, 'unconfirmed for 3 s')
})

test('trial: stale confirmation is ignored, timeout reclaims at 3 seconds and latch prevents flapping retries', () => {
  const h = trialHarness()
  h.report(true); h.syncMic(); h.advance(1500); h.advance(2999)
  assert.equal(h.starts, 0)
  h.advance(1)
  assert.equal(h.starts, 1)
  h.report(true); h.report(false); h.syncMic(); h.advance(5000)
  assert.equal(h.stops, 1)
  h.state.phase = 'listening'; h.syncMic()
  h.state.phase = 'dormant'; h.refs.handoverFailed.current = false; h.syncMic(); h.advance(1500)
  assert.equal(h.stops, 2, 'next dormant entry permits another trial')
})

test('trial: wake or Space, hide/restore, and mode changes cancel stale timers', () => {
  for (const change of ['wake', 'hide', 'voice', 'always'] as const) {
    const h = trialHarness()
    h.syncMic(); h.advance(1500)
    if (change === 'wake') h.state.phase = 'listening'
    if (change === 'hide') h.refs.inTray.current = true
    if (change === 'voice') h.state.voiceMode = false
    if (change === 'always') h.refs.trayStandby.current = false
    h.syncMic(); h.report(false); h.advance(4000)
    assert.equal(h.starts, change === 'wake' || change === 'always' ? 1 : 0, change)
    if (change === 'hide') { h.refs.inTray.current = false; h.syncMic(); assert.equal(h.starts, 1) }
  }
})

/** A trial that fails: released, then nothing confirms for 3 s. */
const failTrial = (h: ReturnType<typeof trialHarness>) => { h.advance(RELEASE_AFTER_MS); h.advance(3000) }

test('retry: a failed handover is tried again 30 s later while dormant', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  assert.equal(h.starts, 1)
  h.advance(29_999)
  assert.equal(h.stops, 1)
  h.advance(1 + RELEASE_AFTER_MS)
  assert.equal(h.stops, 2, 'released again')
  assert.equal(h.refs.handoverRetries.current, 1)
})

test('retry: at most three retries per dormant stay', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  for (let i = 0; i < 3; i++) { h.advance(HANDOVER_RETRY_MS); failTrial(h) }
  assert.equal(h.stops, 4, 'first trial plus three retries')
  h.advance(10 * HANDOVER_RETRY_MS)
  assert.equal(h.stops, 4)
  assert.ok(h.refs.voice.current, 'the page keeps its own wake check')
})

test('retry: the count resets when dormant is left and re-entered', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  h.advance(HANDOVER_RETRY_MS); failTrial(h)
  assert.equal(h.refs.handoverRetries.current, 1)
  h.state.phase = 'listening'; h.syncMic()
  assert.equal(h.refs.handoverRetries.current, 0)
  assert.equal(h.refs.retryTimer.current, null)
  h.state.phase = 'dormant'; h.refs.handoverFailed.current = false; h.syncMic()
  h.advance(RELEASE_AFTER_MS)
  assert.equal(h.stops, 3)
})

test('retry: nothing while not dormant, and a wake or Space in the window cancels it', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  h.state.phase = 'listening'; h.syncMic()
  const stops = h.stops
  h.advance(5 * HANDOVER_RETRY_MS)
  assert.equal(h.stops, stops)
  const g = trialHarness()
  g.syncMic(); failTrial(g)
  g.state.voiceMode = false; g.syncMic()
  assert.equal(g.refs.retryTimer.current, null)
  assert.equal(g.refs.handoverFailed.current, false)
  g.advance(5 * HANDOVER_RETRY_MS)
  assert.equal(g.stops, 1)
  g.state.voiceMode = true; g.syncMic(); g.advance(RELEASE_AFTER_MS)
  assert.equal(g.stops, 2, 're-enabling voice starts a fresh handover')
})

test('retry: not over speech or a loading engine; it looks again soon without using a retry', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  let busy = true
  h.refs.voice.current = { pending: () => busy, held: () => false }
  h.advance(HANDOVER_RETRY_MS)
  assert.equal(h.stops, 1)
  assert.equal(h.refs.handoverRetries.current, 0)
  h.advance(HANDOVER_RETRY_BUSY_MS)
  assert.equal(h.stops, 1)
  busy = false
  h.advance(HANDOVER_RETRY_BUSY_MS + RELEASE_AFTER_MS)
  assert.equal(h.stops, 2)
  assert.equal(h.refs.handoverRetries.current, 1)
})

test('retry: a page voice loop still starting at the deadline is checked again', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  h.refs.voice.current = null
  h.refs.startingVoice.current = true
  h.advance(HANDOVER_RETRY_MS + HANDOVER_RETRY_BUSY_MS)
  assert.equal(h.refs.handoverRetries.current, 0)
  assert.notEqual(h.refs.retryTimer.current, null)
  h.refs.startingVoice.current = false
  h.refs.voice.current = { pending: () => false, held: () => false }
  h.advance(HANDOVER_RETRY_BUSY_MS + RELEASE_AFTER_MS)
  assert.equal(h.stops, 2)
  assert.equal(h.refs.handoverRetries.current, 1)
})

test('retry: a retry the listener confirms ends the retrying', () => {
  const h = trialHarness()
  h.syncMic(); failTrial(h)
  h.advance(HANDOVER_RETRY_MS + RELEASE_AFTER_MS)
  h.report(false)
  h.report(true)
  assert.equal(h.refs.handoverRetries.current, 0)
  h.advance(10 * HANDOVER_RETRY_MS)
  assert.equal(h.stops, 2)
  assert.equal(h.refs.voice.current, null, 'the tray keeps the microphone')
})
