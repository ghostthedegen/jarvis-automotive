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
 */

const { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, session, shell, utilityProcess } = require('electron')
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

  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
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

    // The bridge starts in parallel with the window: the boot sequence takes
    // about ten seconds, which covers a cold WSL start.
    const bridgeReady = bridge.start().catch((err) => log.error('bridge start failed', err))

    win = createWindow({ startUrl, devServerUrl, bridgeUrl: config.bridge.url })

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

  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    event.preventDefault()
    log.info('quitting')
    bridge
      .stop()
      .catch((err) => log.error('bridge stop failed', err))
      .then(async () => {
        // Closing JARVIS is the other safe moment: a downloaded, verified
        // update installs silently and is there next time it is opened.
        if (installing || updater.state().status !== 'ready') return
        session.defaultSession.flushStorageData()
        await updater.install({ relaunch: false })
      })
      .catch((err) => log.error('update install on quit failed', err))
      .finally(() => app.exit(0))
  })

  app.on('window-all-closed', () => app.quit())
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
    if (SELF_TEST) win.showInactive()
    else win.show()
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
