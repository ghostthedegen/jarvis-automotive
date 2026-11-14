'use strict'
/**
 * The main process's half of JARVIS's voice: starts the engine process
 * (desktop/voice-engine/engine.cjs), keeps it loaded while the app runs, and
 * passes sentences to it and audio back.
 *
 * One engine, one voice. If it fails for any reason it is not restarted during
 * this run: the page then uses the Windows voice until JARVIS is next started,
 * rather than flipping between two voices mid-conversation.
 *
 * Text passes through here and is never logged.
 */

const MAX_CHARS = 600
/** Voice 3B's delivery asks Kokoro for a pace per piece; anything outside this is refused. */
const MIN_SPEED = 0.8
const MAX_SPEED = 1.3

function createVoice({ fork, log = () => {}, loadTimeoutMs = 180_000, stallTimeoutMs = 20_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let child = null
  /** @type {'idle'|'loading'|'ready'|'failed'|'stopped'} */
  let status = 'idle'
  let loadMs = 0
  /** Where Voice 3B's decoder runs: 'gpu1', 'gpu0' or 'cpu', and what was tried. */
  let device = ''
  /** The last few pieces' timings by stage, in ms. Numbers only, for diagnosis. */
  const timings = []
  let failure = ''
  let timer = null
  /** A fixed deadline for loading, from the moment the engine is started: nothing extends it. */
  let loadTimer = null
  /** @type {Map<number,(r:object)=>void>} */
  const pending = new Map()

  const clearWatch = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const clearLoad = () => {
    if (loadTimer !== null) clearTimer(loadTimer)
    loadTimer = null
  }
  /** A request that gets no answer means the engine has hung. Loading has its own deadline. */
  const watch = () => {
    clearWatch()
    if (status === 'ready' && pending.size) timer = setTimer(() => fail('the voice engine stopped responding'), stallTimeoutMs)
  }

  const settleAll = (result) => {
    for (const resolve of pending.values()) resolve(result)
    pending.clear()
  }

  const finishWith = (id, result) => {
    const resolve = pending.get(id)
    if (!resolve) return
    pending.delete(id)
    resolve(result)
  }

  const kill = () => {
    const c = child
    child = null
    try {
      c?.kill()
    } catch {
      /* already gone */
    }
  }

  function fail(reason) {
    if (status === 'failed' || status === 'stopped') return
    status = 'failed'
    failure = reason
    log('warn', `voice engine unavailable: ${reason}`)
    clearWatch()
    clearLoad()
    kill()
    settleAll({ ok: false, reason: 'failed' })
  }

  const onMessage = (m) => {
    // Nothing from an engine that has failed or been stopped changes anything.
    if (status !== 'loading' && status !== 'ready') return
    if (m?.type === 'ready') {
      if (status !== 'loading') return
      clearLoad()
      status = 'ready'
      loadMs = m.loadMs
      device = typeof m.device === 'string' ? m.device.slice(0, 12) : ''
      const tried = Array.isArray(m.tried) ? m.tried.map(String).join(' ').slice(0, 120) : ''
      log('info', `voice engine ready in ${m.loadMs} ms on ${device || 'unknown'} (${tried})`)
    } else if (m?.type === 'load-failed') {
      fail(`could not load: ${m.message}`)
      return
    } else if (m?.type === 'audio') {
      if (m.stages && typeof m.stages === 'object') {
        timings.push({ ms: Number(m.ms) || 0, ...Object.fromEntries(Object.entries(m.stages).filter(([, v]) => Number.isFinite(v)).slice(0, 6)) })
        if (timings.length > 12) timings.shift()
      }
      finishWith(m.id, { ok: true, samples: m.samples, ms: m.ms })
    }
    else if (m?.type === 'cancelled') finishWith(m.id, { ok: false, reason: 'cancelled' })
    else if (m?.type === 'failed') {
      // A bad result from the model counts: what matters is that this sentence
      // cannot be said in his voice, and a retry would only delay the answer.
      fail(`generation failed: ${m.message}`)
      return
    }
    watch()
  }

  function warm() {
    if (status !== 'idle') return
    let c
    try {
      c = fork()
    } catch (err) {
      status = 'loading'
      fail(`could not start: ${err?.message ?? err}`)
      return
    }
    if (!c) {
      status = 'loading'
      fail('the voice files are not in this build')
      return
    }
    child = c
    status = 'loading'
    // Only the current engine is listened to: a message already on its way from
    // one that has been killed is ignored.
    c.on('message', (m) => {
      if (child === c) onMessage(m)
    })
    c.on('exit', (code) => {
      if (child === c) {
        child = null
        fail(`the engine exited (code ${code})`)
      }
    })
    loadTimer = setTimer(() => fail('the voice engine took too long to load'), loadTimeoutMs)
    send({ type: 'load' })
  }

  /** A message the engine cannot be sent means it is gone: the same failure as any other. */
  function send(m) {
    try {
      child.postMessage(m)
      return true
    } catch (err) {
      fail(`could not reach the engine: ${err?.message ?? err}`)
      return false
    }
  }

  function speak(id, text, speed) {
    if (!Number.isSafeInteger(id) || typeof text !== 'string' || !text.trim() || text.length > MAX_CHARS || pending.has(id)) {
      return Promise.resolve({ ok: false, reason: 'rejected' })
    }
    if (speed !== undefined && !(typeof speed === 'number' && speed >= MIN_SPEED && speed <= MAX_SPEED)) {
      return Promise.resolve({ ok: false, reason: 'rejected' })
    }
    if (status === 'stopped') return Promise.resolve({ ok: false, reason: 'cancelled' })
    warm()
    if (status === 'failed' || !child) return Promise.resolve({ ok: false, reason: 'failed' })
    return new Promise((resolve) => {
      pending.set(id, resolve)
      // A new request never postpones a stall already being timed: only the engine answering does.
      if (send(speed === undefined ? { type: 'speak', id, text } : { type: 'speak', id, text, speed }) && timer === null) watch()
    })
  }

  /** The answer arrives as `cancelled`; the page has already moved on. */
  function cancel(id) {
    if (id !== undefined && !Number.isSafeInteger(id)) return
    if (child) send(id === undefined ? { type: 'cancel' } : { type: 'cancel', id })
  }

  /** The app is closing. Never holds it open. */
  function stop() {
    status = 'stopped'
    clearWatch()
    clearLoad()
    kill()
    settleAll({ ok: false, reason: 'cancelled' })
  }

  return { warm, speak, cancel, stop, state: () => ({ status, loadMs, device, failure, pending: pending.size, running: !!child, timings: [...timings] }) }
}

module.exports = { createVoice, MAX_CHARS, MIN_SPEED, MAX_SPEED }
