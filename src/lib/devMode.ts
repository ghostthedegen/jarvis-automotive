/**
 * Developer / Demo Mode: whether the Vehicle Diagnostics workspace offers the
 * built-in sample reports. Off by default, in every build, so a garage never
 * sees test data it did not ask for. It is a tidiness switch, not a security
 * boundary — anyone at the keyboard can turn it on.
 */
export const DEVELOPER_MODE_KEY = 'jarvis.developerMode'

type Store = Pick<Storage, 'getItem' | 'setItem'>

// Storage is resolved inside the try: with site data blocked, merely reading
// globalThis.localStorage throws, and that must not stop the app starting.
export function loadDeveloperMode(storage?: Store | null): boolean {
  try {
    if (storage === undefined) storage = globalThis.localStorage
    return storage?.getItem(DEVELOPER_MODE_KEY) === 'on'
  } catch {
    return false
  }
}

export function saveDeveloperMode(on: boolean, storage?: Store | null) {
  try {
    if (storage === undefined) storage = globalThis.localStorage
    storage?.setItem(DEVELOPER_MODE_KEY, on ? 'on' : 'off')
  } catch {
    /* not persisted; still applies for this session */
  }
}
