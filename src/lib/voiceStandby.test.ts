import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { micDecision, trayStandbyAvailable, RELEASE_AFTER_MS } from './voiceStandby.ts'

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
    releaseTimer: { current: null as number | null }, handover: { current: null }, handoverFailed: { current: false },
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
  const factory = new Function('store', ...Object.keys(refs), 'micDecision', 'startListening', 'stopListening', 'setTimeout', 'clearTimeout', 'RELEASE_AFTER_MS', 'Date', 'console',
    `${closures}\nreturn { syncMic, cancelHandover, report: (listening) => { ${listenerBody} } }`)
  const c = factory({ getState: () => state }, ...Object.values(refs), micDecision, startListening, stopListening, setTimer, clearTimer, RELEASE_AFTER_MS, { now: () => time }, { info() {} }) as {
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

test('trial: fresh confirmation keeps the mic released; false immediately reclaims even before confirmation', () => {
  for (const confirmed of [false, true]) {
    const h = trialHarness()
    h.report(true) // stale report before release
    h.syncMic(); h.advance(1500)
    if (confirmed) h.report(true)
    h.report(false)
    assert.equal(h.starts, 1)
    assert.ok(h.refs.voice.current)
    h.advance(5000)
    assert.equal(h.stops, 1)
  }
  const h = trialHarness()
  h.syncMic(); h.advance(1500); h.report(true); h.advance(3000)
  assert.equal(h.starts, 0)
  assert.equal(h.refs.voice.current, null)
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
