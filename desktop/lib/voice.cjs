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

function createVoice({ fork, log = () => {}, loadTimeoutMs = 45_000, stallTimeoutMs = 20_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let child = null
  /** @type {'idle'|'loading'|'ready'|'failed'|'stopped'} */
  let status = 'idle'
  let loadMs = 0
  let failure = ''
  let timer = null
  /** @type {Map<number,(r:object)=>void>} */
  const pending = new Map()

  const clearWatch = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  /** A request that gets no answer means the engine has hung. */
  const watch = () => {
    clearWatch()
    if (status === 'loading') timer = setTimer(() => fail('the voice engine took too long to load'), loadTimeoutMs)
    else if (status === 'ready' && pending.size) timer = setTimer(() => fail('the voice engine stopped responding'), stallTimeoutMs)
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
    kill()
    settleAll({ ok: false, reason: 'failed' })
  }

  const onMessage = (m) => {
    if (m?.type === 'ready') {
      status = 'ready'
      loadMs = m.loadMs
      log('info', `voice engine ready in ${m.loadMs} ms`)
    } else if (m?.type === 'load-failed') {
      fail(`could not load: ${m.message}`)
      return
    } else if (m?.type === 'audio') finishWith(m.id, { ok: true, samples: m.samples, ms: m.ms })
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
    c.on('message', onMessage)
    c.on('exit', (code) => {
      if (child === c) {
        child = null
        fail(`the engine exited (code ${code})`)
      }
    })
    c.postMessage({ type: 'load' })
    watch()
  }

  function speak(id, text) {
    if (!Number.isSafeInteger(id) || typeof text !== 'string' || !text.trim() || text.length > MAX_CHARS || pending.has(id)) {
      return Promise.resolve({ ok: false, reason: 'rejected' })
    }
    if (status === 'stopped') return Promise.resolve({ ok: false, reason: 'cancelled' })
    warm()
    if (status === 'failed' || !child) return Promise.resolve({ ok: false, reason: 'failed' })
    return new Promise((resolve) => {
      pending.set(id, resolve)
      child.postMessage({ type: 'speak', id, text })
      watch()
    })
  }

  /** The answer arrives as `cancelled`; the page has already moved on. */
  function cancel(id) {
    if (id !== undefined && !Number.isSafeInteger(id)) return
    child?.postMessage(id === undefined ? { type: 'cancel' } : { type: 'cancel', id })
  }

  /** The app is closing. Never holds it open. */
  function stop() {
    status = 'stopped'
    clearWatch()
    kill()
    settleAll({ ok: false, reason: 'cancelled' })
  }

  return { warm, speak, cancel, stop, state: () => ({ status, loadMs, failure, pending: pending.size, running: !!child }) }
}

module.exports = { createVoice, MAX_CHARS }
