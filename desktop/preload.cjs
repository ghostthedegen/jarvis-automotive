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
    /** Always Ready (desktop/lib/wake.cjs): "Hey Jarvis" heard with the window closed or behind. */
    alwaysReady: Object.freeze({
      /**
       * fn() once per wake: for a wake that opened this window (taken when the
       * page subscribes) and for each one while it is open. Returns an unsubscribe.
       */
      onWake: (fn) => {
        const take = () =>
          ipcRenderer.invoke('jarvis:wake-take').then((pending) => {
            if (pending === true) fn()
          })
        const listener = () => void take()
        ipcRenderer.on('jarvis:wake', listener)
        void take()
        return () => ipcRenderer.removeListener('jarvis:wake', listener)
      },
      /**
       * The page's own voice loop has the microphone (true) or has let it go
       * (false). While it has it in a visible window the background listener
       * stands down: two recognisers on one microphone fought over it.
       */
      voiceActive: (on) => ipcRenderer.send('jarvis:voice-active', on === true),
      /** The page heard "Hi Jarvis" itself: bring the window forward if it is hidden. */
      pageWake: () => ipcRenderer.send('jarvis:page-wake'),
    }),
    /**
     * Exit JARVIS: quit completely, the wake listener and backend included.
     * Resolves { ok: false, unsaved, alwaysReady } when there is unsaved work
     * or Always Ready is on and it was not confirmed; pass true to go anyway.
     */
    exit: (confirmed) => ipcRenderer.invoke('jarvis:exit', confirmed === true),
    /** Close the window to the tray, as its X does: Always Ready keeps listening. */
    closeToTray: () => ipcRenderer.invoke('jarvis:close-window'),
    /** Settings → Claude AI. The key goes in once and never comes back out. */
    ai: Object.freeze({
      status: () => ipcRenderer.invoke('jarvis:ai-status'),
      setKey: (key) => ipcRenderer.invoke('jarvis:ai-set-key', String(key)),
      clearKey: () => ipcRenderer.invoke('jarvis:ai-clear-key'),
      test: () => ipcRenderer.invoke('jarvis:ai-test'),
    }),
    /** Settings → Voice ID (desktop/lib/voiceprint.cjs): the enrolled voice signature, encrypted for this Windows user. */
    voiceprint: Object.freeze({
      get: () => ipcRenderer.invoke('jarvis:voiceprint-get'),
      set: (profile) => ipcRenderer.invoke('jarvis:voiceprint-set', profile && typeof profile === 'object' ? profile : null),
      clear: () => ipcRenderer.invoke('jarvis:voiceprint-clear'),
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
