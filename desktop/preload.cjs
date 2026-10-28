'use strict'
/**
 * The whole of what the interface can ask of the desktop shell.
 *
 * Runs sandboxed with context isolation: the page cannot see `require`,
 * `process` or `ipcRenderer`, only the frozen object below. Each function maps
 * to exactly one IPC channel, and main.cjs re-validates every argument and
 * checks the sender's origin — this file is a convenience, not the boundary.
 *
 * Read by src/lib/desktop.ts.
 */

const { contextBridge, ipcRenderer } = require('electron')

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : ''
}

contextBridge.exposeInMainWorld(
  'jarvisDesktop',
  Object.freeze({
    isDesktop: true,
    platform: process.platform,
    versions: Object.freeze({
      app: arg('jarvis-version'),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    }),
    /** http://127.0.0.1:<port>, validated in lib/config.cjs. */
    bridgeUrl: arg('jarvis-bridge-url'),
    openExternal: (url) => ipcRenderer.invoke('jarvis:open-external', String(url)),
    log: (level, message) => ipcRenderer.send('jarvis:log', String(level), String(message)),
  }),
)
