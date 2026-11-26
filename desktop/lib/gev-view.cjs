'use strict'
/**
 * The God's Eye surface: one WebContentsView inside the JARVIS window.
 *
 * It has its own partition, no preload, no Node, no permissions, no audio and
 * no way to open other windows or leave the configured loopback origin. The
 * renderer only says where the view's rectangle is; everything else is here.
 * Nothing about the page (URL fragment, places) is ever logged.
 */

const adapter = require('./gev-adapter.cjs')

const PARTITION = 'persist:gev'
const BASE = 'app://gev'
const ENTRY = `${BASE}/index.html?embed=1`
const POLL_MS = 1500
const READY_TIMEOUT_MS = 120_000
const IDLE_MS = 5 * 60 * 1000
const PERMISSION_NONE = () => false

/** Deny every permission, device and capture request on the globe's own partition. */
function lockSession(ses) {
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(PERMISSION_NONE)
  ses.setDevicePermissionHandler(PERMISSION_NONE)
  ses.setDisplayMediaRequestHandler?.((_request, callback) => callback({}))
  ses.setUSBProtectedClassesHandler?.(() => [])
}

const WEB_PREFERENCES = (isPackaged) => ({
  partition: PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
  devTools: !isPackaged,
  backgroundThrottling: true,
  safeDialogs: true,
})

/** True only for a document of the globe's own scheme and host. */
const isGevUrl = (url) => {
  try {
    const u = new URL(url)
    return u.protocol === 'app:' && u.host === 'gev'
  } catch {
    return false
  }
}

