/** @jsxRuntime automatic @jsxImportSource react */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { researchCommand, useResearch } from '../../researchStore'
import { deriveCounts, formatElapsed, show } from '../../lib/research/counts'
import { failureLine } from '../../lib/research/lines'
import type { ResearchState } from '../../lib/research/state'
import type { Stage } from '../../lib/research/types'

/**
 * The small floating card: research under way, ready, or over. It sits
 * bottom-right over Home, never changes the page, and the core stays visible.
 * Every figure is the bridge's own, or a dash while it is unknown.
 */

const STEPS: { stage: Stage; label: string }[] = [
  { stage: 'planning', label: 'Plan' },
  { stage: 'searching', label: 'Search' },
  { stage: 'reading', label: 'Read' },
  { stage: 'crosschecking', label: 'Check' },
  { stage: 'building', label: 'Build' },
]

const STAGE_LABEL: Record<Stage, string> = {
  queued: 'Queued', planning: 'Planning', searching: 'Searching', reading: 'Reading', crosschecking: 'Cross-checking',
  building: 'Building', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled',
}

/** The bridge's elapsed time, kept ticking between its frames: the one place this side keeps a clock. */
function useElapsed(base: number | null, at: number | null, live: boolean): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  return base === null || at === null ? null : base + (live ? Math.max(0, now - at) : 0)
}

function Steps({ stage }: { stage: Stage }) {
  const index = STEPS.findIndex((s) => s.stage === stage)
  return (
    <ol className="rs-steps" aria-label="Research stages">
      {STEPS.map((s, i) => (
        <li key={s.stage} className={i < index ? 'rs-done' : i === index ? 'rs-now' : ''} aria-current={i === index ? 'step' : undefined}>
          {s.label}
        </li>
      ))}
    </ol>
  )
}

function Body({ s }: { s: ResearchState }) {
  const p = s.progress
  const elapsed = useElapsed(p?.elapsedMs ?? null, p?.at ?? null, s.flow === 'researching')
  const title = s.report?.title ?? (s.topic ? `Research: ${s.topic}` : 'Research')

  if (s.flow === 'starting' || s.flow === 'researching') {
    const stage = p?.stage ?? 'queued'
    const c = p?.counts
    return (
      <>
        <header className="rs-card-head">
          <h2>{title}</h2>
          <span className="rs-stage">{STAGE_LABEL[stage]}</span>
        </header>
        <p className="rs-task">{s.flow === 'starting' ? 'Asking the bridge to start' : p?.task ?? 'Queued'}</p>
        <Steps stage={stage} />
        <dl className="rs-stats">
          <div><dt>Sources found</dt><dd>{show(c?.sourcesFound)}</dd></div>
          <div><dt>Sources cited</dt><dd>{show(c?.sourcesCited)}</dd></div>
          <div><dt>Panels</dt><dd>{c?.blocksReady == null || c.blocksTotal == null ? '—' : `${c.blocksReady}/${c.blocksTotal}`}</dd></div>
          <div><dt>Elapsed</dt><dd>{elapsed === null ? '—' : formatElapsed(elapsed)}</dd></div>
        </dl>
        <div className="rs-actions">
          <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'cancel' })}>
            Cancel research
          </button>
        </div>
      </>
    )
  }

  if (s.report && (s.flow === 'ready_prompt' || s.flow === 'declined' || s.flow === 'closed')) {
    const c = deriveCounts(s.report)
    const heading = s.flow === 'closed' ? (s.pinned ? 'Research · pinned' : 'Research · closed') : 'Research ready'
    return (
      <>
        <header className="rs-card-head">
          <h2>{title}</h2>
          <span className="rs-stage rs-stage-ready">{heading}</span>
        </header>
        <p className="rs-task">
          {c.sources} source{c.sources === 1 ? '' : 's'} checked · {c.findings} finding{c.findings === 1 ? '' : 's'} · {c.blocksReady}/{c.blocksTotal} panels
          {s.degraded ? ' · one or more sections need a retry' : ''}
        </p>
        <div className="rs-actions">
          <button type="button" className="rs-btn rs-btn-primary" onClick={() => researchCommand({ kind: 'present' })}>
            {s.flow === 'closed' ? 'Reopen' : 'Present'}
          </button>
          {s.flow === 'ready_prompt' && (
            <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'decline' })}>
              Not now
            </button>
          )}
          <button type="button" className="rs-btn rs-btn-quiet" onClick={() => researchCommand({ kind: 'dismiss' })}>
            Dismiss
          </button>
        </div>
      </>
    )
  }

  if (s.flow === 'failed') {
    return (
      <>
        <header className="rs-card-head">
          <h2>{title}</h2>
          <span className="rs-stage rs-stage-failed">Failed</span>
        </header>
        <p className="rs-task" role="alert">
          {failureLine(s.errorCode ?? 'internal')}
        </p>
        <div className="rs-actions">
          {s.topic && s.errorCode !== 'disabled' && s.errorCode !== 'private_topic' && s.errorCode !== 'bad_topic' && (
            <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'again' })}>
              Try again
            </button>
          )}
          <button type="button" className="rs-btn rs-btn-quiet" onClick={() => researchCommand({ kind: 'dismiss' })}>
            Dismiss
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <header className="rs-card-head">
        <h2>{title}</h2>
        <span className="rs-stage">Cancelled</span>
      </header>
      <p className="rs-task">Research cancelled. Nothing was kept.</p>
      <div className="rs-actions">
        <button type="button" className="rs-btn rs-btn-quiet" onClick={() => researchCommand({ kind: 'dismiss' })}>
          Dismiss
        </button>
      </div>
    </>
  )
}

/** The card for a given state. Separate from the store so it can be drawn (and tested) from any state. */
export function ResearchCardView({ s }: { s: ResearchState }) {
  const reduced = useReducedMotion()
  const visible = s.flow !== 'idle' && !s.workspaceOpen
  return (
    <AnimatePresence>
      {visible && (
        <motion.aside
          key="card"
          className="rs-floating"
          aria-label="Research"
          role="status"
          aria-live="polite"
          initial={reduced ? false : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
          transition={{ duration: reduced ? 0 : 0.28, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <Body s={s} />
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

export function ResearchCard() {
  return <ResearchCardView s={useResearch()} />
}
