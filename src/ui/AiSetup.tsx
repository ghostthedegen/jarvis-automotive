import { useEffect, useState } from 'react'
import { desktop, type AiStatus } from '../lib/desktop'

/**
 * Settings → Claude AI, in the desktop app only. Says separately whether the
 * AI backend is running and whether Claude can answer through it, takes an
 * Anthropic API key (encrypted for this Windows user by the shell; never shown
 * again, never logged) and tests the connection without a billed request.
 */

function claudeLine(s: AiStatus): string {
  if (s.backend !== 'connected') return s.backend === 'starting' ? 'Waiting for the backend…' : 'Unknown while the backend is not running'
  const ai = s.ai
  if (!ai) return 'Unknown'
  if (ai.provider === 'claude-code') return "Online · this PC's Claude Code login (development build; no API key needed)"
  if (ai.provider === 'none') return 'Switched off in this build'
  if (ai.ready) return `Configured · Claude API (${s.credential.kind === 'token' ? 'installation token' : 'API key'})`
  if (ai.code === 'no_credential') return 'Not configured · no API key on this computer'
  return `Unavailable (${ai.code})`
}

function keyLine(s: AiStatus): string {
  if (!s.credential.encryption) return 'Windows encryption is unavailable, so a key cannot be stored'
  if (!s.credential.stored) return 'None stored'
  const what = s.credential.kind === 'token' ? 'Installation token' : 'API key'
  return `${what} stored, encrypted for this Windows user${s.keyApplies ? '' : ' (used by the standalone app, not this development build)'}`
}

export function AiSetup() {
  const api = desktop()?.ai
  const [s, setS] = useState<AiStatus | null>(null)
  const [key, setKey] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!api) return
    let live = true
    void api.status().then((x) => live && setS(x))
    return () => {
      live = false
    }
  }, [api])

  // While the backend is starting (or restarting for a new key), follow it
  // until it answers, rather than showing a snapshot taken mid-restart.
  const backendState = s?.backend
  useEffect(() => {
    if (!api || !backendState || backendState === 'connected') return
    let live = true
    const timer = setInterval(() => {
      void api.status().then((x) => live && x && setS(x))
    }, 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api, backendState])

  if (!api || !s) return null

  const run = async (job: () => Promise<{ ok: boolean; message: string } | null>) => {
    setBusy(true)
    setNote(null)
    try {
      const r = await job()
      if (r) setNote({ ok: r.ok, text: r.message })
    } finally {
      setS(await api.status())
      setBusy(false)
    }
  }

  const save = () => {
    const value = key
    // Off the screen and out of React state before it is even sent.
    setKey('')
    void run(() => api.setKey(value))
  }

  const backend = s.backend === 'connected' ? 'Connected' : s.backend === 'starting' ? 'Starting…' : 'Not running'

  return (
    <div className="ax-tune-dev ax-update ax-ai" role="group" aria-label="Claude AI">
      <div className="ax-update-head">
        <span>
          Claude AI
          <small>AI backend: {backend}</small>
          <small>Claude: {claudeLine(s)}</small>
          <small>Key: {keyLine(s)}</small>
        </span>
        <button type="button" className="ax-link" disabled={busy} onClick={() => void run(() => api.test())}>
          Test Connection
        </button>
      </div>
      <form
        className="ax-ai-key"
        onSubmit={(e) => {
          e.preventDefault()
          if (key.trim()) save()
        }}
      >
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={s.credential.stored ? 'Replace the stored key: sk-ant-…' : 'Anthropic API key: sk-ant-…'}
          aria-label="Anthropic API key"
          autoComplete="off"
          spellCheck={false}
          disabled={busy || !s.credential.encryption}
        />
        <button type="submit" className="ax-link" disabled={busy || !key.trim()}>
          Save key
        </button>
        {s.credential.stored && (
          <button type="button" className="ax-link" disabled={busy} onClick={() => void run(() => api.clearKey())}>
            Remove
          </button>
        )}
      </form>
      {note && (
        <small className={`ax-update-line ${note.ok ? 'ax-ai-ok' : 'ax-ai-bad'}`} role="status">
          {note.text}
        </small>
      )}
      <small className="ax-update-line">
        Test Connection asks the Claude API which models the key may use; it asks Claude nothing and is not billed.
      </small>
    </div>
  )
}
