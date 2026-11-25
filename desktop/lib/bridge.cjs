'use strict'
/**
 * Keeps the bridge (bridge/server.mjs — the brain) running for as long as the
 * window is open, and no longer.
 *
 * Three modes, from desktop config (see loadConfig):
 *
 *   'embedded' — the default. The bridge is bundled into the app
 *                (desktop/lib/backend/server.mjs) and run by Electron's own
 *                Node as a utility process: no WSL, no Node install, no
 *                repository. It answers with the Claude API provider
 *                (bridge/providers) using the credential in this PC's
 *                encrypted store, which is handed over the process port, not
 *                the environment. A utility process is a child of the app and
 *                ends with it, so nothing is left holding the port.
 *
 *   'wsl'      — DEVELOPMENT ONLY. If nothing answers, start the bridge inside
 *                WSL through wsl.exe, from the repository, on the developer's
 *                Claude Code login. stdin is a pipe that the bridge watches
 *                (JARVIS_EXIT_WITH_STDIN), so when this app quits, crashes or is
 *                killed the bridge exits with it instead of holding the port.
 *
 *   'external' — never start anything. Use whatever answers /health at `url`,
 *                and say so plainly if nothing does.
 *
 * In every mode a bridge already answering at `url` is reused rather than
 * duplicated.
 *
 * A bridge that was already running when the app started is left running when
 * it quits: we did not start it, so it is not ours to stop.
 */

const { spawn } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const HEALTH_TIMEOUT_MS = 1500
const START_TIMEOUT_MS = 90_000
const MAX_RESTARTS = 3
/** bridge/server.mjs exits with this when the port is taken: restarting cannot help. */
const EXIT_PORT_IN_USE = 78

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

/**
 * The Research Workspace is enable-able only for an isolated test profile,
 * never for the installed or development profile. "Isolated" is exactly what
 * main.cjs treats as one: --always-ready-test=<absolute dir> (without
 * --self-test), or --self-test=<name> with --self-test-profile=<absolute dir>.
 * Only the exact values `fake` and `1` pass; anything else is dropped. The
 * flag is read from the app's own launch, so it reaches the bridge only when
 * the app was started that way.
 */
const isAbs = (p) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p)
function isolatedProfile(profile, appdata) {
  if (!isAbs(profile) || !appdata || !isAbs(appdata)) return false
  const win = /^[A-Za-z]:[\\/]|^\\\\/.test(profile) || /^[A-Za-z]:[\\/]|^\\\\/.test(appdata)
  const paths = win ? path.win32 : path
  const canonical = (p) => {
    let resolved = paths.resolve(p)
    try { resolved = fs.realpathSync(resolved) } catch { /* nonexistent test paths use lexical resolution */ }
    return paths.resolve(resolved).replace(/[\\/]+$/, '').toLowerCase()
  }
  const overlaps = (a, b) => a === b || a.startsWith(b + paths.sep) || b.startsWith(a + paths.sep)
  const candidate = canonical(profile)
  return ['JARVIS', 'JARVIS-Dev'].every((name) => !overlaps(candidate, canonical(paths.join(appdata, name))))
}
function researchFlag(env = process.env, argv = process.argv) {
  const arg = (name) => {
    const hit = argv.find((a) => typeof a === 'string' && a.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : ''
  }
  const selfTest = arg('self-test')
  const profile = arg('self-test-profile')
  const arDir = arg('always-ready-test')
  const isolated = isolatedProfile(selfTest ? profile : arDir, env?.APPDATA)
  const value = env?.JARVIS_RESEARCH
  return isolated && (value === 'fake' || value === '1') ? value : ''
}

/** The wsl.exe argument list. Exported for the test. */
function wslArgs(cfg, procEnv = process.env, argv = process.argv) {
  const port = new URL(cfg.url).port || '8787'
  const nodeDir = cfg.node.replace(/\/[^/]+$/, '')
  const env = [
    `PATH=${nodeDir}:/usr/local/bin:/usr/bin:/bin`,
    'JARVIS_EXIT_WITH_STDIN=1',
    'JARVIS_BRIDGE_HOST=127.0.0.1',
    `JARVIS_BRIDGE_PORT=${port}`,
  ]
  if (cfg.clientKey) env.push(`JARVIS_CLIENT_KEY=${cfg.clientKey}`)
  if (cfg.writes) env.push('JARVIS_ALLOW_WRITES=1')
  const research = researchFlag(procEnv, argv)
  if (research) env.push(`JARVIS_RESEARCH=${research}`)
  return [
    ...(cfg.distro ? ['-d', cfg.distro] : []),
    '--cd',
    cfg.repo,
    '--exec',
    'env',
    '-u', 'JARVIS_RESEARCH',
    ...env,
    cfg.node,
    'bridge/server.mjs',
  ]
}

/** The same list with the per-launch key masked, for main.log. */
const loggable = (args) => args.map((a) => a.replace(/^(JARVIS_CLIENT_KEY=).+$/, '$1…'))

/**
 * The embedded backend's environment: only what Node and Windows need, and
 * which AI to use. Built from scratch so that nothing in the app's own
 * environment — an ANTHROPIC_API_KEY on a developer's machine, say — leaks
 * into it. Credentials go over the process port (see start()).
 */
function embeddedEnv(cfg, env = process.env, argv = process.argv) {
  const keep = ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'Path', 'HOME', 'LANG']
  const out = {}
  for (const k of keep) if (env[k] !== undefined) out[k] = env[k]
  Object.assign(out, {
    NODE_ENV: 'production',
    JARVIS_BRIDGE_HOST: '127.0.0.1',
    JARVIS_BRIDGE_PORT: new URL(cfg.url).port || '8787',
    JARVIS_AI_PROVIDER: cfg.ai?.provider || 'anthropic',
  })
  if (cfg.ai?.baseUrl) out.JARVIS_AI_BASE_URL = cfg.ai.baseUrl
  if (cfg.ai?.model) out.JARVIS_MODEL = cfg.ai.model
  const research = researchFlag(env, argv)
  if (research) out.JARVIS_RESEARCH = research
  return out
}

