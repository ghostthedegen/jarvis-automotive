/**
 * What the mechanic has started and not yet saved, as short labels.
 *
 * The desktop app installs an update by restarting, and a restart throws away
 * anything that lives only on screen: a vehicle form half filled in, notes not
 * yet blurred into the case, a report draft, a question mid-answer. Each of
 * those places reports itself here, and the list goes to the desktop shell,
 * which refuses "Restart and install" until it is empty (desktop/lib/updater.cjs).
 *
 * In Chrome there is no shell and nothing is sent; the registry is still kept,
 * so the logic is the same everywhere and testable without a window.
 */

type Listener = (labels: string[]) => void

export function createUnsaved() {
  const sources = new Map<string, string>()
  const listeners = new Set<Listener>()
  let last = ''

  const labels = () => [...new Set(sources.values())].sort()
  const publish = () => {
    const now = labels()
    const key = now.join('\n')
    if (key === last) return
    last = key
    for (const fn of listeners) fn(now)
  }

  return {
    /** Mark `id` unsaved with a label, or clear it with null. */
    set(id: string, label: string | null) {
      if (label) sources.set(id, label)
      else sources.delete(id)
      publish()
    },
    labels,
    subscribe(fn: Listener) {
      listeners.add(fn)
      fn(labels())
      return () => void listeners.delete(fn)
    },
  }
}

export const unsaved = createUnsaved()
