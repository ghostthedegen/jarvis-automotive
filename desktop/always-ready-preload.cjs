'use strict'
/**
 * The Always Ready window's whole reach into the shell: read the settings and
 * the listener's state, change the two settings, open Windows' microphone
 * privacy page. main.cjs answers these only for this window.
 */

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld(
  'alwaysReady',
  Object.freeze({
    get: () => ipcRenderer.invoke('jarvis:ar-get'),
    set: (patch) =>
      ipcRenderer.invoke('jarvis:ar-set', {
        ...(typeof patch?.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
        ...(typeof patch?.startWithWindows === 'boolean' ? { startWithWindows: patch.startWithWindows } : {}),
      }),
    openMicrophoneSettings: () => ipcRenderer.invoke('jarvis:ar-mic-settings'),
    onState: (fn) => {
      const listener = (_event, state) => fn(state)
      ipcRenderer.on('jarvis:ar-state', listener)
      return () => ipcRenderer.removeListener('jarvis:ar-state', listener)
    },
  }),
)
