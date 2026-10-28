import { useEffect, useState } from 'react'
import { desktop, type UpdateState } from '../lib/desktop'

/**
 * Settings → Updates, in the installed desktop app only (in Chrome there is
 * nothing to update). Shows what is installed, what is available and how far
 * the download has got, and offers the restart — which the shell refuses
 * while anything is unsaved, listing what.
 */

const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function line(s: UpdateState): string {
  switch (s.status) {
    case 'disabled':
      return `Automatic updates are off in this build: ${s.error}.`
    case 'idle':
      return 'Not checked yet.'
    case 'checking':
      return 'Checking for updates…'
    case 'current':
      return `Up to date${s.checkedAt ? ` · checked ${time(s.checkedAt)}` : ''}.`
    case 'downloading': {
      const p = s.progress
      const pct = p && p.total ? Math.floor((p.received / p.total) * 100) : 0
      return `Downloading ${s.available?.version ?? 'update'} — ${pct}%${p ? ` of ${mb(p.total)}` : ''}`
    }
    case 'ready':
      return `Version ${s.available?.version} is downloaded and verified. It installs when you close JARVIS, or restart now.`
    case 'installing':
      return 'Installing — JARVIS will restart.'
    case 'error':
      return `Update failed: ${s.error}. JARVIS carries on as it is.`
  }
}

export function Updates() {
  const api = desktop()?.updates
  const [s, setS] = useState<UpdateState | null>(null)
  const [refused, setRefused] = useState(false)

  useEffect(() => {
    if (!api) return
    let live = true
    void api.state().then((x) => live && x && setS(x))
    const off = api.onState((x) => setS((prev) => ({ ...x, commit: x.commit ?? prev?.commit })))
    return () => {
      live = false
      off()
    }
  }, [api])

  if (!api || !s) return null
  const busy = s.status === 'checking' || s.status === 'downloading' || s.status === 'installing'
  const p = s.progress

  return (
    <div className="ax-tune-dev ax-update" role="group" aria-label="Updates">
      <div className="ax-update-head">
        <span>
          Updates
          <small>
            Installed {s.current}
            {s.channel && s.channel !== 'stable' ? ` · ${s.channel} channel` : ''}
            {s.commit ? ` · ${s.commit.slice(0, 7)}` : ''}
            {s.available && s.status !== 'current' ? ` · available ${s.available.version}` : ''}
          </small>
        </span>
        {s.status !== 'disabled' && s.status !== 'ready' && (
          <button type="button" className="ax-link" disabled={busy} onClick={() => void api.check()}>
            {s.status === 'error' ? 'Retry' : 'Check for updates'}
          </button>
        )}
      </div>
      <small className="ax-update-line" role="status">
        {line(s)}
      </small>
      {s.status === 'downloading' && p && p.total > 0 && (
        <progress className="ax-update-bar" max={p.total} value={p.received} aria-label="Download progress" />
      )}
      {s.status === 'ready' && (
        <>
          <button
            type="button"
            className="ax-link"
            disabled={s.unsaved.length > 0}
            onClick={() => void api.install().then((ok) => setRefused(!ok))}
          >
            Restart and install {s.available?.version}
          </button>
          {s.unsaved.length > 0 && (
            <small className="ax-update-line">Save or finish first: {s.unsaved.join('; ')}.</small>
          )}
          {refused && s.unsaved.length === 0 && <small className="ax-update-line">The restart was refused; see the log.</small>}
        </>
      )}
    </div>
  )
}
