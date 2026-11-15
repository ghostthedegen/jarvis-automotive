import { useEffect, useRef, useState } from 'react'
import { validateSnapshot, type SnapshotValidation } from '../lib/diagnosticsValidate'
import { buildSnapshot } from '../lib/scan/snapshot'
import type { ScanReport } from '../lib/scan/types'

const NOTICE: Record<string, string> = {
  disabled: 'Python validation is not enabled — scan data unaffected.',
  unavailable: 'Python validation unavailable — scan data unaffected.',
  timeout: 'Python validation timed out — scan data unaffected.',
  'invalid-request': 'The snapshot could not be sent for checking — scan data unaffected.',
  'malformed-reply': 'Python validation gave an unusable answer, so no result is shown — scan data unaffected.',
}

const LABEL: Record<string, string> = { battery_voltage: 'Battery voltage', coolant_c: 'Coolant temperature', engine_rpm: 'Engine speed' }

export function DiagnosticsValidationResult({ r }: { r: Exclude<SnapshotValidation, { state: 'cancelled' }> }) {
  if (r.state === 'invalid') {
    return (
      <div role="status">
        <span className="sw-chip sw-st-current">Invalid</span>
        <ul>{r.issues.map((i, n) => <li key={n}>{i.path ? `${i.path}: ` : ''}{i.message}</li>)}</ul>
      </div>
    )
  }
  if (r.state !== 'ok' && r.state !== 'warnings') return <p className="sw-missing" role="status">{NOTICE[r.state]}</p>
  const odd = Object.entries(r.readings).filter(([, v]) => v.state === 'out_of_range')
  return (
    <div role="status">
      <span className={r.state === 'ok' ? 'sw-chip' : 'sw-chip sw-st-pending'}>{r.state === 'ok' ? 'Valid' : 'Valid with warnings'}</span>
      {r.dtcs && r.dtcs.length > 0 && <p className="sw-dim">Codes: {r.dtcs.join(', ')}</p>}
      {odd.length > 0 && (
        <ul>
          {odd.map(([k, v]) => <li key={k}>{LABEL[k] ?? k}: {v.value} {v.unit} — outside plausible range</li>)}
        </ul>
      )}
      {r.warnings.length > 0 && (
        <ul>{r.warnings.map((w, n) => <li key={n}>{w.path ? `${LABEL[w.path] ?? w.path}: ` : ''}{w.message}</li>)}</ul>
      )}
      {r.missing.length > 0 && <p className="sw-dim">Not provided: {r.missing.map((k) => LABEL[k] ?? k).join(', ')}</p>}
    </div>
  )
}

export function DiagnosticsValidationPanel({ report }: { report: ScanReport }) {
  const [result, setResult] = useState<SnapshotValidation | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useRef(0)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    run.current++
    abort.current?.abort()
    setResult(null)
    setBusy(false)
  }, [report])
  useEffect(() => () => abort.current?.abort(), [])

  const check = () => {
    const id = ++run.current
    abort.current?.abort()
    const ctl = (abort.current = new AbortController())
    setBusy(true)
    void validateSnapshot(buildSnapshot(report), ctl.signal).then((r) => {
      if (id !== run.current || r.state === 'cancelled') return
      setResult(r)
      setBusy(false)
    })
  }

  return (
    <div className="sw-clear">
      <button type="button" className="ax-link" disabled={busy} onClick={check}>
        {busy ? 'Checking…' : 'Check snapshot (Python)'}
      </button>
      {result && result.state !== 'cancelled' && <DiagnosticsValidationResult r={result} />}
      <p className="sw-dim sw-hint">Optional plausibility check on codes and key readings. Advisory only; nothing is saved.</p>
    </div>
  )
}
