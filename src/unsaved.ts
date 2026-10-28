import { useEffect, useId } from 'react'
import { unsaved } from './lib/unsaved'
import { desktop } from './lib/desktop'
import { useStore } from './store'
import { useScan } from './scanStore'

/**
 * Report a component's own draft while `dirty` is true. Cleared when it
 * saves, or when the component goes away.
 */
export function useUnsaved(label: string, dirty: boolean) {
  const id = useId()
  useEffect(() => {
    unsaved.set(id, dirty ? label : null)
    return () => unsaved.set(id, null)
  }, [id, label, dirty])
}

/**
 * The work that lives in the stores rather than a component, and the line to
 * the desktop shell. Called once at start-up; does nothing outside the app.
 */
export function startUnsavedReporting() {
  const updates = desktop()?.updates
  if (!updates) return
  const fromStores = () => {
    const s = useStore.getState()
    unsaved.set('store:answer', s.phase === 'thinking' || s.phase === 'tooling' ? 'An answer in progress' : null)
    unsaved.set('store:composer', s.draft.trim() ? 'A message typed and not sent' : null)
    const scan = useScan.getState()
    unsaved.set('scan:import', scan.importing ? 'A report being imported' : null)
    // A failed save leaves the newest cases only in memory: a restart would lose them.
    unsaved.set('scan:storage', scan.storageError ? 'Cases that could not be saved to disk' : null)
  }
  fromStores()
  useStore.subscribe(fromStores)
  useScan.subscribe(fromStores)
  unsaved.subscribe((labels) => updates.setUnsaved(labels))
}