function createBridgeSupervisor({
  config,
  log,
  bridgeLog,
  onStatus = () => {},
  spawnImpl = spawn,
  forkImpl = null,
  getSecrets = () => null,
}) {
  const cfg = { mode: 'embedded', url: 'http://127.0.0.1:8787', ...config }
  let child = null
  let stopping = false
  let restarts = 0
  let status = { state: 'idle', detail: '' }

  const set = (state, detail = '', ai = null) => {
    status = { state, detail, mode: cfg.mode, url: cfg.url, ...(ai ? { ai } : {}) }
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

  function spawnWsl() {
    const args = wslArgs(cfg)
    log.info(`bridge: wsl.exe ${loggable(args).join(' ')}`)
    return spawnImpl('wsl.exe', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  }

  function forkEmbedded() {
    log.info(`bridge: utility process ${cfg.modulePath} (AI: ${cfg.ai?.provider || 'anthropic'})`)
    const proc = forkImpl(cfg.modulePath, [], {
      serviceName: 'JARVIS backend',
      stdio: 'pipe',
      env: embeddedEnv(cfg),
    })
    // The bridge waits for this before it chooses its AI, so it goes first.
    proc.once('spawn', () => {
      let ai = null
      try {
        ai = getSecrets()
      } catch (err) {
        log.warn(`AI credential unavailable: ${err?.message ?? err}`)
      }
      proc.postMessage({ clientKey: cfg.clientKey || '', ai })
    })
    return proc
  }

  function launch() {
    const proc = cfg.mode === 'embedded' ? forkEmbedded() : spawnWsl()
    child = proc
    proc.stdout?.on('data', (d) => bridgeLog.raw('info', d))
    proc.stderr?.on('data', (d) => bridgeLog.raw('warn', d))
    // A spawn failure (wsl.exe missing) emits 'error' and never 'exit', so
    // both lead here, once.
    let gone = false
    const ended = (code, why) => {
      if (gone) return
      gone = true
      if (child === proc) child = null
      bridgeLog.info(why)
      if (stopping) return
      if (code === EXIT_PORT_IN_USE) {
        set('failed', `port ${new URL(cfg.url).port || '8787'} is used by another program, so JARVIS's backend could not start; see bridge.log`)
        return
      }
      if (restarts < MAX_RESTARTS) {
        restarts++
        set('restarting', `exited with code ${code}; attempt ${restarts} of ${MAX_RESTARTS}`)
        setTimeout(() => {
          if (!stopping) void startChild()
        }, 2000 * restarts)
      } else {
        set('failed', `exited with code ${code} and was restarted ${MAX_RESTARTS} times; see bridge.log`)
      }
    }
    proc.on('error', (err) =>
      ended(null, cfg.mode === 'embedded' ? `backend process failed: ${err?.message ?? err}` : `could not run wsl.exe: ${err.message}`),
    )
    proc.on('exit', (code, signal) => ended(code, `bridge process exited (code ${code}${signal ? `, signal ${signal}` : ''})`))
  }

  const describe = (h) => {
    const where = cfg.mode === 'embedded' ? 'started inside the app' : 'started in WSL'
    const ai = h.ai && !h.ai.ready ? `; AI not available (${h.ai.code})` : ''
    return `${where}${h.stt ? ', ElevenLabs speech available' : ''}${ai}`
  }

  async function startChild() {
    // Quit may have been asked for while we were probing or backing off; and
    // a restart timer from before a stop must not add a second backend.
    if (stopping || child) return status
    launch()
    const h = await waitHealthy(Date.now() + START_TIMEOUT_MS)
    if (h) set('running', describe(h), h.ai ?? null)
    else if (!stopping && child) set('failed', 'started but never answered /health; see bridge.log')
    return status
  }

  return {
    status: () => status,

    async start() {
      // Started again after stop(): Always Ready releases the backend with the
      // window and brings it back with the next one.
      if (child) return status
      stopping = false
      restarts = 0
      set('checking', cfg.url)
      const h = await probe(cfg.url)
      if (stopping) return status
      if (h?.ok) {
        // Already answering: a developer's own `npm start`, or another copy.
        // Never a second one on the same port. A keyed one belongs to another
        // launch and would refuse this window's key, so it is not reusable.
        if (h.keyed) {
          set('failed', 'another JARVIS backend is already running on this port; close the other JARVIS and start again')
          return status
        }
        set('running', 'already running; reusing it', h.ai ?? null)
        return status
      }
      if (cfg.mode === 'external') {
        set('unreachable', `nothing answered at ${cfg.url}`)
        return status
      }
      if (cfg.mode === 'embedded') {
        if (!forkImpl || !cfg.modulePath) {
          set('failed', 'this build has no embedded backend')
          return status
        }
        set('starting', 'inside the app')
        return startChild()
      }
      if (!cfg.repo || !cfg.node) {
        set('failed', 'wsl mode needs "repo" and "node" in the desktop config')
        return status
      }
      set('starting', `in WSL${cfg.distro ? ` (${cfg.distro})` : ''}`)
      return startChild()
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
        // reliably reach. A utility process has no stdin and is simply ended.
        try {
          if (proc.stdin) proc.stdin.end()
          else proc.kill()
        } catch {
          /* already closed */
        }
      })
    },
  }
}

module.exports = { createBridgeSupervisor, probe, wslArgs, embeddedEnv, researchFlag, EXIT_PORT_IN_USE }
