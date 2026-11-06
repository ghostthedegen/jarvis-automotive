'use strict'
/**
 * JARVIS Automotive — the desktop shell.
 *
 * Shows the existing interface (the Vite build in dist/) in its own window,
 * with its own icon, instead of a Chrome tab. Nothing about the interface is
 * redesigned; this file decides only how it is served, what it may touch, and
 * how the window and the bridge start and stop together.
 *
 * Security posture (see lib/security.cjs for each rule):
 *   - The page runs sandboxed, context-isolated, with no Node integration. Its
 *     only door to the shell is preload.cjs: two IPC channels, both validated
 *     here against the sender's origin.
 *   - The interface is served from app://jarvis, a privileged custom scheme,
 *     not file:// (which would make every local file same-origin) and not a
 *     local HTTP server (which any other program could also browse).
 *   - The window never navigates away. Links open in the default browser, and
 *     only http(s) links.
 *   - Microphone, camera, clipboard-write and fullscreen are granted to the
 *     interface's own origin. Every other permission is refused.
 *
 * Lifecycle: one instance (a second launch focuses the first), the bridge
 * supervised alongside the window (lib/bridge.cjs) and stopped on quit, logs in
 * %APPDATA%\JARVIS\logs, and a crashed renderer is reloaded rather than left
 * as a black window.
 *
 * Updates (lib/updater.cjs): checked at start and every few hours, downloaded
 * and verified in the background, installed on a restart the mechanic asks for
 * (refused while the page reports unsaved work) or when they quit.
 *
 * Always Ready (lib/always-ready.cjs, lib/wake.cjs), off unless the person
 * turns it on: closing the window keeps JARVIS in the system tray with only a
 * small offline wake-phrase listener running. The window, the interface and
 * the AI backend are released; "Hey Jarvis" or "Hi Jarvis" brings them back.
 */

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  utilityProcess,
} = require('electron')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const { createLog } = require('./lib/log.cjs')
const { loadConfig } = require('./lib/config.cjs')
const { createBridgeSupervisor } = require('./lib/bridge.cjs')
const { createUpdater } = require('./lib/updater.cjs')
const { registerGarage } = require('./lib/garage.cjs')
const { createCredentialStore } = require('./lib/credentials.cjs')
const { createVoiceprintStore, voiceprintDir } = require('./lib/voiceprint.cjs')
const { normaliseApiKey, testCredential } = require('./lib/ai-setup.cjs')
const { createWakeListener } = require('./lib/wake.cjs')
const { createAlwaysReadyStore, applyStartWithWindows, describe, BACKGROUND_ARG } = require('./lib/always-ready.cjs')
const sec = require('./lib/security.cjs')

/**
 * What this build is: written by desktop/scripts/stamp-build.mjs at package
 * time (gitignored), absent in a plain checkout. The name decides the profile
 * folder (%APPDATA%\<name>), so a test build never shares the mechanic's data.
 */
function readBuildInfo() {
  const fallback = { name: 'JARVIS', appId: 'ai.jarvis.automotive', channel: '', feed: '', commit: '', keys: {} }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8'))
    return {
      name: typeof raw.name === 'string' && /^JARVIS( [A-Za-z]{1,20}){0,3}$/.test(raw.name) ? raw.name : fallback.name,
      appId: typeof raw.appId === 'string' && /^ai\.jarvis\.automotive(\.[a-z]{1,20})?$/.test(raw.appId) ? raw.appId : fallback.appId,
      channel: raw.channel === 'stable' || raw.channel === 'test' ? raw.channel : '',
      feed: typeof raw.feed === 'string' ? raw.feed : '',
      commit: typeof raw.commit === 'string' ? raw.commit.slice(0, 40) : '',
      keys: raw.keys && typeof raw.keys === 'object' ? raw.keys : {},
    }
  } catch {
    return fallback
  }
}
const BUILD = readBuildInfo()

app.setName(BUILD.name)
// Windows groups taskbar buttons and pins by this id; it must match appId in
// electron-builder.yml or the pinned icon and the running window come apart.
if (process.platform === 'win32') app.setAppUserModelId(BUILD.appId)

const argValue = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : ''
}
const SELF_TEST = argValue('self-test')
// The install-and-update test's probe: test-channel builds only (lib/probe.cjs).
const UPDATE_PROBE = BUILD.channel === 'test' ? argValue('update-probe') : ''

// Self-test runs get their own profile, so they never touch the user's saved
// voice settings or history, and never collide with a running instance's lock.
// --self-test-profile names a fresh one, for a run that must start from nothing
// (desktop/scripts/standalone-test-win.mjs).
const SELF_TEST_PROFILE = argValue('self-test-profile')
if (SELF_TEST) {
  app.setPath(
    'userData',
    SELF_TEST_PROFILE && path.isAbsolute(SELF_TEST_PROFILE)
      ? SELF_TEST_PROFILE
      : path.join(app.getPath('temp'), 'jarvis-selftest-profile'),
  )
}

// Started by the "Start with Windows" entry: the tray, not a window, when
// Always Ready is on (lib/always-ready.cjs).
const BACKGROUND = process.argv.includes(BACKGROUND_ARG)

// The Always Ready test (desktop/scripts/always-ready-test-win.mjs) runs the
// real app, tray and listener on a profile of its own, and reads what
// happened from events.jsonl there. Unlike --self-test it does not quit by
// itself: the test drives it like a person would.
const AR_TEST = (() => {
  const dir = argValue('always-ready-test')
  return dir && path.isAbsolute(dir) && !SELF_TEST ? dir : ''
})()
if (AR_TEST) app.setPath('userData', AR_TEST)
const testEvent = (type, data = {}) => {
  if (!AR_TEST) return
  try {
    fs.appendFileSync(path.join(AR_TEST, 'events.jsonl'), `${JSON.stringify({ t: Date.now(), type, ...data })}\n`)
  } catch {
    /* the test reads what it can */
  }
}

