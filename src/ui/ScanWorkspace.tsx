import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { buildResult, type DiagnosisBlock, type SourcesBlock } from '../lib/assistant/blocks'
import { useStore } from '../store'
import { activeCase, useScan, type ScanTab } from '../scanStore'
import { useUnsaved } from '../unsaved'
import { importFile, importSample, ImportError, SAMPLES } from '../lib/scan/importer'
import { ANALYSE_PROMPT, evidence, where } from '../lib/scan/context'
import { customerReport } from '../lib/scan/report'
import { newFinding, newTest, setFinding, vehicleLabel, vehicles } from '../lib/scan/cases'
import type { Dtc, Finding, FindingStatus, ScanCase, ScanReport, VehicleInfo } from '../lib/scan/types'
import { Icon } from './Shell'
import { AnswerText } from './AnswerText'
import { LiveData } from './LiveData'
import { DiagnosticsValidationPanel } from './DiagnosticsValidationPanel'

/**
 * Vehicle Diagnostics: an imported scan, read back as findings.
 *
 * This replaces photographing the XTOOL screen page by page. The mechanic
 * drops in the PDF or CSV the tool exports; what could be read out of it —
 * codes, readings, the vehicle — is laid out with a reference back to the line
 * it came from, and anything that could not be read is said up front rather
 * than left to be noticed. From here JARVIS can be asked about it, by voice or
 * by the Analyse button, and the technician's own notes, tests and reviewed
 * findings are kept with it.
 *
 * It sits over the reactor while open and leaves the conversation below it
 * free, because the whole point is to talk about the scan while looking at it.
 */

const input: { el: HTMLInputElement | null } = { el: null }

/** Open the file picker from anywhere — the quick tool, the nav. */
export function pickScanFile(): void {
  useScan.getState().show('findings')
  input.el?.click()
}

async function runImport(load: () => Promise<ScanReport>, label: string) {
  const s = useScan.getState()
  s.setImportError(null)
  s.setImporting(label)
  s.show('findings')
  try {
    s.addReport(await load())
  } catch (err) {
    console.error('[scan] import failed:', err)
    s.setImportError(
      err instanceof ImportError
        ? err.message
        : `"${label}" could not be read: ${(err as Error)?.message ?? err}. Nothing was saved.`,
    )
  } finally {
    s.setImporting(null)
  }
}

const TABS: { id: ScanTab; label: string }[] = [
  { id: 'findings', label: 'Findings' },
  { id: 'live', label: 'Live Data' },
  { id: 'review', label: 'Technician Review' },
  { id: 'report', label: 'Customer Report' },
  { id: 'cases', label: 'Saved Cases' },
]

const STATUS_LABEL: Record<Dtc['status'], string> = {
  current: 'Current',
  pending: 'Pending',
  stored: 'Stored',
  history: 'History',
  permanent: 'Permanent',
  intermittent: 'Intermittent',
  unknown: 'Not stated',
}

const fmtDate = (t: number) =>
  new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

