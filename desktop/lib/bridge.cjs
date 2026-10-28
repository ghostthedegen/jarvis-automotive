'use strict'
/**
 * Keeps the bridge (bridge/server.mjs — the brain) running for as long as the
 * window is open, and no longer.
 *
 * Three modes, from desktop config (see loadConfig):
 *
 *   'external' — never start anything. Use whatever answers /health at `url`,
 *                and say so plainly if nothing does. The default, and the only
 *                mode a machine without the developer's setup can use today.
 *
 *   'wsl'      — DEVELOPMENT ONLY. If nothing answers, start the bridge inside
 *                WSL through wsl.exe, from the repository, on the developer's
 *                Claude Code login. stdin is a pipe that the bridge watches
 *                (JARVIS_EXIT_WITH_STDIN), so when this app quits, crashes or is
 *                killed the bridge exits with it instead of holding the port.
 *
 *   (planned) 'embedded' — the production backend shipped inside the app and
 *                run with Electron's own Node as a utilityProcess, talking to a
 *                hosted, authenticated JARVIS API instead of Claude Code. See
 *                desktop/README.md. Not in this build.
 *
 * A bridge that was already running when the app started is left running when
 * it quits: we did not start it, so it is not ours to stop.
 */

const { spawn } = require('node:child_process')
const http = require('node:http')

const HEALTH_TIMEOUT_MS = 1500
const START_TIMEOUT_MS = 90_000
const MAX_RESTARTS = 3

function probe(url) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/health`, { timeout: HEALTH_TIMEOUT_MS }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 ? JSON.parse(body) : null)
        } catch {
          resolve(null)
        }
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The wsl.exe argument list. Exported for the test. */
function wslArgs(cfg) {
  const port = new URL(cfg.url).port || '8787'
  const nodeDir = cfg.node.replace(/\/[^/]+$/, '')
  const env = [
    `PATH=${nodeDir}:/usr/local/bin:/usr/bin:/bin`,
    'JARVIS_EXIT_WITH_STDIN=1',
    'JARVIS_BRIDGE_HOST=127.0.0.1',
    `JARVIS_BRIDGE_PORT=${port}`,
  ]
  if (cfg.writes) env.push('JARVIS_ALLOW_WRITES=1')
  return [
    ...(cfg.distro ? ['-d', cfg.distro] : []),
    '--cd',
    cfg.repo,
    '--exec',
    'env',
    ...env,
    cfg.node,
    'bridge/server.mjs',
  ]
}

function createBridgeSupervisor({ config, log, bridgeLog, onStatus = () => {}, spawnImpl = spawn }) {
  const cfg = { mode: 'external', url: 'http://127.0.0.1:8787', ...config }
  let child = null
  let stopping = false
  let restarts = 0
  let status = { state: 'idle', detail: '' }

  const set = (state, detail = '') => {
    status = { state, detail, mode: cfg.mode, url: cfg.url }
    log.info(`bridge: ${state}${detail ? ` — ${detail}` : ''}`)
    onStatus(status)
  }

  async function waitHealthy(deadline) {
    while (Date.now() < deadline && !stopping) {
      const h = await probe(cfg.url)
      if (h?.ok) return h
      if (!child) return null // it died while we waited
      await sleep(500)
    }
    return null
  }

  function launch() {
    const args = wslArgs(cfg)
    log.info(`bridge: wsl.exe ${args.join(' ')}`)
    const proc = spawnImpl('wsl.exe', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    child = proc
    proc.stdout.on('data', (d) => bridgeLog.raw('info', d))
    proc.stderr.on('data', (d) => bridgeLog.raw('warn', d))
    // A spawn failure (wsl.exe missing) emits 'error' and never 'exit', so
    // both lead here, once.
    let gone = false
    const ended = (code, why) => {
      if (gone) return
      gone = true
      if (child === proc) child = null
      bridgeLog.info(why)
      if (stopping) return
      if (restarts < MAX_RESTARTS) {
        restarts++
        set('restarting', `exited with code ${code}; attempt ${restarts} of ${MAX_RESTARTS}`)
        setTimeout(() => {
          if (!stopping) void startWsl()
        }, 2000 * restarts)
      } else {
        set('failed', `exited with code ${code} and was restarted ${MAX_RESTARTS} times; see bridge.log`)
      }
    }
    proc.on('error', (err) => ended(null, `could not run wsl.exe: ${err.message}`))
    proc.on('exit', (code, signal) => ended(code, `bridge process exited (code ${code}, signal ${signal})`))
  }

  async function startWsl() {
    // Quit may have been asked for while we were probing or backing off.
    if (stopping) return status
    launch()
    const h = await waitHealthy(Date.now() + START_TIMEOUT_MS)
    if (h) set('running', `started in WSL${h.stt ? ', ElevenLabs speech available' : ''}`)
    else if (!stopping && child) set('failed', 'started but never answered /health; see bridge.log')
    return status
  }

  return {
    status: () => status,

    async start() {
      set('checking', cfg.url)
      const h = await probe(cfg.url)
      if (stopping) return status
      if (h?.ok) {
        set('running', 'already running; reusing it')
        return status
      }
      if (cfg.mode !== 'wsl') {
        set('unreachable', `nothing answered at ${cfg.url}`)
        return status
      }
      if (!cfg.repo || !cfg.node) {
        set('failed', 'wsl mode needs "repo" and "node" in the desktop config')
        return status
      }
      set('starting', `in WSL${cfg.distro ? ` (${cfg.distro})` : ''}`)
      return startWsl()
    },

    /** Stop the bridge if we started it. Resolves once it has gone. */
    async stop() {
      stopping = true
      const proc = child
      if (!proc) return
      log.info('bridge: stopping')
      await new Promise((resolve) => {
        const done = setTimeout(() => {
          try {
            proc.kill()
          } catch {
            /* already gone */
          }
          resolve()
        }, 3000)
        proc.once('exit', () => {
          clearTimeout(done)
          resolve()
        })
        // Closing stdin is the polite stop: the bridge sees end-of-input and
        // exits on its own, inside WSL, which a kill of wsl.exe does not
        // reliably reach.
        try {
          proc.stdin.end()
        } catch {
          /* pipe already closed */
        }
      })
    },
  }
}

module.exports = { createBridgeSupervisor, probe, wslArgs }