const log = createLog(app.getPath('logs'), 'main')
const bridgeLog = createLog(app.getPath('logs'), 'bridge', { mirror: false })
const pageLog = createLog(app.getPath('logs'), 'renderer', { mirror: false })

process.on('uncaughtException', (err) => {
  log.error('uncaught exception', err)
})
process.on('unhandledRejection', (err) => {
  log.error('unhandled rejection', err)
})

// -- one instance ----------------------------------------------------------

// A second JARVIS would fight the first for the microphone and the bridge
// port. Double-clicking the icon again brings the running one forward.
if (!SELF_TEST && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  main()
}

function main() {
  const config = loadConfig({ userData: app.getPath('userData'), resources: process.resourcesPath })
  const distDir = path.join(app.getAppPath(), 'dist')
  const devServerUrl = process.env.JARVIS_DEV_SERVER_URL || config.devServerUrl
  const trusted = sec.trustedOrigins(devServerUrl)
  const startUrl = devServerUrl || `${sec.APP_ORIGIN}/index.html`

  log.info(
    `JARVIS ${app.getVersion()} starting — Electron ${process.versions.electron},` +
      ` ${app.isPackaged ? 'packaged' : 'unpackaged'}, config ${config.file ?? '(defaults)'}`,
  )
  if (config.error) log.warn(config.error)

  // Before ready: the scheme must be registered as standard and secure so the
  // page is a secure context (getUserMedia, Cache API, WebGPU all need one)
  // and fetch/workers/WASM streaming behave as on https.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: sec.APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
    },
  ])

  let win = null
  let bridgeStatus = { state: 'idle', detail: '' }

  const updater = createUpdater({
    current: app.getVersion(),
    // Self-test runs on a throwaway profile; it has no business updating.
    channel: SELF_TEST ? '' : BUILD.channel,
    feed: SELF_TEST || !BUILD.channel ? '' : config.updateFeed || BUILD.feed,
    keys: BUILD.keys,
    // Local, not roaming, app data; never the install folder the installer replaces.
    cacheDir: path.join(process.env.LOCALAPPDATA || app.getPath('userData'), `${BUILD.appId}-updates`),
    log,
    fetchImpl: (url, opts) => net.fetch(url, opts),
    spawnImpl: spawn,
    onState: (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('jarvis:update', s)
    },
  })
  let installing = false

  /**
   * The bundled backend (desktop/scripts/bundle-backend.mjs). An unpackaged
   * run without a bundle uses the source, which has node_modules beside it.
   */
  const bundledBackend = path.join(__dirname, 'lib', 'backend', 'server.mjs')
  const modulePath = app.isPackaged || fs.existsSync(bundledBackend)
    ? bundledBackend
    : path.join(__dirname, '..', 'bridge', 'server.mjs')

  // Made fresh each launch and given only to this app's window: the agent
  // socket refuses anyone without it (bridge/server.mjs, CLIENT_KEY).
  const clientKey = crypto.randomBytes(32).toString('base64url')

  // Self-test runs never read or write the real credential.
  const credentials = createCredentialStore({ dir: app.getPath('userData'), safeStorage, log })
  // Voice ID's profile: per Windows user, kept across upgrades and reinstalls
  // (lib/voiceprint.cjs). Test profiles keep their own.
  const voiceprint = createVoiceprintStore({
    dir: voiceprintDir({
      appData: app.getPath('appData'),
      userData: app.getPath('userData'),
      appId: BUILD.appId,
      isolated: Boolean(SELF_TEST || AR_TEST),
    }),
    safeStorage,
    log,
  })

  /** Restart now: refused by the updater while anything is unsaved. */
  async function restartIntoUpdate() {
    session.defaultSession.flushStorageData()
    if (!(await updater.install({ relaunch: true }))) return false
    installing = true
    // After the reply reaches the page; before-quit then skips its own install.
    setTimeout(() => app.quit(), 200)
    return true
  }
  const bridge = createBridgeSupervisor({
    config: { ...config.bridge, ai: config.ai, modulePath, clientKey },
    log,
    bridgeLog,
    onStatus: (s) => {
      bridgeStatus = s
    },
    forkImpl: (file, args, opts) => utilityProcess.fork(file, args, opts),
    getSecrets: () => credentials.load(),
  })
  // Start and stop in order: closing to the tray and a wake straight after
  // must not race a start against the stop still in progress.
  let bridgeOp = Promise.resolve()
  // A start still queued when Quit Completely is chosen never runs: it would
  // reset the supervisor's stop and hold the quit behind its health check.
  const startBridge = () =>
    (bridgeOp = bridgeOp
      .then(() => (quitting ? null : bridge.start()))
      .catch((err) => log.error('bridge start failed', err)))
  // A stop also cuts short a start still in progress (one stuck waiting for
  // /health would otherwise hold Quit for its whole timeout), then runs again
  // in order for a start that was queued behind it.
  const stopBridge = () => {
    const now = bridge.stop()
    return (bridgeOp = Promise.all([bridgeOp, now])
      .then(() => bridge.stop())
      .catch((err) => log.error('bridge stop failed', err)))
  }

  // -- Always Ready ------------------------------------------------------------

  const alwaysReady = createAlwaysReadyStore({ dir: app.getPath('userData'), log })
  let arSettings = SELF_TEST || UPDATE_PROBE ? { enabled: false, startWithWindows: false } : alwaysReady.load()
  /** Stop/Start Listening in the tray: for this run only. */
  let listeningWanted = true
  let tray = null
  let settingsWin = null
  let quitting = false
  /** When the last wake asked for a window; the page takes it once (jarvis:wake-take). */
  let pendingWakeAt = 0
  /** The window's own voice loop holds the microphone (jarvis:voice-active). */
  let pageVoice = false
  let toldAboutTray = false

  const wake = createWakeListener({
    exePath: app.isPackaged
      ? path.join(process.resourcesPath, 'wake', 'JarvisWake.exe')
      : path.join(__dirname, 'wake', 'bin', 'JarvisWake.exe'),
    log,
    onWake: ({ phrase, confidence }) => {
      if (quitting || !arSettings.enabled || !listeningWanted) return
      testEvent('wake', { phrase, confidence })
      openWindow({ wake: true })
    },
    onState: (s) => {
      testEvent('listener', s)
      refreshTray()
    },
  })

  /** Listening is wanted when Always Ready is on and not stopped from the tray. */
  function syncListener() {
    if (arSettings.enabled && listeningWanted) wake.start()
    else void wake.stop()
    refreshTray()
  }

  function publicState() {
    const l = wake.state()
    return {
      enabled: arSettings.enabled,
      startWithWindows: arSettings.startWithWindows,
      listeningWanted,
      listener: l.state,
      device: l.device,
      status: describe(arSettings, l, { listeningWanted }),
    }
  }

  function refreshTray() {
    const state = publicState()
    if (tray && !tray.isDestroyed()) {
      // Windows cuts tray tooltips at 127 characters.
      tray.setToolTip(`JARVIS — ${state.status}`.slice(0, 127))
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: state.status, enabled: false },
          { type: 'separator' },
          { label: 'Open JARVIS', click: () => openWindow() },
          {
            label: listeningWanted ? 'Stop Listening' : 'Start Listening',
            enabled: arSettings.enabled,
            click: () => setListening(!listeningWanted),
          },
          { label: 'Settings…', click: openSettings },
          { type: 'separator' },
          { label: 'Quit Completely', click: () => app.quit() },
        ]),
      )
    }
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('jarvis:ar-state', state)
  }

  function setListening(on) {
    listeningWanted = on
    log.info(`always ready: ${on ? 'listening started' : 'listening stopped'} from the tray`)
    syncListener()
  }

  /**
   * The Always Ready test's hands (AR_TEST only): what a person does in the
   * tray and the Always Ready window, asked for through a file in the test's
   * own profile, and carried out by the same functions the menu calls.
   */
  function watchTestCommands() {
    const file = path.join(AR_TEST, 'command.json')
    setInterval(() => {
      let cmd
      try {
        cmd = JSON.parse(fs.readFileSync(file, 'utf8'))
        fs.rmSync(file)
      } catch {
        return
      }
      testEvent('command', { cmd: cmd.cmd })
      if (cmd.cmd === 'quit') app.quit()
      else if (cmd.cmd === 'stop-listening') setListening(false)
      else if (cmd.cmd === 'start-listening') setListening(true)
      else if (cmd.cmd === 'settings') testEvent('settings-result', setAlwaysReady(cmd.patch))
      else if (cmd.cmd === 'close-window' && win && !win.isDestroyed()) win.close()
      else if (cmd.cmd === 'input' && win && !win.isDestroyed() && Array.isArray(cmd.events)) {
        // Real input through Chromium's pipeline, hit-tested like a person's
        // click or key press, but only into this window.
        win.webContents.focus()
        for (const e of cmd.events) win.webContents.sendInputEvent(e)
        testEvent('input', { count: cmd.events.length })
      } else if (cmd.cmd === 'screenshot' && win && !win.isDestroyed()) {
        void win.webContents.capturePage().then((img) => {
          const file = path.join(AR_TEST, `${String(cmd.name ?? 'shot').replace(/[^\w-]/g, '')}.png`)
          fs.writeFileSync(file, img.toPNG())
          testEvent('screenshot', { file })
        })
      } else if (cmd.cmd === 'window-state') {
        const w = win && !win.isDestroyed() ? win : null
        testEvent('window-state', { exists: !!w, visible: !!w?.isVisible(), fullScreen: !!w?.isFullScreen(), focused: !!w?.isFocused() })
      } else if (win && !win.isDestroyed() && ['press-exit', 'confirm-exit', 'choose-tray', 'probe-dialog', 'read-status', 'read-voice', 'type-draft', 'type-text', 'garage-create', 'garage-records', 'power-on'].includes(cmd.cmd)) {
        // The page as a person sees it: the real button, the real readouts.
        const js = {
          'press-exit': `(() => { const b = document.querySelector('.ax-exit'); if (!b) return false; b.click(); return true })()`,
          'confirm-exit': `(() => { const d = document.querySelector('.ax-confirm'); const b = d && [...d.querySelectorAll('button')].find((x) => /Exit and discard|Exit completely/.test(x.textContent)); if (!b) return null; const text = d.textContent; b.click(); return text })()`,
          'choose-tray': `(() => { const d = document.querySelector('.ax-confirm'); const b = d && [...d.querySelectorAll('button')].find((x) => /Close to tray/.test(x.textContent)); if (!b) return null; const text = d.textContent; b.click(); return text })()`,
          // What the eye and the mouse get: where each button is, how it is
          // painted, and what a click at its centre would actually land on.
          'probe-dialog': `(() => { const d = document.querySelector('.ax-confirm'); const exit = document.querySelector('.ax-exit')?.getBoundingClientRect(); const box = (r) => r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; if (!d) return { open: false, dpr: devicePixelRatio, exit: box(exit) }; return { open: true, dpr: devicePixelRatio, exit: box(exit), inBody: d.parentElement?.parentElement === document.body, focused: document.activeElement?.textContent ?? null, buttons: [...d.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); const c = getComputedStyle(b); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { text: b.textContent, disabled: b.disabled, x: r.x + r.width / 2, y: r.y + r.height / 2, color: c.color, background: c.backgroundColor, border: c.borderColor, opacity: c.opacity, pointerEvents: c.pointerEvents, hitsItself: hit === b || b.contains(hit) } }) } })()`,
          'read-status': `(() => ({ badge: document.querySelector('.ax-online:not(.ax-voice-off)')?.textContent ?? null, row: [...document.querySelectorAll('.ax-sys-row')].map((r) => r.textContent).find((t) => t.startsWith('Claude AI')) ?? null, exitButton: !!document.querySelector('.ax-exit'), dialog: document.querySelector('.ax-confirm')?.textContent ?? null }))()`,
          // The voice loop's own state and what the mechanic sees of it: the
          // microphone indicator, the conversation, and any change waiting to be confirmed.
          'read-voice': `(() => ({ voice: JSON.parse(JSON.stringify(window.__voice ?? null)), stt: JSON.parse(JSON.stringify(window.__jarvisStt?.state ?? null)), chip: document.querySelector('.ax-mic-state')?.textContent ?? null, input: [...document.querySelectorAll('.ax-sys-row')].map((r) => r.textContent).find((t) => t.startsWith('Voice Input')) ?? null, messages: [...document.querySelectorAll('.ax-msg')].slice(-6).map((m) => m.textContent), preview: document.querySelector('.gr-preview')?.textContent ?? null, error: document.querySelector('.ax-error, [role=alert]')?.textContent ?? null }))()`,
          'type-draft': `(() => { const i = document.querySelector('.ax-input'); if (!i) return false; i.focus(); return true })()`,
          'type-text': `(() => { const i = document.querySelector('.ax-input'); if (!i) return false; i.focus(); return true })()`,
          // A workbook of the test's own, in the test's own profile.
          'garage-create': `window.jarvisDesktop.garage.call('createWorkbook', { name: 'Voice test garage' }).then((r) => ({ ok: r.ok, id: r.result?.active?.id ?? null }))`,
          'garage-records': `window.jarvisDesktop.garage.call('records', {}).then((r) => r.ok ? { customers: r.result.customers.map((c) => ({ name: c.name, phone: c.phone, status: c.status })), vehicles: r.result.vehicles.map((v) => ({ registration: v.registration, customerId: v.customerId, status: v.status })) } : { error: r.error })`,
          'power-on': `(() => { const b = document.querySelector('button.ignition'); if (!b) return false; b.click(); return true })()`,
        }[cmd.cmd]
        if (cmd.cmd === 'type-text') {
          void win.webContents.executeJavaScript(js).then((ok) => {
            if (ok) {
              void win.webContents.insertText(String(cmd.text ?? '').slice(0, 300)).then(() =>
                win.webContents.executeJavaScript(`document.querySelector('.ax-composer')?.requestSubmit()`),
              )
            }
            testEvent(cmd.cmd, { result: ok })
          })
          return
        }
        if (cmd.cmd === 'type-draft') {
          void win.webContents.executeJavaScript(js).then((ok) => {
            if (ok) win.webContents.insertText('check the brake pads')
            testEvent(cmd.cmd, { result: ok })
          })
          return
        }
        win.webContents
          .executeJavaScript(js)
          .then((result) => testEvent(cmd.cmd, { result }))
          .catch((err) => testEvent(cmd.cmd, { error: String(err?.message ?? err) }))
      }
    }, 300).unref()
  }

  /** Only the person changes these, in the Always Ready window. */
  function setAlwaysReady(patch) {
    const next = { ...arSettings }
    if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled
    if (typeof patch?.startWithWindows === 'boolean') next.startWithWindows = patch.startWithWindows
    if (!alwaysReady.save(next)) return { ...publicState(), error: 'The setting could not be saved.' }
    let error = ''
    if (next.startWithWindows !== arSettings.startWithWindows) {
      let ok = false
      try {
        ok = applyStartWithWindows(app, next.startWithWindows)
      } catch (err) {
        log.warn(`start with Windows: ${err?.message ?? err}`)
      }
      if (!ok) {
        error = 'Windows did not accept the change to “Start with Windows”.'
        next.startWithWindows = arSettings.startWithWindows
        alwaysReady.save(next)
      }
    }
    if (next.enabled && !arSettings.enabled) listeningWanted = true
    arSettings = next
    log.info(`always ready: ${next.enabled ? 'on' : 'off'}, start with Windows ${next.startWithWindows ? 'on' : 'off'}`)
    testEvent('settings', next)
    syncListener()
    // Turned off with the window already released: nothing is left to show.
    if (!next.enabled && !win && !settingsWin) app.quit()
    return error ? { ...publicState(), error } : publicState()
  }

  function bringToFront(w) {
    if (!w || w.isDestroyed()) return
    // Back from the tray or the taskbar: full screen again, as it opened. A
    // window already on screen keeps whatever F11 made it.
    const returning = !w.isVisible() || w.isMinimized()
    if (w.isMinimized()) w.restore()
    // A program in the background may not take the foreground by itself;
    // briefly topmost is how a window asked for by voice still comes forward.
    w.setAlwaysOnTop(true)
    w.show()
    if (returning && !w.isFullScreen()) w.setFullScreen(true)
    w.focus()
    w.moveTop()
    setTimeout(() => {
      if (!w.isDestroyed()) w.setAlwaysOnTop(false)
    }, 400)
  }

  // -- Claude AI status (Settings) ----------------------------------------------

  /** The embedded backend answers with the stored credential; WSL mode with a Claude Code login. */
  const keyApplies = () => config.bridge.mode === 'embedded' && config.ai.provider === 'anthropic'

  async function backendHealth() {
    try {
      const res = await fetch(`${config.bridge.url}/health`, { signal: AbortSignal.timeout(2000) })
      return res.ok ? await res.json() : null
    } catch {
      return null
    }
  }

  /** Backend reachability and AI readiness, told apart. Nothing secret. */
  async function aiStatus() {
    const health = await backendHealth()
    return {
      mode: config.bridge.mode,
      backend: health?.ok ? 'connected' : bridgeStatus?.state === 'starting' || bridgeStatus?.state === 'checking' ? 'starting' : 'not running',
      ai: health?.ai ?? null,
      credential: credentials.info(),
      keyApplies: keyApplies(),
    }
  }

  /** Test Connection: the backend, then the stored key if any. No billed request (ai-setup.cjs). */
  async function aiTest() {
    const st = await aiStatus()
    const lines = []
    let ok = true
    if (st.backend !== 'connected') {
      ok = false
      lines.push("JARVIS's AI backend is not running, so questions cannot be answered. Garage records and scans still work.")
    } else if (st.ai?.provider === 'claude-code') {
      lines.push("Backend connected. This development build answers with this PC's Claude Code login, so it needs no API key. The login itself is checked when a question is asked.")
    } else if (st.ai?.provider === 'none') {
      ok = false
      lines.push('Backend connected, but AI is switched off in this build.')
    } else {
      lines.push(`Backend connected. Claude API: ${st.ai?.ready ? 'configured' : 'not configured'}.`)
    }
    const credential = credentials.load()
    if (credential || keyApplies()) {
      const t = await testCredential({ credential, baseUrl: keyApplies() ? config.ai.baseUrl : '' })
      if (keyApplies()) ok = ok && t.ok
      lines.push(keyApplies() ? t.message : `Stored API key (used by the standalone app): ${t.message}`)
    }
    log.info(`AI test: ${ok ? 'passed' : 'failed'}`)
    return { ok, message: lines.join(' '), status: await aiStatus() }
  }

  /** A new or removed key reaches the embedded backend when it next starts: now, if it is running. */
  async function applyCredential() {
    if (!keyApplies()) return ' This development build answers with the Claude Code login; the key is used by the standalone app.'
    if (!win || win.isDestroyed() || quitting) return ' It is used the next time JARVIS opens.'
    await stopBridge()
    void startBridge()
    return ' The AI backend is restarting to use it.'
  }

  /**
   * Show JARVIS: the existing window if there is one, otherwise a new one with
   * the backend started again. Never a second window. A wake also tells the
   * page, which powers up or answers (App.tsx, onWake from the desktop).
   */
  function openWindow({ wake: woken = false } = {}) {
    if (quitting) return
    if (woken) pendingWakeAt = Date.now()
    if (!win || win.isDestroyed()) {
      log.info(woken ? 'opening the window: wake phrase' : 'opening the window')
      void startBridge()
      win = createWindow({ startUrl, devServerUrl, bridgeUrl: config.bridge.url })
      wireWindow(win)
      testEvent('window-created', { woken })
      return
    }
    bringToFront(win)
    testEvent('window-shown', { woken })
    if (woken) win.webContents.send('jarvis:wake')
  }

  /**
   * One recogniser per microphone. While the window is on screen with its own
   * voice loop listening, that loop hears "Hi Jarvis" itself, and the
   * background listener is paused: running both, Windows stopped the
   * listener's audio every time the window opened the microphone (logged as
   * capture_stalled, every few seconds), and when both did hear the phrase the
   * second wake greeted over the command that followed it. Hidden, minimised
   * or closed, the listener has the microphone back.
   */
  function syncListenerWithWindow() {
    const w = win
    const own = pageVoice && w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()
    if (own) wake.pause('window')
    else wake.resume('window')
  }

  function wireWindow(w) {
    for (const ev of ['show', 'hide', 'minimize', 'restore']) w.on(ev, syncListenerWithWindow)
    // A reload or a crashed renderer has let go of the microphone, whatever it said last.
    const released = () => {
      pageVoice = false
      syncListenerWithWindow()
    }
    w.webContents.on('did-start-loading', released)
    w.webContents.on('render-process-gone', released)
    w.on('close', (event) => {
      if (quitting || !arSettings.enabled) return
      event.preventDefault()
      const unsaved = updater.state().unsaved ?? []
      if (unsaved.length) {
        // Closing must never lose work: the window is only hidden.
        w.hide()
        log.info(`window hidden to the tray; kept for unsaved work: ${unsaved.join(', ')}`)
        testEvent('window-hidden', { unsaved })
      } else {
        // Everything but the listener goes: the interface, its microphone,
        // its memory, and the AI backend. A wake brings them back.
        log.info('window closed to the tray; interface and backend released')
        session.defaultSession.flushStorageData()
        if (win === w) win = null
        w.destroy()
        void stopBridge()
        testEvent('window-released')
      }
      if (!toldAboutTray && tray && !tray.isDestroyed()) {
        toldAboutTray = true
        tray.displayBalloon({
          iconType: 'info',
          title: 'JARVIS is still ready',
          content: 'Say “Hey Jarvis” to open it. Right-click the tray icon to stop listening or quit completely.',
        })
      }
    })
    // Windows signing out or restarting: let the window go.
    w.on('session-end', () => {
      quitting = true
    })
    w.on('closed', () => {
      if (win === w) win = null
      pageVoice = false
      syncListenerWithWindow()
    })
  }

  function openSettings() {
    if (settingsWin && !settingsWin.isDestroyed()) {
      bringToFront(settingsWin)
      return
    }
    const icon = path.join(__dirname, 'build', 'icon.ico')
    settingsWin = new BrowserWindow({
      width: 520,
      height: 500,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      backgroundColor: '#01060c',
      title: 'JARVIS — Always Ready',
      icon: fs.existsSync(icon) ? icon : undefined,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'always-ready-preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    })
    settingsWin.removeMenu()
    const w = settingsWin
    w.once('ready-to-show', () => bringToFront(w))
    w.on('closed', () => {
      if (settingsWin === w) settingsWin = null
    })
    void w.loadFile(path.join(__dirname, 'always-ready.html'))
    testEvent('settings-opened')
  }

  app.on('second-instance', (_event, argv) => {
    // A second "start at sign-in" (or a double-click of the icon): one JARVIS.
    if (argv.includes(BACKGROUND_ARG)) return
    openWindow()
  })

  app.whenReady().then(async () => {
    const ses = session.defaultSession

    ses.protocol.handle(sec.APP_SCHEME, async (req) => {
      const url = new URL(req.url)
      if (url.host !== sec.APP_HOST) return new Response('not found', { status: 404 })
      let file = sec.resolveAsset(distDir, url.pathname)
      if (!file) return new Response('forbidden', { status: 403 })
      // A path with no extension is a route, not a file: the single page.
      if (!fs.existsSync(file) && !path.extname(file)) file = path.join(distDir, 'index.html')
      if (!fs.existsSync(file)) return new Response('not found', { status: 404 })
      return net.fetch(pathToFileURL(file).toString())
    })

    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const ok = sec.allowPermission(permission, details.requestingUrl || wc.getURL(), trusted, details.mediaTypes)
      if (!ok) log.warn(`refused permission ${permission} for ${details.requestingUrl || wc.getURL()}`)
      callback(ok)
    })
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      sec.allowPermission(permission, requestingOrigin, trusted),
    )
    ses.setDevicePermissionHandler(() => false)

    ipcMain.handle('jarvis:open-external', async (event, url) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return false
      if (typeof url !== 'string' || !sec.isSafeExternal(url)) {
        log.warn(`refused to open ${String(url).slice(0, 200)}`)
        return false
      }
      await shell.openExternal(url)
      return true
    })
    // The agent socket's key, asked for over IPC rather than passed on the
    // renderer's command line, where any program on the PC could read it.
    ipcMain.handle('jarvis:bridge-key', (event) => (sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? clientKey : null))
    ipcMain.handle('jarvis:update-state', (event) =>
      sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? { ...updater.state(), commit: BUILD.commit } : null,
    )
    ipcMain.handle('jarvis:update-check', async (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return null
      return updater.check()
    })
    ipcMain.handle('jarvis:update-install', async (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return false
      return restartIntoUpdate()
    })
    ipcMain.on('jarvis:unsaved', (event, list) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return
      updater.setUnsaved(list)
    })
    // A wake that asked for the window, taken once by the page. A minute old
    // is stale: the window took too long, and nobody is waiting any more.
    ipcMain.handle('jarvis:wake-take', (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return false
      const fresh = pendingWakeAt > 0 && Date.now() - pendingWakeAt < 60_000
      pendingWakeAt = 0
      if (fresh) testEvent('wake-taken')
      return fresh
    })
    ipcMain.on('jarvis:voice-active', (event, on) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return
      if (!win || win.isDestroyed() || win.webContents !== event.sender) return
      if (pageVoice === (on === true)) return
      pageVoice = on === true
      log.info(`voice: the window ${pageVoice ? 'has' : 'released'} the microphone`)
      syncListenerWithWindow()
    })
    // The page's own wake word, heard while its window was hidden or minimised.
    ipcMain.on('jarvis:page-wake', (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return
      if (!win || win.isDestroyed() || win.webContents !== event.sender) return
      if (!win.isVisible() || win.isMinimized()) bringToFront(win)
    })
    // Exit JARVIS (the interface's button): everything stops, the wake
    // listener too, unlike closing the window to the tray. In full screen it
    // is the only way out on screen, so with Always Ready on it asks first and
    // offers the tray instead; unsaved work is listed back the same way.
    ipcMain.handle('jarvis:exit', (event, confirmed) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return null
      const unsaved = updater.state().unsaved ?? []
      if ((unsaved.length || arSettings.enabled) && confirmed !== true) {
        return { ok: false, unsaved, alwaysReady: arSettings.enabled }
      }
      log.info(`Exit JARVIS from the interface${unsaved.length ? ` (discarding: ${unsaved.join(', ')})` : ''}`)
      testEvent('exit')
      quitting = true
      // After the reply reaches the page.
      setTimeout(() => app.quit(), 100)
      return { ok: true, unsaved: [] }
    })

    // Close to tray (the Exit dialog's other choice): the window's own close,
    // so Always Ready keeps listening exactly as after the title bar's X.
    ipcMain.handle('jarvis:close-window', (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return false
      if (!win || win.isDestroyed() || win.webContents !== event.sender) return false
      log.info('Close to tray from the interface')
      testEvent('close-to-tray')
      win.close()
      return true
    })

    // Settings → Claude AI. The key travels page → here once, is encrypted
    // into the credential store, and is never logged, returned or shown.
    ipcMain.handle('jarvis:ai-status', async (event) => (sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? aiStatus() : null))
    ipcMain.handle('jarvis:ai-set-key', async (event, raw) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return null
      const value = normaliseApiKey(raw)
      if (!value) return { ok: false, message: 'That is not an Anthropic API key. They start “sk-ant-”.' }
      if (!credentials.save({ kind: 'apiKey', value })) {
        return { ok: false, message: 'Not saved: Windows could not encrypt it for this user. Nothing was written.' }
      }
      return { ok: true, message: `Saved, encrypted for this Windows user.${await applyCredential()}` }
    })
    ipcMain.handle('jarvis:ai-clear-key', async (event) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return null
      if (!credentials.clear()) return { ok: false, message: 'The stored key could not be removed; see main.log.' }
      return { ok: true, message: `Removed.${await applyCredential()}` }
    })
    ipcMain.handle('jarvis:ai-test', async (event) => (sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? aiTest() : null))

    // Settings → Voice ID. The profile is a voice signature, not audio; it is
    // encrypted for this Windows user (lib/voiceprint.cjs) and never logged.
    // The page gets it back because the comparison runs there, next to the
    // microphone; no other window or origin is answered.
    ipcMain.handle('jarvis:voiceprint-get', (event) => (sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? voiceprint.load() : null))
    ipcMain.handle('jarvis:voiceprint-set', (event, profile) =>
      sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? voiceprint.save(profile) : null,
    )
    ipcMain.handle('jarvis:voiceprint-clear', (event) => (sec.isTrusted(event.senderFrame?.url ?? '', trusted) ? voiceprint.clear() : null))

    // The Always Ready window's channels: answered for that window only.
    const fromSettings = (event) => !!settingsWin && !settingsWin.isDestroyed() && event.sender === settingsWin.webContents
    ipcMain.handle('jarvis:ar-get', (event) => (fromSettings(event) ? publicState() : null))
    ipcMain.handle('jarvis:ar-set', (event, patch) => (fromSettings(event) ? setAlwaysReady(patch) : null))
    ipcMain.handle('jarvis:ar-mic-settings', async (event) => {
      if (!fromSettings(event)) return false
      await shell.openExternal('ms-settings:privacy-microphone')
      return true
    })
    const garage = registerGarage({
      app,
      ipcMain,
      dialog,
      shell,
      isTrusted: (url) => sec.isTrusted(url, trusted),
      getWindow: () => (win && !win.isDestroyed() ? win : null),
      log,
    })
    ipcMain.on('jarvis:log', (event, level, message) => {
      if (!sec.isTrusted(event.senderFrame?.url ?? '', trusted)) return
      const lvl = level === 'error' || level === 'warn' ? level : 'info'
      pageLog[lvl](String(message).slice(0, 4000))
    })

    // A credential handed over in the environment is encrypted into the store
    // and removed from this process before anything is started (credentials.cjs).
    if (config.bridge.mode === 'embedded') credentials.importFromEnv(process.env)

    if (!SELF_TEST && !UPDATE_PROBE) {
      const icon = path.join(__dirname, 'build', 'icon.ico')
      tray = new Tray(icon)
      tray.on('click', () => openWindow())
      // Locked or asleep: nobody is at the PC to call it, so the microphone is
      // released until they are back.
      powerMonitor.on('lock-screen', () => wake.pause('locked'))
      powerMonitor.on('unlock-screen', () => wake.resume('locked'))
      powerMonitor.on('suspend', () => wake.pause('asleep'))
      powerMonitor.on('resume', () => wake.resume('asleep'))
      // Keep the sign-in entry pointing at this copy of JARVIS.exe.
      if (arSettings.startWithWindows) {
        try {
          applyStartWithWindows(app, true)
        } catch (err) {
          log.warn(`start with Windows: ${err?.message ?? err}`)
        }
      }
      syncListener()
    }
    if (AR_TEST) watchTestCommands()
    testEvent('started', { background: BACKGROUND, alwaysReady: arSettings.enabled, pid: process.pid })

    // At sign-in with Always Ready on: the tray and the listener only. The
    // window and the backend start when someone says "Hey Jarvis".
    if (BACKGROUND && arSettings.enabled) {
      log.info('started in the tray (Always Ready)')
      setTimeout(() => void updater.check(), 15_000)
      setInterval(() => void updater.check(), 6 * 60 * 60 * 1000).unref()
      return
    }

    // The bridge starts in parallel with the window: the boot sequence takes
    // about ten seconds, which covers a cold WSL start.
    const bridgeReady = startBridge()

    win = createWindow({ startUrl, devServerUrl, bridgeUrl: config.bridge.url })
    wireWindow(win)

    if (SELF_TEST) {
      win.webContents.once('did-finish-load', async () => {
        await bridgeReady
        // Let the page's own boot code settle before probing it.
        await new Promise((r) => setTimeout(r, 1500))
        const { runSelfTest } = require('./lib/selftest.cjs')
        await runSelfTest({
          win,
          out: SELF_TEST,
          audioDir: argValue('self-test-audio'),
          sttDevice: argValue('self-test-stt-device'),
          sttModel: argValue('self-test-stt-model'),
          askText: decodeURIComponent(argValue('self-test-ask')),
          bridgeUrl: config.bridge.url,
          garage,
          log,
          extra: () => ({
            versions: { app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome },
            packaged: app.isPackaged,
            bridge: bridgeStatus,
            config: config.file,
            logs: app.getPath('logs'),
          }),
        })
        app.quit()
      })
    }

    if (UPDATE_PROBE) {
      win.webContents.once('did-finish-load', async () => {
        await bridgeReady
        await new Promise((r) => setTimeout(r, 1500))
        void updater.check()
        const { runProbe } = require('./lib/probe.cjs')
        await runProbe({
          win,
          out: UPDATE_PROBE,
          seed: process.argv.includes('--update-probe-seed'),
          waitSeconds: Number(argValue('update-probe-wait')) || 0,
          claude: process.argv.includes('--update-probe-claude'),
          // The same path as the Settings button (jarvis:update-install).
          restart: process.argv.includes('--update-probe-restart') ? restartIntoUpdate : null,
          updater,
          bridgeUrl: config.bridge.url,
          extra: () => ({ version: app.getVersion(), commit: BUILD.commit, channel: BUILD.channel, userData: app.getPath('userData') }),
        })
        app.quit()
      })
    } else if (!SELF_TEST) {
      // After the boot sequence, then every six hours for a PC left on all week.
      // A failure is logged and shown in Settings; JARVIS carries on regardless.
      setTimeout(() => void updater.check(), 15_000)
      setInterval(() => void updater.check(), 6 * 60 * 60 * 1000).unref()
    }
  })

  // Hardening for every web contents, including any the page manages to
  // create: no navigation off the interface, no new windows, no <webview>.
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (sec.isTrusted(url, trusted)) return
      event.preventDefault()
      log.warn(`blocked navigation to ${url.slice(0, 200)}`)
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (sec.isSafeExternal(url)) void shell.openExternal(url)
      else log.warn(`refused window.open of ${url.slice(0, 200)}`)
      return { action: 'deny' }
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })

  app.on('child-process-gone', (_e, details) => {
    log.warn(`child process gone: ${details.type} ${details.reason} (exit ${details.exitCode})`)
  })

  // Quit Completely (or any quit): the listener, its microphone and the
  // backend all stop before the process exits.
  let quitStarted = false
  app.on('before-quit', (event) => {
    if (quitStarted) return
    quitStarted = true
    quitting = true
    event.preventDefault()
    log.info('quitting')
    Promise.all([stopBridge(), wake.stop()])
      .then(async () => {
        // Closing JARVIS is the other safe moment: a downloaded, verified
        // update installs silently and is there next time it is opened.
        if (installing || updater.state().status !== 'ready') return
        session.defaultSession.flushStorageData()
        await updater.install({ relaunch: false })
      })
      .catch((err) => log.error('update install on quit failed', err))
      .finally(() => {
        if (tray && !tray.isDestroyed()) tray.destroy()
        testEvent('quit')
        app.exit(0)
      })
  })

  // With Always Ready on, the last window closing leaves JARVIS in the tray.
  app.on('window-all-closed', () => {
    if (quitting || !arSettings.enabled) app.quit()
  })
}

