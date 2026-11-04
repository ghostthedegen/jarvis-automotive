/**
 * In the desktop app the shell starts the backend alongside the window, and a
 * WSL start takes a few seconds — longer than a power-up by voice, which goes
 * straight in. A refused first dial there means "not up yet", not "down": it
 * is tried again for half a minute before the interface is told it failed.
 * (Reporting the first refusal is what left "Claude AI: Offline" on screen
 * after every wake, with the backend running and answering.)
 */
export const FIRST_CONNECT_MS = 30_000
export async function connectWhileStarting(dial: () => Promise<unknown>, desktopApp: boolean): Promise<void> {
  const until = Date.now() + FIRST_CONNECT_MS
  for (let wait = 500; ; wait = Math.min(wait * 2, 4000)) {
    try {
      await dial()
      return
    } catch (err) {
      if (!desktopApp || Date.now() + wait > until) throw err
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

