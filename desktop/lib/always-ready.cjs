'use strict'
/**
 * Always Ready's two settings, kept per Windows user in
 * %APPDATA%\JARVIS\always-ready.json:
 *
 *   enabled           off by default. On: closing the window keeps JARVIS in
 *                     the tray, listening for "Hey Jarvis" / "Hi Jarvis".
 *   startWithWindows  off by default. On: JARVIS starts when this user signs
 *                     in — straight to the tray if Always Ready is on.
 *
 * Both are only ever changed by the person, in the Always Ready window
 * (desktop/always-ready.html). Nothing turns either on by itself.
 *
 * "Start with Windows" is the per-user Run entry Electron writes
 * (app.setLoginItemSettings): no administrator rights, no service, no
 * scheduled task, removed again when the setting is turned off.
 */

const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = Object.freeze({ enabled: false, startWithWindows: false })

/** The command-line flag the Run entry passes: start in the tray, not a window. */
const BACKGROUND_ARG = '--background'

function createAlwaysReadyStore({ dir, log }) {
  const file = path.join(dir, 'always-ready.json')

  return {
    file,

    load() {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        return {
          enabled: raw?.enabled === true,
          startWithWindows: raw?.startWithWindows === true,
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') log.warn('always-ready.json unreadable; Always Ready is off')
        return { ...DEFAULTS }
      }
    },

    /** False when it could not be written; the caller keeps the old setting. */
    save(settings) {
      const clean = { enabled: settings.enabled === true, startWithWindows: settings.startWithWindows === true }
      try {
        fs.mkdirSync(dir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ ...clean, savedAt: new Date().toISOString() }, null, 2))
        fs.renameSync(tmp, file)
        return true
      } catch (err) {
        log.warn(`always-ready.json could not be written (${err?.code ?? err?.name ?? 'error'})`)
        return false
      }
    },
  }
}

/**
 * Write or remove this user's "start at sign-in" entry. The entry runs this
 * exact JARVIS.exe with --background, so an installed copy starts itself and
 * never another one.
 */
function applyStartWithWindows(app, on) {
  const opts = { path: process.execPath, args: [BACKGROUND_ARG] }
  app.setLoginItemSettings({ ...opts, openAtLogin: !!on })
  return app.getLoginItemSettings(opts).openAtLogin === !!on
}

/** What the tray and the Always Ready window say about the listener. */
function describe(settings, listener, { listeningWanted }) {
  if (!settings.enabled) return 'Always Ready is off'
  if (!listeningWanted) return 'Not listening (stopped from the tray)'
  switch (listener.state) {
    case 'listening':
      return `Listening for “Hey Jarvis”${listener.device ? ` on ${listener.device}` : ''}`
    case 'starting':
      return 'Starting the microphone…'
    case 'paused':
      // Only the window's own voice loop listening: still ready, just not here.
      return listener.detail === 'window'
        ? 'JARVIS is open and listening for “Hey Jarvis” itself'
        : 'Paused while this PC is locked or asleep'
    case 'no-microphone':
      return 'No microphone found — plug one in and it will start listening'
    case 'blocked':
      return 'Microphone blocked by Windows privacy settings'
    case 'unavailable':
      return 'Windows speech recognition (English) is not installed'
    case 'failed':
      return 'The listener stopped working — see the log'
    default:
      return 'Not listening'
  }
}

module.exports = { createAlwaysReadyStore, applyStartWithWindows, describe, DEFAULTS, BACKGROUND_ARG }
