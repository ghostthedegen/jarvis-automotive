'use strict'
/**
 * Always Ready: the background wake-phrase listener, supervised.
 *
 * The listener is a separate small program (desktop/wake/JarvisWake.exe, about
 * 20 KB, Windows' own offline speech recogniser) rather than part of this
 * process or the window, so JARVIS can close its window — and with it the
 * interface, the AI backend and everything they hold in memory — and still
 * hear "Hey Jarvis". It prints one JSON object per line; this module parses
 * those strictly and turns them into a state for the tray and a wake event.
 *
 * Ownership rules:
 *   - At most one listener at a time: start() on a running one does nothing.
 *   - Its stdin is a lifeline. JARVIS closing it, or dying, ends the listener,
 *     so it can never outlive the app and keep a microphone open.
 *   - It is restarted if it crashes, with backoff, and given up on after
 *     repeated crashes in a short time — a broken install must not spin.
 *   - pause()/resume() carry a reason (locked, suspended): the microphone is
 *     released until every reason is gone.
 */

const { spawn } = require('node:child_process')

/** The listener's own exit codes (JarvisWake.cs). */
const EXIT_NO_RECOGNIZER = 3
const EXIT_BAD_ARGUMENTS = 4

const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000]
const CRASH_WINDOW_MS = 10 * 60 * 1000
const MAX_CRASHES = 6
const MAX_LINE = 4096

/** Two wakes closer together than this are one person saying it once (or twice). */
const COOLDOWN_MS = 4000

/**
 * States the tray and the settings window show:
 *   off            not running (Always Ready off, or stopped from the tray)
 *   starting       launched, not yet listening
 *   listening      microphone open, waiting for the phrase
 *   paused         released while the PC is locked or asleep
 *   no-microphone  no recording device; retried every few seconds
 *   blocked        Windows privacy settings refuse desktop apps the microphone
 *   unavailable    no English speech recogniser on this PC
 *   failed         crashed repeatedly, or will not run; see main.log
 */