function Src({ s }: { s: { page?: number; line: number; raw: string; file: string } }) {
  return (
    <span className="sw-src" title={`${s.file} — ${s.raw}`}>
      {where(s)}
    </span>
  )
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="sw-sec">
      <div className="sw-sec-head">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

/* -------------------------------------------------------------- findings */

const VEHICLE_FIELDS: [keyof VehicleInfo, string][] = [
  ['make', 'Make'],
  ['model', 'Model'],
  ['year', 'Year'],
  ['engine', 'Engine'],
  ['mileage', 'Mileage'],
  ['vin', 'VIN'],
  ['testDate', 'Scanned'],
  ['software', 'Scan software'],
]

function Vehicle({ c }: { c: ScanCase }) {
  const update = useScan((s) => s.update)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<VehicleInfo>({})
  const r = c.report
  useUnsaved('Vehicle details being edited', editing)

  const save = () => {
    update(c.id, (x) => {
      const vehicle = { ...x.report.vehicle }
      const manual = new Set(x.report.manual)
      for (const [k] of VEHICLE_FIELDS) {
        const v = (draft[k] ?? '').trim()
        if (v === (vehicle[k] ?? '')) continue
        if (k === 'vin' && v && !/^[A-HJ-NPR-Z0-9]{17}$/i.test(v)) continue
        if (v) vehicle[k] = k === 'vin' ? v.toUpperCase() : v
        else delete vehicle[k]
        manual.add(k)
      }
      return { ...x, report: { ...x.report, vehicle, manual: [...manual] } }
    })
    setEditing(false)
  }

  return (
    <Section
      title="Vehicle"
      aside={
        editing ? (
          <span className="sw-acts">
            <button type="button" className="ax-link" onClick={save}>Save</button>
            <button type="button" className="ax-link" onClick={() => setEditing(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" className="ax-link" onClick={() => { setDraft({ ...r.vehicle }); setEditing(true) }}>
            Add missing details
          </button>
        )
      }
    >
      <dl className="sw-kv">
        {VEHICLE_FIELDS.map(([k, label]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>
              {editing && k !== 'testDate' && k !== 'software' ? (
                <input
                  className="sw-in"
                  value={draft[k] ?? ''}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                  placeholder={k === 'vin' ? '17 characters' : 'not in file'}
                  maxLength={k === 'vin' ? 17 : 60}
                />
              ) : r.vehicle[k] ? (
                <>
                  {r.vehicle[k]}
                  {r.manual.includes(k) && <span className="sw-tag" title="Entered by the technician, not read from the file">manual</span>}
                </>
              ) : (
                <span className="sw-missing">not in file</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {Object.values(r.customer).some(Boolean) && (
        <p className="sw-private" title="Customer details stay on this computer and are never sent to an AI service">
          <b>Customer (kept on this computer only):</b>{' '}
          {[r.customer.name, r.customer.registration, r.customer.phone, r.customer.email].filter(Boolean).join(' · ')}
        </p>
      )}
    </Section>
  )
}

/** What the case holds and what it lacks — the same inventory JARVIS is given. */
function EvidenceBox({ c }: { c: ScanCase }) {
  const ev = evidence(c)
  return (
    <div className="sw-evidence">
      <div>
        <b>From the scanner</b>
        <span>{ev.scanner.length ? ev.scanner.join(' · ') : 'Nothing usable'}</span>
      </div>
      <div>
        <b>From the technician</b>
        <span>{ev.mechanic.length ? ev.mechanic.join(' · ') : 'Nothing recorded yet'}</span>
      </div>
      <div className="sw-ev-missing">
        <b>Not in this case</b>
        <ul>{ev.missing.map((m) => <li key={m}>{m}</li>)}</ul>
      </div>
      <small>Only what was extracted from this one export — the scan tool may hold more.</small>
    </div>
  )
}

/**
 * JARVIS's own assessment of this scan: the latest diagnosis he gave while it
 * was open, laid out by meaning, severity, causes, checks, safety, evidence
 * and sources. Taken from the saved conversation, dated, and labelled as his
 * assessment — a fault code is a lead, and only a recorded test confirms it.
 */
function Assessment({ c, onAsk, up }: { c: ScanCase; onAsk: (q: string) => void; up: boolean }) {
  const last = [...c.thread].reverse().find((t) => t.role === 'jarvis' && t.text.trim())
  const parsed = useMemo(() => {
    if (!last) return null
    const res = buildResult(last.text, { requestId: '', final: true })
    const d = res.blocks.find((b): b is DiagnosisBlock => b.kind === 'diagnosis') ?? null
    const src = res.blocks.find((b): b is SourcesBlock => b.kind === 'sources') ?? null
    return d ? { d, src } : null
  }, [last])
  const outside = c.report.measurements.filter((m) => m.outOfRange)
  if (!parsed) {
    return (
      <Section
        title="Assessment"
        aside={
          <button type="button" className="sw-btn sw-primary" disabled={!up} onClick={() => onAsk(ANALYSE_PROMPT)}>
            Analyse this scan
          </button>
        }
      >
        <p className="sw-dim">
          {last ? 'The last answer about this scan was not a diagnosis.' : 'Not analysed yet.'} Meaning, severity, likely causes, checks and safety notes appear here once JARVIS has analysed it.
        </p>
      </Section>
    )
  }
  const { d, src } = parsed
  const rows: [string, string[]][] = [
    ['Meaning', d.meaning],
    ['Likely causes', d.causes],
    ['Recommended checks', d.checks],
    ['Safety', d.safety],
    ['Live-data evidence', [...d.evidence, ...outside.map((m) => `${m.name} ${m.value}${m.unit ? ` ${m.unit}` : ''} is outside the report's range (${m.range?.raw ?? '—'})`)]],
    ['Sources', src?.sources ?? []],
  ]
  return (
    <Section
      title="Assessment"
      aside={
        <span className="sw-acts">
          <span className="sw-dim">JARVIS · {fmtDate(last!.at)}</span>
          <button type="button" className="ax-link" disabled={!up} onClick={() => onAsk(ANALYSE_PROMPT)}>
            Analyse again
          </button>
        </span>
      }
    >
      {d.severity && (
        <p className="sw-sev">
          <span className="sw-dim">Severity</span> {d.severity}
        </p>
      )}
      <dl className="sw-assess">
        {rows
          .filter(([, v]) => v.length)
          .map(([k, v]) => (
            <div key={k} className={k === 'Safety' ? 'sw-assess-safety' : undefined}>
              <dt>{k}</dt>
              <dd>
                <ul>
                  {v.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ))}
      </dl>
      <p className="sw-dim sw-hint">JARVIS's assessment from the conversation, not a confirmed finding. Record a test in Test Review to confirm one.</p>
    </Section>
  )
}

function Findings({ c, onAsk, up }: { c: ScanCase; onAsk: (q: string) => void; up: boolean }) {
  const r = c.report
  const setDraft = useStore((s) => s.setDraft)
  return (
    <>
      {r.warnings.length > 0 && (
        <div className="sw-warn" role="status">
          <b>Extraction notes</b>
          <ul>{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      <Vehicle c={c} />
      <EvidenceBox c={c} />

      <Section title={`Fault codes · ${r.dtcs.length}`}>
        {r.dtcs.length ? (
          <ul className="sw-faults">
            {r.dtcs.map((d) => (
              <li key={d.code + d.module} className={`sw-fault sw-fault-${d.status}`}>
                <div className="sw-fault-top">
                  <span className="sw-code">{d.code}</span>
                  <span className={`sw-chip sw-st-${d.status}`}>{STATUS_LABEL[d.status]}</span>
                  {d.module && <span className="sw-dim">{d.module}</span>}
                </div>
                <p className="sw-fault-meaning">{d.description || <span className="sw-missing">No description in the file</span>}</p>
                <div className="sw-fault-foot">
                  <Src s={d.source} />
                  <button
                    type="button"
                    className="ax-link"
                    onClick={() => setDraft(`What could cause ${d.code} on this vehicle, and how should I test it? `, true)}
                  >
                    Ask about {d.code}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="sw-missing">No fault codes were extracted from this file.</p>
        )}
        {r.clearSystems.length > 0 && (
          <p className="sw-dim sw-clear">
            Reported fault-free: {r.clearSystems.map((s) => s.module).join(', ')}
          </p>
        )}
      </Section>

      <Assessment c={c} onAsk={onAsk} up={up} />

      <Section
        title={`Readings · ${r.measurements.length}`}
        aside={
          r.recordings?.length ? (
            <button type="button" className="ax-link" onClick={() => useScan.getState().setTab('live')}>
              Graph live data
            </button>
          ) : undefined
        }
      >
        {r.measurements.length ? (
          <div className="sw-table-wrap">
            <table className="sw-table">
              <thead>
                <tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Report range</th><th>Source</th></tr>
              </thead>
              <tbody>
                {r.measurements.map((m, i) => (
                  <tr key={i} className={m.outOfRange ? 'sw-out' : undefined}>
                    <td>{m.name}</td>
                    <td className="sw-num">
                      {m.value}
                      {m.samples && (
                        <span className="sw-dim sw-spread" title="Last sample; spread across the recording">
                          {' '}({m.samples.min}–{m.samples.max}, {m.samples.count}×)
                        </span>
                      )}
                    </td>
                    <td>{m.unit || <span className="sw-missing">none</span>}</td>
                    <td>
                      {m.range ? m.range.raw : <span className="sw-dim">—</span>}
                      {m.outOfRange && <span className="sw-chip sw-st-current" title="Outside the range printed in the report">outside</span>}
                    </td>
                    <td><Src s={m.source} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="sw-missing">No readings were extracted from this file.</p>
        )}
        <DiagnosticsValidationPanel report={r} />
      </Section>

      <Section
        title={`Discussed with JARVIS · ${c.thread.filter((t) => t.role === 'user').length}`}
        aside={
          <button type="button" className="ax-link" disabled={!up} onClick={() => onAsk(ANALYSE_PROMPT)}>
            Analyse
          </button>
        }
      >
        {c.thread.length ? (
          <ol className="sw-thread">
            {c.thread.map((t, i) => (
              <li key={i} className={`sw-th-${t.role}`}>
                <span className="sw-dim">{t.role === 'user' ? 'You' : 'JARVIS'} · {fmtDate(t.at)}</span>
                <div className="sw-thread-text">{t.role === 'jarvis' ? <AnswerText text={t.text} decode={false} /> : t.text}</div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="sw-dim">Nothing asked yet. Questions you ask while this case is open are saved here.</p>
        )}
      </Section>
    </>
  )
}

/* ---------------------------------------------------------------- review */

function Review({ c }: { c: ScanCase }) {
  const update = useScan((s) => s.update)
  const [notes, setNotes] = useState(c.notes)
  const [test, setTest] = useState({ test: '', result: '' })
  const [f, setF] = useState<{ title: string; status: FindingStatus; evidence: string }>({ title: '', status: 'suspected', evidence: '' })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setNotes(c.notes), [c.id, c.notes])
  useUnsaved('Technician notes not saved', notes !== c.notes)
  useUnsaved('A test result not added', !!(test.test.trim() || test.result.trim()))
  useUnsaved('A finding not added', !!(f.title.trim() || f.evidence.trim()))

  const putFinding = (finding: Finding) => {
    let failed: string | null = null
    update(c.id, (x) => {
      const res = setFinding(x, finding)
      failed = res.error
      return res.case
    })
    setError(failed)
    return !failed
  }

  return (
    <>
      <Section title="Technician notes">
        <textarea
          className="sw-ta"
          rows={4}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => notes !== c.notes && update(c.id, (x) => ({ ...x, notes }))}
          placeholder="Symptoms, what the customer reported, conditions at the time of the fault…"
        />
        <p className="sw-dim sw-hint">Names, phone numbers, emails and registrations are removed before notes are sent to JARVIS.</p>
      </Section>

      <Section title={`Test results · ${c.tests.length}`}>
        {c.tests.length > 0 && (
          <ul className="sw-list">
            {c.tests.map((t) => (
              <li key={t.id}>
                <b>{t.test}</b> — {t.result} <span className="sw-dim">· {fmtDate(t.at)}</span>
                <button
                  type="button"
                  className="ax-link sw-x"
                  aria-label={`Remove test ${t.test}`}
                  onClick={() => update(c.id, (x) => ({ ...x, tests: x.tests.filter((y) => y.id !== t.id) }))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="sw-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!test.test.trim() || !test.result.trim()) return
            update(c.id, (x) => ({ ...x, tests: [...x.tests, newTest(test.test, test.result)] }))
            setTest({ test: '', result: '' })
          }}
        >
          <input className="sw-in" placeholder="Test performed, e.g. smoke test of intake" value={test.test} onChange={(e) => setTest({ ...test, test: e.target.value })} />
          <input className="sw-in" placeholder="Result, with the measured value and unit" value={test.result} onChange={(e) => setTest({ ...test, result: e.target.value })} />
          <button type="submit" className="sw-btn" disabled={!test.test.trim() || !test.result.trim()}>Record</button>
        </form>
      </Section>

      <Section title={`Reviewed findings · ${c.findings.length}`}>
        {c.findings.length > 0 && (
          <ul className="sw-list">
            {c.findings.map((x) => (
              <li key={x.id} className={`sw-f-${x.status}`}>
                <select
                  className="sw-in sw-sel"
                  value={x.status}
                  onChange={(e) => putFinding({ ...x, status: e.target.value as FindingStatus })}
                  aria-label={`Status of ${x.title}`}
                >
                  <option value="suspected">Suspected</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="ruled-out">Ruled out</option>
                </select>
                <b>{x.title}</b>
                {x.evidence && <span className="sw-dim"> — {x.evidence}</span>}
                <button
                  type="button"
                  className="ax-link sw-x"
                  aria-label={`Remove finding ${x.title}`}
                  onClick={() => update(c.id, (y) => ({ ...y, findings: y.findings.filter((z) => z.id !== x.id) }))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="sw-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (putFinding(newFinding(f.title, f.status, f.evidence))) setF({ title: '', status: 'suspected', evidence: '' })
          }}
        >
          <input className="sw-in" placeholder="Finding, e.g. split intercooler hose" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          <select className="sw-in sw-sel" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as FindingStatus })}>
            <option value="suspected">Suspected</option>
            <option value="confirmed">Confirmed</option>
            <option value="ruled-out">Ruled out</option>
          </select>
          <input
            className="sw-in"
            placeholder={f.status === 'confirmed' ? 'Evidence (required to confirm)' : 'Evidence (optional)'}
            value={f.evidence}
            onChange={(e) => setF({ ...f, evidence: e.target.value })}
          />
          <button type="submit" className="sw-btn" disabled={!f.title.trim()}>Add</button>
        </form>
        {error && <p className="sw-err" role="alert">{error}</p>}
        <p className="sw-dim sw-hint">
          Only you set a finding’s status. A finding is shown to the customer as confirmed only when you confirm it with recorded evidence.
        </p>
      </Section>
    </>
  )
}

/* ---------------------------------------------------------------- report */

function Report({ c }: { c: ScanCase }) {
  const update = useScan((s) => s.update)
  const generated = customerReport(c)
  const [text, setText] = useState(c.customerReport ?? generated)
  const [copied, setCopied] = useState(false)
  useEffect(() => setText(c.customerReport ?? customerReport(c)), [c])
  useUnsaved('Customer report edits not saved', text !== (c.customerReport ?? generated))

  return (
    <Section
      title="Customer report draft"
      aside={
        <span className="sw-acts">
          <button
            type="button"
            className="ax-link"
            onClick={() => {
              update(c.id, (x) => ({ ...x, customerReport: null }))
              setText(generated)
            }}
          >
            Rebuild from case
          </button>
          <button
            type="button"
            className="ax-link"
            onClick={() => {
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              })
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </span>
      }
    >
      <textarea
        className="sw-ta sw-report"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== (c.customerReport ?? generated) && update(c.id, (x) => ({ ...x, customerReport: text }))}
        aria-label="Customer report draft"
      />
      <p className="sw-dim sw-hint">
        Written from the case only: reported codes, and findings you confirmed. Kept on this computer — it is never sent to an AI service.
        {c.customerReport != null && ' You have edited this draft; rebuild it to pick up new findings.'}
      </p>
    </Section>
  )
}

/* ----------------------------------------------------------------- cases */

function Cases() {
  const cases = useScan((s) => s.cases)
  const activeId = useScan((s) => s.activeId)
  const select = useScan((s) => s.select)
  const remove = useScan((s) => s.remove)
  const [doomed, setDoomed] = useState<string | null>(null)
  const list = vehicles(cases)

  if (!list.length) return <p className="sw-dim">No saved cases yet. Import a scan to start one.</p>

  return (
    <>
      {list.map((v) => (
        <Section key={v.key} title={`${v.label} · ${v.count} scan${v.count === 1 ? '' : 's'}`} aside={v.sample ? <span className="sw-sample">Sample</span> : undefined}>
          <ul className="sw-list">
            {cases
              .filter((c) => c.vehicleKey === v.key)
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((c) => (
                <li key={c.id} className={c.id === activeId ? 'sw-on' : undefined}>
                  <button type="button" className="sw-case" onClick={() => select(c.id)}>
                    <b>{fmtDate(c.createdAt)}</b> · {c.report.fileName} · {c.report.dtcs.length} code{c.report.dtcs.length === 1 ? '' : 's'}
                    {c.report.dtcs.length > 0 && <span className="sw-dim"> ({c.report.dtcs.map((d) => d.code).join(', ')})</span>}
                    {c.findings.length > 0 && <span className="sw-dim"> · {c.findings.length} finding{c.findings.length === 1 ? '' : 's'}</span>}
                    {c.thread.length > 0 && <span className="sw-dim"> · {c.thread.filter((t) => t.role === 'user').length} questions</span>}
                  </button>
                  {doomed === c.id ? (
                    <span className="sw-acts">
                      <button type="button" className="ax-link sw-danger" onClick={() => { remove(c.id); setDoomed(null) }}>Delete</button>
                      <button type="button" className="ax-link" onClick={() => setDoomed(null)}>Keep</button>
                    </span>
                  ) : (
                    <button type="button" className="ax-link sw-x" aria-label="Delete case" onClick={() => setDoomed(c.id)}>×</button>
                  )}
                </li>
              ))}
          </ul>
        </Section>
      ))}
    </>
  )
}

/* ------------------------------------------------------------- workspace */

export function ScanWorkspace({ onAsk }: { onAsk: (q: string) => void }) {
  const open = useScan((s) => s.open)
  const tab = useScan((s) => s.tab)
  const setTab = useScan((s) => s.setTab)
  const hide = useScan((s) => s.hide)
  // Once opened, stay mounted: hidden while away (another area, the other
  // workspace), so a half-filled form or unsaved note is there on return.
  const [kept, setKept] = useState(open)
  if (open && !kept) setKept(true)
  const select = useScan((s) => s.select)
  const importing = useScan((s) => s.importing)
  const importError = useScan((s) => s.importError)
  const storageError = useScan((s) => s.storageError)
  const count = useScan((s) => s.cases.length)
  const c = useScan(activeCase)
  const phase = useStore((s) => s.phase)
  const developerMode = useStore((s) => s.developerMode)
  const up = phase !== 'offline' && phase !== 'boot'
  const ref = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    input.el = ref.current
    return () => {
      input.el = null
    }
  }, [])

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void runImport(() => importFile(file), file.name)
  }

  return (
    <>
      <input
        ref={ref}
        type="file"
        accept=".pdf,.csv,application/pdf,text/csv"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void runImport(() => importFile(file), file.name)
        }}
      />
      {(open || kept) && up && (
        <section
          hidden={!open}
          className={`sw ax-panel ${dragging ? 'sw-drag' : ''}`}
          aria-label="Vehicle diagnostics"
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <header className="sw-head">
            <div className="sw-title">
              <h2 className="ax-h">Vehicle Diagnostics</h2>
              {c ? (
                <span className="sw-sub">
                  {vehicleLabel(c.report)} · {c.report.fileName} · imported {fmtDate(c.createdAt)}
                  {c.report.sample && <span className="sw-sample" title="Built-in sample data, not a real vehicle">Sample data</span>}
                </span>
              ) : (
                <span className="sw-sub">No scan open</span>
              )}
            </div>
            <div className="sw-acts">
              <button type="button" className="sw-btn" onClick={() => ref.current?.click()} disabled={!!importing}>
                <Icon name="report" size={16} /> Import PDF / CSV
              </button>
              {c && (
                <button type="button" className="sw-btn sw-primary" onClick={() => onAsk(ANALYSE_PROMPT)} disabled={!up}>
                  <Icon name="chip" size={16} /> Analyse with JARVIS
                </button>
              )}
              {c && (
                <button type="button" className="ax-link" onClick={() => select(null)} title="Stop sending this scan with your questions">
                  Close case
                </button>
              )}
              <button type="button" className="ax-icon-btn sm" onClick={hide} aria-label="Hide diagnostics" title="Hide diagnostics">
                ×
              </button>
            </div>
          </header>

          {importing && <p className="sw-busy" role="status">Reading {importing}…</p>}
          {importError && (
            <p className="sw-err" role="alert">
              {importError}
              <button type="button" className="ax-link" onClick={() => useScan.getState().setImportError(null)}>Dismiss</button>
            </p>
          )}
          {storageError && <p className="sw-err" role="alert">{storageError}</p>}

          <nav className="sw-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`sw-tab ${tab === t.id ? 'on' : ''}`}
                disabled={t.id !== 'cases' && !c}
                onClick={() => setTab(t.id)}
              >
                {t.label}
                {t.id === 'cases' && ` · ${count}`}
              </button>
            ))}
          </nav>

          <div className="sw-body">
            {tab === 'cases' ? (
              <Cases />
            ) : !c ? (
              <div className="sw-drop">
                <Icon name="report" size={34} />
                <p>Drop an XTOOL PDF or CSV export here, or import one.</p>
                <span className="sw-dim">The file is read on this computer. Only extracted values, without customer details, are sent when you ask JARVIS about it.</span>
                {developerMode && (
                  <div className="sw-demo" role="group" aria-label="Demo data">
                    <span className="sw-demo-head">
                      Demo Data <span className="sw-sample">Simulated test data</span>
                    </span>
                    <div className="sw-acts">
                      {SAMPLES.map((s) => (
                        <button key={s.file} type="button" className="sw-btn" disabled={!!importing} onClick={() => void runImport(() => importSample(s.file), s.file)}>
                          {s.label} <span className="sw-sample">Simulated</span>
                        </button>
                      ))}
                    </div>
                    <span className="sw-dim">Fictitious vehicles, for testing only. Saved cases from these stay marked Sample data. Turn off in Settings → Developer / Demo Mode.</span>
                  </div>
                )}
              </div>
            ) : tab === 'findings' ? (
              <Findings c={c} onAsk={onAsk} up={up} />
            ) : tab === 'live' ? (
              <LiveData c={c} onAsk={onAsk} up={up} />
            ) : tab === 'review' ? (
              <Review c={c} />
            ) : (
              <Report c={c} />
            )}
          </div>
        </section>
      )}
    </>
  )
}
