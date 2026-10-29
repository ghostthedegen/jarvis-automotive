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
    /** This launch's key for the agent socket (bridge/server.mjs, CLIENT_KEY). */
    bridgeKey: () => ipcRenderer.invoke('jarvis:bridge-key'),
    openExternal: (url) => ipcRenderer.invoke('jarvis:open-external', String(url)),
    log: (level, message) => ipcRenderer.send('jarvis:log', String(level), String(message)),
    /** Garage records, kept on this PC (desktop/lib/garage.cjs). */
    garage: Object.freeze({
      call: (op, args) => ipcRenderer.invoke('jarvis:garage', String(op), args && typeof args === 'object' ? args : {}),
      /** Shows a Save dialog and writes a copy there. */
      exportWorkbook: () => ipcRenderer.invoke('jarvis:garage-export'),
      openReceipt: (ref) => ipcRenderer.invoke('jarvis:garage-open-receipt', String(ref)),
    }),
    updates: Object.freeze({
      state: () => ipcRenderer.invoke('jarvis:update-state'),
      check: () => ipcRenderer.invoke('jarvis:update-check'),
      /** Restart into the downloaded update. Refused (false) while anything is unsaved. */
      install: () => ipcRenderer.invoke('jarvis:update-install'),
      /** Labels of unsaved work, [] when there is none. */
      setUnsaved: (list) => ipcRenderer.send('jarvis:unsaved', Array.isArray(list) ? list.map(String) : []),
      /** Called with each new state; returns an unsubscribe. */
      onState: (fn) => {
        const listener = (_event, state) => fn(state)
        ipcRenderer.on('jarvis:update', listener)
        return () => ipcRenderer.removeListener('jarvis:update', listener)
      },
    }),
  }),
)
