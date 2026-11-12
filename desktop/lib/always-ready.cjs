'use strict'
/**
 * Always Ready's two settings, kept per Windows user in
 * %APPDATA%\JARVIS\always-ready.json:
 *
 *   enabled           off by default. On: the tray listens for "Hey Jarvis" /
 *                     "Hi Jarvis" whenever the window is hidden or closed.
 *   startWithWindows  off by default. On: JARVIS starts in the tray when this
 *                     user signs in.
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
 * The "start at sign-in" entry this copy of JARVIS owns: this exact JARVIS.exe
 * with --background, under a value name of its own. `name` keeps an isolated
 * test build from ever replacing the installed copy's entry; `extraArgs` carries
 * the test's profile to the sign-in start.
 */
function loginOptions({ name, extraArgs = [] } = {}) {
  return { path: process.execPath, args: [BACKGROUND_ARG, ...extraArgs], ...(name ? { name } : {}) }
}

/**
 * What Windows will really do at sign-in. Windows is the truth: the saved
 * setting is only a copy. An entry switched off in Task Manager or Windows
 * Settings counts as off, even though the Run value is still there.
 */
function readStartWithWindows(app, where) {
  const opts = loginOptions(where)
  const s = app.getLoginItemSettings(opts)
  // Windows lists each entry it will run. `openAtLogin` alone cannot be trusted
  // for the entry's arguments, which Electron quotes when it writes them.
  if (Array.isArray(s.launchItems)) {
    const mine = s.launchItems.find((i) => (!opts.name || i.name === opts.name) && String(i.path).toLowerCase() === opts.path.toLowerCase())
    return !!mine && mine.enabled !== false
  }
  if (s.executableWillLaunchAtLogin === false) return false
  return s.openAtLogin === true
}

/** Write or remove this copy's entry only. Safe to repeat: one value, one name. */
function applyStartWithWindows(app, on, where) {
  app.setLoginItemSettings({ ...loginOptions(where), openAtLogin: !!on, ...(on ? { enabled: true } : {}) })
  return readStartWithWindows(app, where) === !!on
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

module.exports = { createAlwaysReadyStore, applyStartWithWindows, readStartWithWindows, loginOptions, describe, DEFAULTS, BACKGROUND_ARG }
