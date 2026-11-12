import { useEffect, useState } from 'react'
import { desktop } from '../lib/desktop'

/**
 * Settings → Start JARVIS with Windows, in the desktop app only. Always shows
 * what Windows really has, read back after every change, so a startup entry
 * switched off in Task Manager reads as off here too.
 */
export function StartupSetting() {
  const api = desktop()?.startup
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!api) return
    let live = true
    void api.get().then((s) => live && s && setOn(s.enabled))
    return () => {
      live = false
    }
  }, [api])

  if (!api || on === null) return null

  const toggle = async () => {
    setBusy(true)
    setError('')
    const s = await api.set(!on)
    if (s) {
      setOn(s.enabled)
      setError(s.error)
    }
    setBusy(false)
  }

  return (
    <div className="ax-tune-dev">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={busy}
        className={`ax-mode ${on ? 'on' : ''}`}
        onClick={() => void toggle()}
        title="Starts in the system tray when you sign in to Windows, ready for “Hey Jarvis”"
      >
        <span className="ax-mode-radio" />
        <span>
          Start JARVIS with Windows
          <small>{on ? 'On · waits in the system tray from sign-in' : 'Off · starts when you open it'}</small>
        </span>
      </button>
      {error && <small className="ax-update-line">{error}</small>}
    </div>
  )
}
