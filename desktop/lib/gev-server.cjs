'use strict'
/**
 * The "JARVIS globe data" utility process: God's Eye's data server, started by
 * JARVIS on a random 127.0.0.1 port, behind a per-launch secret. Starts only on
 * demand, is stopped by `stop()` (also synchronously at quit), restarts once
 * after an unexpected exit and then reports `degraded`. Logs carry state words
 * only; the secret and the port never leave this module and the protocol handler.
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const START_TIMEOUT_MS = 30_000
// What a Windows process needs to resolve names and open sockets; nothing else is passed down.
const ENV_PASS = ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'ComSpec', 'PATHEXT', 'PATH', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']

// Camera packs whose reuse terms are not stated (or that need an account) are switched off at the data server.
// Austin and Caltrans get their switch from a pinned patch (desktop/scripts/vendor-gev.mjs); gev-cameras.cjs also
// keeps them out of what JARVIS offers.
const CCTV_OFF = ['AUSTIN', 'CALTRANS', 'TXDOT', 'TALLINN', 'TARKTEE', 'WARENDORF', 'A22', 'WORLD_CAMERAS', 'DELDOT', 'KINGCOUNTY', 'WSDOT', 'TAIWAN', 'QUEBEC', 'ONTARIO', 'OTTAWA']
// Live video from these packs is not shown until its licence explicitly allows embedding: stills only.
const CCTV_STILLS_ONLY = { CCTV_VEGVESEN_VIDEO: '0' }

function createGevServer({ fork, dir, userData, log = () => {}, env = process.env, startTimeoutMs = START_TIMEOUT_MS, onState = () => {} }) {
  let child = null
  let state = 'stopped' // stopped | starting | ready | degraded | unsupported
  let port = 0
  let secret = ''
  let startPromise = null
  let restarts = 0
  let stopping = false
  let versions = ''
  let generation = 0
  let cancelLaunch = null

  const set = (s) => {
    if (s === state) return
    state = s
    onState(s)
  }

  const childEnv = () => {
    const e = { GEV_SERVER_SECRET: secret, GEV_SERVER_DIR: dir }
    for (const n of CCTV_OFF) e[`CCTV_${n}_ENABLED`] = '0'
    Object.assign(e, CCTV_STILLS_ONLY)
    for (const k of ENV_PASS) if (typeof env?.[k] === 'string') e[k] = env[k]
    return e
  }

  function launch(epoch) {
    secret = crypto.randomBytes(24).toString('hex')
    const cwd = path.join(typeof userData === 'function' ? userData() : userData, 'gev')
    fs.mkdirSync(cwd, { recursive: true })
    const c = fork(path.join(__dirname, 'gev-server-entry.cjs'), [], { serviceName: 'JARVIS globe data', stdio: 'ignore', env: childEnv(), cwd })
    child = c
    stopping = false
    return new Promise((resolve) => {
      let settled = false
      const done = (v) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(v)
      }
      cancelLaunch = () => done({ ok: false, reason: 'stopped' })
      const timer = setTimeout(() => {
        log('warn', 'gev-server: start timed out')
        done({ ok: false, reason: 'timeout' })
        c.kill?.()
      }, startTimeoutMs)
      timer.unref?.()
      c.on('message', (m) => {
        if (epoch !== generation || child !== c) return
        if (m?.type === 'versions') versions = String(m.node ?? '').slice(0, 20)
        if (m?.type === 'listening' && Number.isInteger(m.port) && m.port > 0 && m.port < 65536) {
          port = m.port
          done({ ok: true })
        }
        if (m?.type === 'failed') {
          child = null
          port = 0
          done({ ok: false, reason: m.reason === 'unsupported' ? 'unsupported' : 'failed' })
          try { c.kill?.() } catch {}
        }
      })
      c.on('exit', () => {
        if (epoch !== generation || child !== c) { done({ ok: false, reason: 'stopped' }); return }
        const wasReady = state === 'ready'
        if (child === c) child = null
        port = 0
        done({ ok: false, reason: 'exited' })
        if (stopping || !wasReady) return
        if (restarts < 1) {
          restarts++
          log('warn', 'gev-server: exited, restarting once')
          set('stopped')
          void start()
        } else {
          log('warn', 'gev-server: exited again, degraded')
          set('degraded')
        }
      })
    })
  }

  /** Resolves {ok} or {ok:false, reason}; concurrent callers share one start. */
  function start() {
    if (state === 'ready' && child) return Promise.resolve({ ok: true })
    if (startPromise) return startPromise
    if (state === 'unsupported') return Promise.resolve({ ok: false, reason: 'unsupported' })
    set('starting')
    const epoch = ++generation
    const current = launch(epoch)
      .then((r) => {
        if (epoch !== generation) return { ok: false, reason: 'stopped' }
        set(r.ok ? 'ready' : r.reason === 'unsupported' ? 'unsupported' : 'degraded')
        if (r.ok) log('info', 'gev-server: ready')
        return r
      })
      .finally(() => {
        if (startPromise === current) startPromise = null
      })
    startPromise = current
    return current
  }

  /** Stops the child; safe to call at quit (synchronous kill, no waiting). */
  function stop() {
    stopping = true
    generation++
    startPromise = null
    cancelLaunch?.()
    cancelLaunch = null
    const c = child
    child = null
    port = 0
    set('stopped')
    if (!c) return
    try {
      c.postMessage?.({ type: 'stop' })
    } catch {}
    try {
      c.kill()
    } catch {}
  }

  return {
    start,
    stop,
    state: () => state,
    /** For the protocol handler and the self-test only. Never sent to the renderer. */
    endpoint: () => (state === 'ready' && port ? { port, secret } : null),
    versions: () => versions,
    pid: () => child?.pid ?? 0,
  }
}

module.exports = { CCTV_OFF, CCTV_STILLS_ONLY, createGevServer, START_TIMEOUT_MS }