function createWakeListener({ exePath, args = [], spawnImpl = spawn, log, onWake = () => {}, onState = () => {}, now = Date.now }) {
  let child = null
  let state = { state: 'off', device: '', detail: '', engine: '' }
  let wanted = false
  const pauses = new Set()
  const crashes = []
  let retryTimer = null
  let lastWake = 0
  /** The listener has confirmed it stopped its recogniser and let go of the microphone. */
  let pausedAck = false
  let releaseWaiters = []

  const flushReleased = () => {
    const waiting = releaseWaiters
    releaseWaiters = []
    for (const fn of waiting) fn()
  }

  const set = (next, extra = {}) => {
    const s = { ...state, ...extra, state: next }
    if (s.state === state.state && s.device === state.device && s.detail === state.detail && s.engine === state.engine) return
    state = s
    log.info(`always ready: ${s.state}${s.device ? ` (${s.device})` : ''}${s.detail ? ` — ${s.detail}` : ''}`)
    onState({ ...state })
  }

  const send = (cmd) => {
    try {
      child?.stdin?.write(`${cmd}\n`)
    } catch {
      /* gone; the exit handler deals with it */
    }
  }

  function handle(ev, proc) {
    switch (ev.event) {
      case 'ready':
        log.info(`always ready: ${String(ev.engine).slice(0, 20)} recogniser, ${String(ev.language).slice(0, 20)}`)
        set(state.state, { engine: String(ev.engine).slice(0, 20) })
        break
      case 'listening':
        if (!pauses.size) set('listening', { detail: '' })
        break
      case 'paused':
        pausedAck = true
        flushReleased()
        set('paused', { detail: [...pauses].join(', ') })
        break
      case 'mic':
        if (ev.state === 'ok') set(pauses.size ? 'paused' : 'listening', { device: String(ev.device ?? '').slice(0, 120), detail: '' })
        else if (ev.state === 'none') set('no-microphone', { device: '', detail: 'no recording device; checking again every few seconds' })
        else if (ev.state === 'blocked') set('blocked', { device: '', detail: 'Windows privacy settings do not allow desktop apps to use the microphone' })
        break
      case 'wake': {
        const phrase = ev.phrase === 'hey jarvis' || ev.phrase === 'hi jarvis' ? ev.phrase : null
        // Not after Stop Listening, and not from a listener already replaced.
        if (!phrase || pauses.size || !wanted || proc !== child) return
        const t = now()
        if (t - lastWake < COOLDOWN_MS) return
        lastWake = t
        const confidence = typeof ev.confidence === 'number' ? ev.confidence : 0
        log.info(`always ready: heard "${phrase}" (confidence ${confidence})`)
        onWake({ phrase, confidence })
        break
      }
      case 'error':
        log.warn(`always ready: ${String(ev.code).slice(0, 40)}: ${String(ev.message ?? '').slice(0, 300)}`)
        break
      case 'near':
        // A refused candidate: only ever one of the wake phrases, never other
        // speech. Logged so a missed wake can be told from a deaf microphone.
        if (ev.phrase === 'hey jarvis' || ev.phrase === 'hi jarvis') {
          const c = typeof ev.confidence === 'number' ? ev.confidence : 0
          log.info(`always ready: near miss "${ev.phrase}" (confidence ${c}${ev.recognised === false ? ', rejected' : ''})`)
        }
        break
      default:
      // Anything unknown: not acted on.
    }
  }

  function launch() {
    retryTimer = null
    if (!wanted || child) return
    set('starting', { device: '', detail: '' })
    pausedAck = false
    let proc
    let gone = false
    try {
      // A pause asked for while it was not running applies from the start:
      // the listener is told on its command line, so it never opens the
      // microphone first and hears "pause" a moment later.
      proc = spawnImpl(exePath, pauses.size ? [...args, '--paused'] : args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      ended(null, `could not start: ${err?.message ?? err}`)
      return
    }
    child = proc
    let buffered = ''
    proc.stdout?.setEncoding?.('utf8')
    proc.stdout?.on('data', (chunk) => {
      buffered += chunk
      let nl
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl).trim()
        buffered = buffered.slice(nl + 1)
        if (!line || line.length > MAX_LINE) continue
        let ev
        try {
          ev = JSON.parse(line)
        } catch {
          continue
        }
        if (ev && typeof ev === 'object' && typeof ev.event === 'string') handle(ev, proc)
      }
      // A line that never ends is not one the listener wrote.
      if (buffered.length > MAX_LINE) buffered = ''
    })
    proc.stderr?.on('data', (d) => log.warn(`always ready: ${String(d).slice(0, 300).trim()}`))

    function ended(code, why) {
      if (gone) return
      gone = true
      if (child === proc) child = null
      pausedAck = false
      flushReleased()
      if (!wanted) {
        set('off', { device: '', detail: '' })
        return
      }
      if (code === EXIT_NO_RECOGNIZER) {
        set('unavailable', { device: '', detail: 'Windows has no English speech recogniser installed' })
        return
      }
      if (code === EXIT_BAD_ARGUMENTS) {
        set('failed', { device: '', detail: 'the listener refused its settings; see main.log' })
        return
      }
      const t = now()
      crashes.push(t)
      while (crashes.length && t - crashes[0] > CRASH_WINDOW_MS) crashes.shift()
      if (crashes.length >= MAX_CRASHES) {
        set('failed', { device: '', detail: `stopped ${crashes.length} times in ten minutes (${why}); see main.log` })
        return
      }
      const delay = BACKOFF_MS[Math.min(crashes.length - 1, BACKOFF_MS.length - 1)]
      set('starting', { device: '', detail: `restarting after: ${why}` })
      retryTimer = setTimeout(launch, delay)
      retryTimer.unref?.()
    }
    proc.on('error', (err) => ended(null, `could not start: ${err?.message ?? err}`))
    proc.on('exit', (code, signal) => ended(code, `exited with code ${code}${signal ? `, signal ${signal}` : ''}`))
  }

  return {
    state: () => ({ ...state }),
    running: () => !!child,

    /** Start listening (once). Safe to call repeatedly. */
    start() {
      wanted = true
      crashes.length = 0
      if (!child && !retryTimer) launch()
    },

    /** Stop and release the microphone. Resolves once the listener has gone. */
    stop() {
      wanted = false
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      const proc = child
      if (!proc) {
        set('off', { device: '', detail: '' })
        return Promise.resolve()
      }
      return new Promise((resolve) => {
        const force = setTimeout(() => {
          try {
            proc.kill()
          } catch {
            /* already gone */
          }
          resolve()
        }, 2000)
        proc.once('exit', () => {
          clearTimeout(force)
          resolve()
        })
        // Polite first: it releases the device and exits on its own.
        send('quit')
        try {
          proc.stdin?.end()
        } catch {
          /* already closed */
        }
      })
    },

    pause(reason) {
      const had = pauses.size
      pauses.add(String(reason))
      if (!had) {
        pausedAck = false
        send('pause')
      }
      if (child) set('paused', { detail: [...pauses].join(', ') })
    },

    /**
     * Resolves once a paused listener has really let go of the microphone (or
     * there is none). A listener that does not answer in time is ended, so it
     * cannot go on holding the microphone; its exit is what resolves this, and
     * it comes back paused (--paused). `exitMs` is the last resort, if Windows
     * never reports the exit: the window must not wait for ever.
     */
    micReleased(timeoutMs = 1000, exitMs = 2000) {
      if (!child || !pauses.size || pausedAck) return Promise.resolve()
      return new Promise((resolve) => {
        const proc = child
        let timer = setTimeout(() => {
          log.warn('always ready: the listener did not release the microphone in time; ending it')
          try {
            proc.kill()
          } catch {
            /* already gone */
          }
          timer = setTimeout(resolve, exitMs)
          timer.unref?.()
        }, timeoutMs)
        timer.unref?.()
        releaseWaiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },

    resume(reason) {
      if (!pauses.delete(String(reason)) || pauses.size) return
      // The listener rebinds the microphone from scratch: after sleep it may
      // be a different device, or the same one with a reset driver.
      pausedAck = false
      send('resume')
      if (child) set('starting', { detail: 'resuming' })
    },
  }
}

module.exports = { createWakeListener, COOLDOWN_MS, EXIT_NO_RECOGNIZER }
