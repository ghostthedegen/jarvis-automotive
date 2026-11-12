import { useCallback, useState } from 'react'
import { unsaved } from './unsaved'

/**
 * Unsaved form drafts, kept while the form is off screen — another tab,
 * another area, the workspace hidden — and gone when JARVIS closes. In memory
 * only: a half-typed customer is never written to storage.
 */
const drafts = new Map<string, unknown>()

/** Whether a draft holds anything typed: a non-empty text field, at any depth. */
export function hasContent(v: unknown): boolean {
  if (typeof v === 'string') return v.trim() !== ''
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).some(hasContent)
  return false
}

/** A typed draft counts as unsaved work, so exiting JARVIS warns about it like the composer does. */
function report(key: string, value: unknown) {
  unsaved.set(`draft:${key}`, hasContent(value) ? 'A form typed and not saved' : null)
}

export function readDraft<T>(key: string, initial: T): T {
  return drafts.has(key) ? (drafts.get(key) as T) : initial
}

export function writeDraft<T>(key: string, value: T): void {
  drafts.set(key, value)
  report(key, value)
}

export function clearDraft(key: string): void {
  drafts.delete(key)
  report(key, null)
}

/** useState that outlives its component, for the session. */
export function useDraft<T>(key: string, initial: T): [T, (v: T) => void, () => void] {
  const [value, setValue] = useState<T>(() => readDraft(key, initial))
  const set = useCallback(
    (v: T) => {
      writeDraft(key, v)
      setValue(v)
    },
    [key],
  )
  const clear = useCallback(() => {
    clearDraft(key)
    setValue(initial)
    // `initial` is a fresh literal each render; the key is what identifies the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return [value, set, clear]
}
