'use strict'
/**
 * What the X, the tray and the microphone do, apart from Electron so it can be
 * tested. main.cjs wires these to the real window, tray and listener.
 *
 * The rule: the X hides. The window, its conversation and the backend all
 * stay, so coming back is instant and the loading screen does not replay. Only
 * Exit JARVIS, a Windows shutdown or an update ends the program.
 *
 * A hidden window must not keep the microphone, so handing it over is a
 * sequence: the page is told first, and the background listener takes the
 * microphone only when the page says it has let go.
 */

const EXIT_LABEL = 'Exit JARVIS'

/** The page has this long to let go of the microphone before it is assumed hung. */
const MIC_RELEASE_TIMEOUT_MS = 2500

/**
 * Decide how JARVIS starts. A sign-in start is always the tray, never the
 * full-screen window; a tray that could not be created must still leave a way
 * in, so that case opens the window.
 */
function launchPlan({ background, trayReady, automated = false }) {
  if (automated) return 'window'
  return background && trayReady ? 'tray' : 'window'
}

/** One tray icon for the life of the program, however often it is asked for. */
function createTraySlot(make, log) {
  let tray = null
  return {
    get: () => (tray && !tray.isDestroyed() ? tray : null),
    create() {
      if (tray && !tray.isDestroyed()) return tray
      try {
        tray = make()
      } catch (err) {
        log?.warn?.(`tray icon could not be created: ${err?.message ?? err}`)
        tray = null
      }
      return tray
    },
    destroy() {
      if (tray && !tray.isDestroyed()) tray.destroy()
      tray = null
    },
  }
}

/** The tray's right-click menu. Exit JARVIS is the only entry that ends the program. */
function trayMenuTemplate(state, actions) {
  return [
    { label: state.status, enabled: false },
    { type: 'separator' },
    { label: 'Open JARVIS', click: actions.open },
    {
      label: state.listeningWanted ? 'Stop Listening' : 'Start Listening',
      enabled: state.enabled,
      click: actions.toggleListening,
    },
    { label: 'Settings…', click: actions.settings },
    { type: 'separator' },
    { label: EXIT_LABEL, click: actions.exit },
  ]
}

/**
 * The main window's lifetime. `getWindow`/`setWindow` hold the one reference.
 *
 *   open()         restores the window there is, or makes the only one
 *   handleClose()  the X: hide, unless JARVIS really is ending
 */
function createWindowControl({ getWindow, setWindow, create, restore, sendWake, startBridge, isQuitting, trayReady, flush = () => {}, log, event = () => {} }) {
  const alive = () => {
    const w = getWindow()
    return w && !w.isDestroyed() ? w : null
  }

  return {
    /** 'ending' while quitting; otherwise whether a window was 'created' or 'restored'. */
    open({ wake = false } = {}) {
      if (isQuitting()) return 'ending'
      const existing = alive()
      if (existing) {
        restore(existing)
        event('window-shown', { woken: wake })
        if (wake) sendWake(existing)
        return 'restored'
      }
      log?.info?.(wake ? 'opening the window: wake phrase' : 'opening the window')
      void startBridge()
      setWindow(create())
      event('window-created', { woken: wake })
      return 'created'
    },

    /** True when the close was turned into a hide. */
    handleClose(closeEvent, w) {
      if (isQuitting() || !trayReady()) return false
      closeEvent.preventDefault()
      // What the page has saved must be on disk if Windows ends the session
      // while the window is hidden.
      flush()
      w.hide()
      log?.info?.('window hidden to the tray')
      event('window-hidden')
      return true
    },
  }
}

/**
 * One owner for the microphone at a time.
 *
 * On screen with its voice loop running, the page has it and the listener is
 * paused ('window'). Off screen, the page is told to let go and the listener
 * resumes when it has, or after a timeout if the page is hung.
 */
function createMicOwnership({ wake, tellPage, log, releaseTimeoutMs = MIC_RELEASE_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let pageHolds = false
  let onScreen = false
  let told = null
  let releasing = null

  const stopWaiting = () => {
    if (releasing) clearTimer(releasing)
    releasing = null
  }
  const sync = () => {
    if (pageHolds && (onScreen || releasing)) wake.pause('window')
    else wake.resume('window')
  }
  const tell = (visible) => {
    if (told === visible) return
    told = visible
    tellPage(visible)
  }

  return {
    pageHolds: () => pageHolds,

    windowShown() {
      onScreen = true
      stopWaiting()
      tell(true)
      sync()
    },

    windowHidden() {
      onScreen = false
      tell(false)
      if (pageHolds && !releasing) {
        releasing = setTimer(() => {
          releasing = null
          log?.warn?.('the window did not release the microphone in time; the tray listener is taking it')
          pageHolds = false
          sync()
        }, releaseTimeoutMs)
        releasing?.unref?.()
      }
      sync()
    },

    /** The page's own report; a late "I have it" while hidden is told to let go again. */
    pageVoice(on) {
      pageHolds = on === true
      if (!pageHolds) stopWaiting()
      else if (!onScreen) {
        told = null
        tell(false)
      }
      sync()
    },

    /** Reloaded, crashed or destroyed: whatever it said last, it holds nothing now. */
    pageGone() {
      pageHolds = false
      stopWaiting()
      sync()
    },

    /** Destroyed outright: the next window starts afresh. */
    windowGone() {
      onScreen = false
      told = null
      pageHolds = false
      stopWaiting()
      sync()
    },
  }
}

module.exports = { EXIT_LABEL, MIC_RELEASE_TIMEOUT_MS, launchPlan, createTraySlot, trayMenuTemplate, createWindowControl, createMicOwnership }