function createGevView({ electron, getWindow, registerProtocol = () => {}, log = () => {}, onChange = () => {}, idleMs = IDLE_MS, pollMs = POLL_MS, readyTimeoutMs = READY_TIMEOUT_MS }) {
  const { WebContentsView, session, app } = electron
  let view = null
  let phase = 'off'
  let camera = null
  let rows = []
  let selection = null
  let pollTimer = null
  let loadedAt = 0
  let injected = false
  let rect = null // { x, y, width, height } in the page's CSS pixels
  let wanted = false // the renderer's globe area is on screen
  let windowHidden = false
  let idleTimer = null
  let reloaded = false
  let winOff = null

  const alive = () => !!view && !view.webContents.isDestroyed()
  const setPhase = (p) => {
    if (p === phase) return
    phase = p
    onChange()
  }

  function bounds() {
    const win = getWindow()
    if (!win || win.isDestroyed() || !rect) return { x: 0, y: 0, width: 0, height: 0 }
    const zoom = Number(win.webContents.getZoomFactor?.())
    const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
    const c = win.getContentBounds()
    const x = Math.min(Math.max(0, Math.round(rect.x * z)), c.width)
    const y = Math.min(Math.max(0, Math.round(rect.y * z)), c.height)
    return {
      x,
      y,
      width: Math.min(Math.max(0, Math.round(rect.width * z)), c.width - x),
      height: Math.min(Math.max(0, Math.round(rect.height * z)), c.height - y),
    }
  }

  function sync() {
    if (!alive()) return
    const b = bounds()
    const on = wanted && !windowHidden && b.width > 0 && b.height > 0
    view.setBounds(b)
    view.setVisible(on)
    if (on) clearIdle()
    else armIdle()
  }

  function clearIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  function armIdle() {
    if (idleTimer || !alive()) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      log('info', 'gev: idle close')
      destroy()
    }, idleMs)
    idleTimer.unref?.()
  }

  function guardNavigation(contents) {
    const stop = (event, url) => {
      if (isGevUrl(url)) return
      event.preventDefault()
      log('warn', 'gev: blocked navigation')
    }
    contents.on('will-navigate', (event, url) => stop(event, url ?? event?.url))
    contents.on('will-redirect', (event, url) => stop(event, url ?? event?.url))
    contents.on('will-frame-navigate', (event) => {
      if (event?.isMainFrame) stop(event, event.url)
    })
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  }

  /** Only Escape (back to JARVIS) and F11 (fullscreen) are taken; nothing is read or logged. */
  function forwardKeys(contents) {
    contents.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return
      const win = getWindow()
      if (!win || win.isDestroyed()) return
      if (input.key === 'Escape') {
        event.preventDefault()
        win.webContents.focus()
      } else if (input.key === 'F11') {
        event.preventDefault()
        win.setFullScreen(!win.isFullScreen())
      }
    })
  }

  /** After the page loads: put the adapter in, then wait until the globe really answers. */
  function watchLoad(contents) {
    contents.on('did-finish-load', () => {
      loadedAt = Date.now()
      injected = false
      setPhase('loading')
      startPolling()
    })
    contents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false || code === -3) return
      log('warn', 'gev: load failed')
      stopPolling()
      setPhase('failed')
    })
    contents.on('render-process-gone', () => {
      log('warn', 'gev: view gone')
      stopPolling()
      if (reloaded || !alive()) return setPhase('failed')
      reloaded = true
      setPhase('loading')
      contents.reload()
    })
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
  }

  /** One status read per tick: ready detection first, then a light camera feed while visible. */
  function startPolling() {
    stopPolling()
    const tick = async () => {
      pollTimer = null
      if (!alive()) return
      const contents = view.webContents
      let next = pollMs
      try {
        if (!injected) {
          await adapter.injectAdapter(contents)
          injected = true
        }
        const visible = wanted && !windowHidden
        if (phase !== 'ready' || visible) {
          const r = await adapter.callAdapter(contents, { op: 'status' }, { timeoutMs: 8000 })
          if (r.outcome === 'confirmed') {
            take(r.observed)
            if (phase !== 'ready') setPhase('ready')
            else onChange()
          } else if (phase !== 'ready' && Date.now() - loadedAt > readyTimeoutMs) {
            log('warn', 'gev: globe never became ready')
            setPhase('failed')
            return
          } else if (phase !== 'ready') next = Math.min(700, pollMs)
        } else next = pollMs * 3
      } catch {
        // a page that is mid-load or gone: try again until the ready timeout
        injected = false
        if (phase !== 'ready' && Date.now() - loadedAt > readyTimeoutMs) {
          log('warn', 'gev: globe never became ready')
          setPhase('failed')
          return
        }
      }
      if (alive() && phase !== 'failed') {
        pollTimer = setTimeout(tick, next)
        pollTimer.unref?.()
      }
    }
    pollTimer = setTimeout(tick, Math.min(300, pollMs))
    pollTimer.unref?.()
  }

  function watchWindow(win) {
    const hide = () => {
      windowHidden = true
      sync()
    }
    const show = () => {
      windowHidden = false
      if (wanted && !alive()) ensure()
      sync()
    }
    const gone = () => {
      destroy()
      winOff?.()
      winOff = null
    }
    win.on('hide', hide)
    win.on('minimize', hide)
    win.on('show', show)
    win.on('restore', show)
    win.on('closed', gone)
    winOff = () => {
      try {
        for (const [ev, fn] of [['hide', hide], ['minimize', hide], ['show', show], ['restore', show], ['closed', gone]]) win.removeListener(ev, fn)
      } catch {}
    }
  }

  /** Create the view if there is none, and load the last address (or the front page). */
  function ensure() {
    if (alive()) return true
    const win = getWindow()
    if (!win || win.isDestroyed() || !WebContentsView) return false
    const ses = session.fromPartition(PARTITION)
    lockSession(ses)
    registerProtocol(ses)
    view = new WebContentsView({ webPreferences: WEB_PREFERENCES(app?.isPackaged) })
    const contents = view.webContents
    contents.setAudioMuted(true)
    guardNavigation(contents)
    forwardKeys(contents)
    watchLoad(contents)
    win.contentView.addChildView(view)
    // A new view reports its page as hidden until it has been told to show once; make that an actual change.
    view.setVisible(false)
    if (!winOff) watchWindow(win)
    reloaded = false
    setPhase('loading')
    contents.loadURL(ENTRY).catch(() => {})
    sync()
    log('info', 'gev: open')
    return true
  }

  function destroy() {
    clearIdle()
    stopPolling()
    injected = false
    if (view) {
      try {
        getWindow()?.contentView?.removeChildView(view)
      } catch {}
      try {
        view.webContents.close()
      } catch {}
    }
    view = null
    rows = []
    selection = null
    setPhase('off')
  }

  /** Keeps what the page last reported: where the camera is, the layer rows and the selection. */
  function take(o) {
    if (!o) return
    if (o.camera) camera = o.camera
    if (o.rows) rows = o.rows
    if (o.selection !== undefined) selection = o.selection
  }

  const snapshot = () => ({ phase, camera, rows, selection })

  /** Calls the page adapter; never reaches a page that is not ready. */
  async function call(req, opts) {
    if (!alive() || phase !== 'ready') return { id: 0, outcome: 'not_ready', observed: null, reason: 'not-ready' }
    const r = await adapter.callAdapter(view.webContents, req, opts)
    take(r.observed)
    onChange()
    return r
  }

  return {
    ensure,
    destroy,
    /** An explicit close: the renderer no longer wants it, so nothing brings it back. */
    release() {
      wanted = false
      destroy()
    },
    snapshot,
    phase: () => phase,
    setPhase,
    isAlive: alive,
    reload() {
      if (!alive()) return false
      reloaded = false
      setPhase('loading')
      view.webContents.reload()
      return true
    },
    layout(next) {
      rect = { x: next.x, y: next.y, width: next.width, height: next.height }
      wanted = next.visible === true
      sync()
    },
    call,
    /** The globe's own page, for the self-test only. */
    contents: () => (alive() ? view.webContents : null),
  }
}

module.exports = { PARTITION, BASE, ENTRY, IDLE_MS, lockSession, createGevView, WEB_PREFERENCES, isGevUrl }
