import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store'
import { useAssistant } from '../assistantStore'
import { useGarage, commit } from '../garageStore'
import {
  layoutBlocks,
  stageLayout,
  type Block,
  type ChartBlock,
  type ChecklistBlock,
  type DiagnosisBlock,
  type ErrorBlock,
  type GarageBlock,
  type ReportBlock,
  type Result,
  type SourcesBlock,
} from '../lib/assistant/blocks'
import { canPin, libraryOrder, search } from '../lib/assistant/library'
import { useNav } from '../navStore'
import { moveFocus } from '../lib/assistant/keys'
import { controls } from '../lib/assistant/controls'
import { DecodeText } from './Hud'
import { VisualStrip } from './Visuals'
import { WebNotes } from './WebNotes'

/**
 * What JARVIS found, as result blocks beside the core rather than a wall of
 * chat: the stage (ResultStage) and the Library list.
 *
 * Everything on it is read from state the application already holds — the
 * task's real events, the answer's own text, Garage Records' own preview — so
 * nothing shown can run ahead of what happened.
 */

/* ------------------------------------------------------------------ hooks */

function useStage() {
  const read = () => stageLayout(globalThis.innerWidth || 1366, globalThis.innerHeight || 768)
  const [layout, setLayout] = useState(read)
  useEffect(() => {
    const on = () => setLayout(read())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return layout
}

/** Space and Enter are global talk keys (App.tsx): on these controls they press the control. */
const ownKeys = (e: KeyboardEvent) => {
  if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
}

/* ---------------------------------------------------------------- pieces */

const KIND_LABEL: Record<Block['kind'], string> = {
  answer: 'Answer',
  diagnosis: 'Diagnosis',
  garage: 'Customer and vehicle',
  report: 'Report',
  chart: 'Data',
  checklist: 'Procedure',
  sources: 'Sources',
  error: 'Problem',
}

function List({ items, ordered = false, className }: { items: string[]; ordered?: boolean; className?: string }) {
  if (!items.length) return null
  const Tag = ordered ? 'ol' : 'ul'
  return (
    <Tag className={className ?? 'hud-list'}>
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </Tag>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  if (children === '' || children === null || children === undefined) return null
  return (
    <div className="hud-field">
      <span className="hud-field-label">{label}</span>
      <span className="hud-field-value">{children}</span>
    </div>
  )
}

function AnswerBody({ b, streaming }: { b: Extract<Block, { kind: 'answer' }>; streaming: boolean }) {
  return (
    <>
      {b.highlight && <div className="hud-value">{b.highlight}</div>}
      <p className="hud-text">{streaming ? <DecodeText text={b.text} /> : b.text}</p>
      {b.next && <p className="hud-next">{b.next}</p>}
    </>
  )
}

function DiagnosisBody({ b }: { b: DiagnosisBlock }) {
  return (
    <>
      {b.codes.length > 0 && (
        <div className="hud-codes" aria-label="Fault codes">
          {b.codes.map((c) => (
            <span key={c} className="hud-code">
              {c}
            </span>
          ))}
        </div>
      )}
      <Field label="Vehicle">{b.vehicle}</Field>
      {b.meaning.length > 0 && (
        <div className="hud-sub">
          <h4>Meaning</h4>
          <List items={b.meaning} />
        </div>
      )}
      <Field label="Severity">{b.severity || 'Not assessed in this answer'}</Field>
      {b.safety.length > 0 && (
        <div className="hud-safety" role="note">
          <h4>Safety</h4>
          <List items={b.safety} />
        </div>
      )}
      {b.causes.length > 0 && (
        <div className="hud-sub">
          <h4>Likely causes</h4>
          <List items={b.causes} ordered />
        </div>
      )}
      {b.checks.length > 0 && (
        <div className="hud-sub">
          <h4>Checks, in order</h4>
          <List items={b.checks} ordered />
        </div>
      )}
      {b.evidence.length > 0 && (
        <div className="hud-sub">
          <h4>Evidence</h4>
          <List items={b.evidence} />
        </div>
      )}
      {b.status.length > 0 && <Field label="Status">{b.status.join(' ')}</Field>}
      <div className="hud-actions">
        <button
          type="button"
          className="hud-btn"
          onKeyDown={ownKeys}
          onClick={() => useNav.getState().go('automotive', { kind: 'scan', tab: 'findings' })}
          title="Vehicle Diagnostics: the imported scan, its codes, live data and report"
        >
          Open in Automotive
        </button>
      </div>
    </>
  )
}

function ChecklistBody({ b, current }: { b: ChecklistBlock; current: number | null }) {
  const ticked = useAssistant((s) => s.ticked[b.id])
  const tick = useAssistant((s) => s.tick)
  const done = new Set(ticked ?? [])
  return (
    <>
      {b.safety.length > 0 && (
        <div className="hud-safety" role="note">
          <h4>Safety</h4>
          <List items={b.safety} />
        </div>
      )}
      <ol className="hud-steps">
        {b.steps.map((s, i) => (
          // A step is marked done only when the user ticks it (here, or "done"
          // during a walk-through): a step read out is not a step done.
          <li
            key={i}
            className={`${current === i ? 'now' : ''} ${done.has(i) ? 'done' : ''}`}
            aria-current={current === i ? 'step' : undefined}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={done.has(i)}
              aria-label={`Step ${i + 1} done`}
              className="hud-step-n"
              onKeyDown={ownKeys}
              onClick={() => tick(b.id, i)}
            >
              {done.has(i) ? '✓' : i + 1}
            </button>
            <span>{s}</span>
          </li>
        ))}
      </ol>
    </>
  )
}

function ReportBody({ b }: { b: ReportBlock }) {
  return (
    <>
      {b.summary && <p className="hud-text hud-exec">{b.summary}</p>}
      {b.findings.length > 0 && (
        <div className="hud-sub">
          <h4>Key findings</h4>
          <List items={b.findings} />
        </div>
      )}
      {b.recommendations.length > 0 && (
        <div className="hud-sub">
          <h4>Recommendations</h4>
          <List items={b.recommendations} />
        </div>
      )}
      {b.notes.length > 0 && (
        <div className="hud-sub">
          <h4>Notes</h4>
          <List items={b.notes} />
        </div>
      )}
    </>
  )
}

const fmt = (n: number | null, unit: string) => (n === null ? '—' : `${Number(n.toFixed(2))}${unit ? ` ${unit}` : ''}`)

export function ChartBody({ b, big }: { b: ChartBlock; big: boolean }) {
  const w = 320
  const h = big ? 180 : 96
  const { path, has } = useMemo(() => {
    const span = b.max - b.min || 1
    const t0 = b.t[0] ?? 0
    const t1 = b.t[b.t.length - 1] ?? 1
    const tw = t1 - t0 || 1
    let d = ''
    let pen = false
    let n = 0
    b.v.forEach((v, i) => {
      if (v === null) {
        pen = false
        return
      }
      const x = ((b.t[i] - t0) / tw) * w
      const y = h - 6 - ((v - b.min) / span) * (h - 12)
      d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
      pen = true
      n++
    })
    return { path: d, has: n > 1 }
  }, [b, h])
  return (
    <>
      <div className="hud-value">
        {fmt(b.latest, b.unit)}
        <small> latest</small>
      </div>
      {has && (
        <svg
          className="hud-chart"
          viewBox={`0 0 ${w} ${h}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${b.title}: ${b.samples} samples from ${fmt(b.min, b.unit)} to ${fmt(b.max, b.unit)}`}
        >
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      <div className="hud-range">
        <span>Min {fmt(b.min, b.unit)}</span>
        <span>Max {fmt(b.max, b.unit)}</span>
      </div>
      <p className="hud-explain">{b.explanation}</p>
    </>
  )
}

function GarageBody({ b }: { b: GarageBlock }) {
  const pending = useGarage((s) => s.pending)
  const status = useAssistant((s) => s.garage[b.planId])
  const mine = pending?.plan.planId === b.planId ? pending : null
  const state = status?.state ?? (mine ? 'awaiting' : 'cancelled')
  const busy = !!mine?.busy
  const needsAck = b.requiresAck && !mine?.acknowledged
  const label: Record<typeof state, string> = {
    awaiting: 'Not saved yet · confirm to save',
    saving: 'Saving…',
    saved: 'Saved',
    failed: 'Not saved',
    cancelled: 'Cancelled · nothing changed',
    superseded: 'Replaced · nothing saved',
  }
  return (
    <>
      <Field label="Customer">{b.customer}</Field>
      <Field label="Phone">{b.phone}</Field>
      <Field label="Registration">{b.registration && <span className="hud-plate">{b.registration}</span>}</Field>
      <Field label="Operation">{b.operation}</Field>
      {b.blocked && <p className="hud-warn">{b.blocked}</p>}
      <List items={b.warnings} className="hud-list hud-warns" />
      <p className={`hud-action-state hud-a-${state}`} role="status" aria-live="polite">
        {label[state]}
        {status?.message && state !== 'awaiting' && state !== 'saving' ? ` — ${status.message}` : ''}
      </p>
      {mine && !b.blocked && (
        <div className="hud-actions">
          {b.requiresAck && (
            <label className="hud-ack">
              <input type="checkbox" checked={mine.acknowledged} onChange={(e) => useGarage.getState().acknowledge(e.target.checked)} />
              I have checked the warnings
            </label>
          )}
          <button type="button" className="hud-btn hud-primary" disabled={busy || needsAck} onKeyDown={ownKeys} onClick={() => void commit()}>
            {busy ? 'Saving…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="hud-btn"
            disabled={busy}
            onKeyDown={ownKeys}
            onClick={() => {
              useGarage.getState().show()
              if (b.registration) useStore.getState().setDraft("No, it's ", true)
            }}
          >
            Correct
          </button>
          <button type="button" className="hud-btn" disabled={busy} onKeyDown={ownKeys} onClick={() => useGarage.getState().cancel()}>
            Cancel
          </button>
        </div>
      )}
    </>
  )
}

function ErrorBody({ b }: { b: ErrorBlock }) {
  return (
    <>
      <Field label="What failed">{b.failed}</Field>
      <Field label="What I understood">{b.understood ? `“${b.understood}”` : ''}</Field>
      {b.known.length > 0 && (
        <div className="hud-sub">
          <h4>What is known</h4>
          <List items={b.known} />
        </div>
      )}
      {b.confirm.length > 0 && (
        <div className="hud-sub">
          <h4>Needs confirming</h4>
          <List items={b.confirm} />
        </div>
      )}
      {b.understood && (
        <div className="hud-actions">
          <button type="button" className="hud-btn hud-primary" onKeyDown={ownKeys} onClick={() => controls().ask(b.understood)}>
            Try again
          </button>
          <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => useStore.getState().setDraft(b.understood, true)}>
            Correct it
          </button>
        </div>
      )}
    </>
  )
}

function SourcesBody({ b }: { b: SourcesBlock }) {
  return b.sources.length ? <List items={b.sources} ordered /> : <p className="hud-explain">{b.note || 'No sources were given.'}</p>
}

/** The block's own title — what it is about — beside its kind. */
function blockTitle(b: Block, result: Result): string {
  switch (b.kind) {
    case 'report':
    case 'checklist':
    case 'chart':
      return b.title
    case 'answer':
      return result.title
    case 'diagnosis':
      return b.codes.slice(0, 3).join(' · ') || result.title
    case 'garage':
      return b.operation || KIND_LABEL.garage
    default:
      return KIND_LABEL[b.kind]
  }
}

function BlockView({
  b,
  result,
  active,
  step,
  big,
  index,
  register,
}: {
  b: Block
  result: Result
  active: boolean
  step: number | null
  big: boolean
  index: number
  register: (i: number, el: HTMLElement | null) => void
}) {
  const reduced = useReducedMotion()
  const maximise = useAssistant((s) => s.maximise)
  const canGrow = b.kind !== 'answer' || b.text.length > 280
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [active, reduced])
  const body = (() => {
    switch (b.kind) {
      case 'answer':
        return <AnswerBody b={b} streaming={!result.final} />
      case 'diagnosis':
        return <DiagnosisBody b={b} />
      case 'checklist':
        return <ChecklistBody b={b} current={step} />
      case 'report':
        return <ReportBody b={b} />
      case 'chart':
        return <ChartBody b={b} big={big} />
      case 'garage':
        return <GarageBody b={b} />
      case 'error':
        return <ErrorBody b={b} />
      case 'sources':
        return <SourcesBody b={b} />
    }
  })()
  return (
    <motion.section
      ref={(el: HTMLElement | null) => {
        ref.current = el
        register(index, el)
      }}
      layout={!reduced}
      className={`hud-block hud-k-${b.kind} ${active ? 'on' : ''} ${big ? 'big' : ''}`}
      aria-label={`${KIND_LABEL[b.kind]}: ${blockTitle(b, result)}`}
      aria-current={active ? 'step' : undefined}
      tabIndex={0}
      data-block={b.id}
      initial={reduced ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: reduced ? 0 : 0.22, ease: [0.2, 0.8, 0.2, 1] }}
    >
      <header className="hud-block-head">
        <span className="hud-kicker">{KIND_LABEL[b.kind]}</span>
        <h3 className="hud-block-title">{blockTitle(b, result)}</h3>
        {canGrow && (
          <button
            type="button"
            className="hud-icon"
            onKeyDown={ownKeys}
            onClick={() => maximise(big ? null : b.id)}
            aria-label={big ? 'Restore' : 'Maximise'}
            title={big ? 'Restore' : 'Maximise'}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              {big ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /> : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
            </svg>
          </button>
        )}
      </header>
      <div className="hud-block-body">{body}</div>
    </motion.section>
  )
}

/* ---------------------------------------------------------------- library */

/**
 * Earlier results: searchable, pinnable, reopened onto the stage. In the
 * HUD (`onClose`) and as the Library page's results list (`onOpen`, which
 * also takes the user back to Home to see it).
 */
export function Library({ onClose, onOpen, page = false, only }: { onClose: () => void; onOpen?: () => void; page?: boolean; only?: (r: Result) => boolean }) {
  const results = useAssistant((s) => s.results)
  const present = useAssistant((s) => s.present)
  const forget = useAssistant((s) => s.forgetHistory)
  const pin = useAssistant((s) => s.pin)
  const [q, setQ] = useState('')
  const [confirming, setConfirming] = useState(false)
  const list = libraryOrder(q.trim() ? search(results, q) : results).filter((r) => !only || only(r))
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  return (
    <div className={`hud-library ${page ? 'hud-library-page' : ''}`} role={page ? 'region' : 'dialog'} aria-label="Recent results">
      <div className="hud-library-head">
        <input
          ref={input}
          className="hud-search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}
          placeholder="Search by title, fault code, vehicle or date"
          aria-label="Search results"
        />
        {!page && (
          <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={onClose}>
            Close
          </button>
        )}
      </div>
      {list.length ? (
        <ul className="hud-library-list">
          {list.map((r) => (
            <li key={r.id} className={r.pinned ? 'pinned' : ''}>
              <button
                type="button"
                onKeyDown={ownKeys}
                onClick={() => {
                  present(r.id)
                  onOpen?.()
                }}
              >
                <span className="hud-lib-title">
                  {r.pinned && <span className="hud-pin-mark">Pinned · </span>}
                  {r.title}
                </span>
                <span className="hud-lib-meta">
                  {new Date(r.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  {' · '}
                  {r.kind}
                  {r.tags.codes.length ? ` · ${r.tags.codes.slice(0, 3).join(' ')}` : ''}
                  {canPin(r) ? '' : ' · this session'}
                </span>
              </button>
              <button
                type="button"
                className={`hud-icon hud-pin ${r.pinned ? 'on' : ''}`}
                aria-pressed={!!r.pinned}
                disabled={!r.pinned && !canPin(r)}
                onKeyDown={ownKeys}
                onClick={() => pin(r.id, !r.pinned)}
                aria-label={r.pinned ? `Unpin ${r.title}` : `Pin ${r.title}`}
                title={
                  r.pinned
                    ? 'Unpin'
                    : canPin(r)
                      ? 'Pin: kept however many newer results arrive'
                      : 'Kept for this session only: it may hold personal details, or is a plain answer'
                }
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill={r.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden>
                  <path d="M9 3h6l-1 6 4 4H6l4-4zM12 13v8" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hud-explain">{q.trim() ? 'Nothing matches that search.' : 'No results yet.'}</p>
      )}
      <div className="hud-library-foot">
        <span className="hud-explain">
          Diagnoses, reports and procedures are kept on this computer. Plain answers, customer details and what you said are kept for this session only.
        </span>
        {results.length > 0 &&
          (confirming ? (
            <span className="hud-actions">
              <button type="button" className="hud-btn hud-danger" onKeyDown={ownKeys} onClick={() => (forget(), setConfirming(false))}>
                Delete saved results
              </button>
              <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => setConfirming(false)}>
                Keep them
              </button>
            </span>
          ) : (
            <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => setConfirming(true)}>
              Clear history
            </button>
          ))}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ stage */

/**
 * The result on stage: the primary answer first, supporting blocks after it,
 * at most four at once, the block being read out lit. Dismissing it (Close,
 * Escape, "close this") leaves the core alone on the screen again; the result
 * itself goes on living in the Library.
 *
 * Nothing here is a status line or a transcript — those sit by the core
 * (Presence.tsx). Nothing is shown until there is a result.
 */
export function ResultStage() {
  const phase = useStore((s) => s.phase)
  const visuals = useStore((s) => s.visuals)
  const web = useStore((s) => s.web)
  const results = useAssistant((s) => s.results)
  const currentId = useAssistant((s) => s.currentId)
  const maximised = useAssistant((s) => s.maximised)
  const showSources = useAssistant((s) => s.showSources)
  const showAll = useAssistant((s) => s.showAll)
  const walk = useAssistant((s) => s.walk)
  const a = useAssistant.getState()
  const { columns, maxPrimary } = useStage()

  const result = results.find((r) => r.id === currentId) ?? null
  const layout = result ? layoutBlocks(result.blocks, maxPrimary) : null
  const busy = phase === 'thinking' || phase === 'tooling' || phase === 'speaking'
  const walking = !!walk && walk.resultId === result?.id && walk.status !== 'done'
  const litBlock = walking ? walk!.steps[walk!.index]?.blockId : null

  const els = useRef<(HTMLElement | null)[]>([])
  const register = (i: number, el: HTMLElement | null) => {
    els.current[i] = el
  }
  const shown: Block[] = !layout ? [] : maximised ? result!.blocks.filter((b) => b.id === maximised) : showAll ? [...layout.primary, ...layout.stacked] : layout.primary

  // What is being read out is always on screen: a walk-through reaching a
  // block that is folded away, or hidden behind a maximised one, shows it.
  const litHidden = !!litBlock && !shown.some((b) => b.id === litBlock)
  useEffect(() => {
    if (!litHidden) return
    const s = useAssistant.getState()
    if (s.maximised) s.maximise(null)
    s.setShowAll(true)
  }, [litHidden, litBlock])

  if (!result || !layout) return null

  const stageKeys = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (maximised || showAll)) {
      e.preventDefault()
      e.stopPropagation()
      if (maximised) a.maximise(null)
      if (showAll) a.setShowAll(false)
      return
    }
    const at = els.current.findIndex((el) => el === document.activeElement)
    if (at === -1) return
    const to = moveFocus(at, e.key, shown.length)
    if (to === null) return
    e.preventDefault()
    els.current[to]?.focus()
  }

  return (
    <div className="hud-stage" onKeyDown={stageKeys} role="region" aria-label={`Result: ${result.title}`}>
      <div className="hud-stage-bar">
        <span className="hud-stage-title">{result.title}</span>
        <span className="hud-controls">
          {(busy || walking) && (
            <button type="button" className="hud-btn hud-stop" onKeyDown={ownKeys} onClick={() => controls().stop()}>
              Stop
            </button>
          )}
          {!walking && result.final && (
            <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walkthrough()} disabled={busy}>
              Walk me through it
            </button>
          )}
          {layout.sources && (
            <button
              type="button"
              className={`hud-btn ${showSources ? 'on' : ''}`}
              aria-expanded={showSources}
              onKeyDown={ownKeys}
              onClick={() => a.setSources(!showSources)}
            >
              {layout.sources.sources.length ? `${layout.sources.sources.length} source${layout.sources.sources.length === 1 ? '' : 's'}` : 'Sources'}
            </button>
          )}
          <button type="button" className="hud-icon hud-close" onKeyDown={ownKeys} onClick={() => a.close()} aria-label="Close this result" title="Close (Esc)">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </span>
      </div>

      {walking && (
        <div className="hud-walk" role="group" aria-label="Walk-through">
          <span className="hud-walk-pos">
            Step {walk!.index + 1} of {walk!.steps.length}
            {walk!.status === 'paused' ? ' · paused' : ''}
          </span>
          <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walk.previous()} disabled={walk!.index === 0}>
            Previous
          </button>
          {walk!.status === 'playing' ? (
            <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walk.pause()}>
              Pause
            </button>
          ) : (
            <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walk.resume()}>
              Resume
            </button>
          )}
          <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walk.next()}>
            Next
          </button>
          <button type="button" className="hud-btn" onKeyDown={ownKeys} onClick={() => controls().walk.stop()}>
            End
          </button>
        </div>
      )}

      <div className={`hud-grid hud-cols-${maximised ? 1 : columns}`}>
        <AnimatePresence initial={false} mode="popLayout">
          {shown.map((b, i) => {
            const lit = litBlock === b.id
            const item = lit ? walk!.steps[walk!.index]?.item : null
            const step = b.kind === 'checklist' && lit ? (item ?? -1) : null
            return <BlockView key={b.id} b={b} result={result} active={lit} step={step} big={maximised === b.id} index={i} register={register} />
          })}
        </AnimatePresence>
      </div>
      {layout.stacked.length > 0 && !maximised && (
        <button type="button" className="hud-btn hud-more" aria-expanded={showAll} onKeyDown={ownKeys} onClick={() => a.setShowAll(!showAll)}>
          {showAll ? 'Show less' : `Show all (${layout.stacked.length} more)`}
        </button>
      )}
      {showSources && layout.sources && (
        <section className="hud-block hud-k-sources hud-sources" aria-label="Sources">
          <header className="hud-block-head">
            <span className="hud-kicker">Sources</span>
          </header>
          <div className="hud-block-body">
            <SourcesBody b={layout.sources} />
          </div>
        </section>
      )}
      {result.turnId && visuals[result.turnId] && <VisualStrip turnId={result.turnId} set={visuals[result.turnId]} />}
      {result.turnId && web[result.turnId] && <WebNotes notes={web[result.turnId]} />}
    </div>
  )
}