function createWindow({ startUrl, devServerUrl, bridgeUrl }) {
  const icon = path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#01060c',
    title: 'J.A.R.V.I.S.',
    icon: fs.existsSync(icon) ? icon : undefined,
    autoHideMenuBar: true,
    // Full screen from the start, however it was opened (shortcut, tray or
    // voice); F11 toggles. The self-test keeps a fixed window for its pictures.
    fullscreen: !SELF_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      // The voice loop and the reactor run while the window is behind another
      // one — a mechanic talks to it from under the car, not while looking.
      backgroundThrottling: false,
      // The bridge the supervisor is managing, so the page connects to the
      // same one rather than the address baked in at build time.
      additionalArguments: [`--jarvis-version=${app.getVersion()}`, `--jarvis-bridge-url=${bridgeUrl}`],
      devTools: !app.isPackaged || process.env.JARVIS_DEVTOOLS === '1',
    },
  })
  win.removeMenu()

  win.once('ready-to-show', () => {
    if (SELF_TEST) {
      win.showInactive()
      return
    }
    // Opened by voice from the tray the window must still come forward, which
    // Windows does not allow a background program by default.
    win.setAlwaysOnTop(true)
    win.show()
    win.focus()
    setTimeout(() => {
      if (!win.isDestroyed()) win.setAlwaysOnTop(false)
    }, 400)
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen())
      event.preventDefault()
    } else if (input.control && input.shift && input.key.toLowerCase() === 'i') {
      // A no-op in a packaged build unless JARVIS_DEVTOOLS=1 (webPreferences).
      win.webContents.toggleDevTools()
      event.preventDefault()
    } else if (input.control && !input.shift && input.key.toLowerCase() === 'r') {
      win.webContents.reload()
      event.preventDefault()
    }
  })

  win.webContents.on('console-message', (event, ...legacy) => {
    // Electron 35+ passes one event object; older builds passed positionals.
    const level = event.level ?? ['debug', 'info', 'warning', 'error'][legacy[0]] ?? 'info'
    const message = event.message ?? legacy[1] ?? ''
    if (level === 'warning') pageLog.warn(message)
    else if (level === 'error') pageLog.error(message)
    else if (/^\[jarvis\]/.test(message)) pageLog.info(message)
  })

  let crashes = 0
  win.webContents.on('render-process-gone', (_e, details) => {
    log.error(`renderer gone: ${details.reason} (exit ${details.exitCode})`)
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    // Reload once or twice; a renderer that keeps dying needs a person.
    if (++crashes <= 2) {
      win.webContents.reload()
    } else {
      dialog.showErrorBox(
        'JARVIS stopped responding',
        `The interface crashed ${crashes} times. Details are in:\n${app.getPath('logs')}`,
      )
    }
  })

  win.webContents.on('did-fail-load', (_e, code, description, url) => {
    log.error(`failed to load ${url}: ${description} (${code})`)
    if (devServerUrl && url.startsWith(devServerUrl)) {
      dialog.showErrorBox('JARVIS', `Could not reach the dev server at ${devServerUrl}.\nStart it with: npm run dev`)
    }
  })

  void win.loadURL(startUrl)
  return win
}
