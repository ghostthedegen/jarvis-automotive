/** @jsxRuntime automatic @jsxImportSource react */
import { useEffect, useRef, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { researchCommand, useResearch } from '../../researchStore'
import { deriveCounts, show } from '../../lib/research/counts'
import { failedSections, type ResearchState } from '../../lib/research/state'
import { failureLine } from '../../lib/research/lines'
import type { Block, ResearchReport } from '../../lib/research/types'
import { PanelFrame } from './panels/shared'
import { ChartPanel, NumbersPanel } from './panels/NumbersChart'
import { ComparisonPanel } from './panels/Comparison'
import { MediaPanel } from './panels/Media'
import { SourceDrawer } from './panels/SourceDrawer'
import { FindingsPanel, LimitationsPanel, NotesPanel, ProsConsPanel, RecommendationPanel, SummaryPanel } from './panels/TextPanels'

/**
 * The full workspace: the report as panels under the core, which stays in
 * view above them. Panels arrive one after another; the one being narrated is
 * lit. A panel that failed says so and offers a retry; one that was skipped is
 * simply absent (the header says how many are shown).
 */

function renderPanel(block: Block, report: ResearchReport): ReactNode {
  switch (block.kind) {
    case 'summary': return <SummaryPanel block={block} report={report} />
    case 'findings': return <FindingsPanel block={block} report={report} />
    case 'comparison': return <ComparisonPanel block={block} report={report} />
    case 'numbers': return <NumbersPanel block={block} report={report} />
    case 'chart': return <ChartPanel block={block} report={report} />
    case 'media': return <MediaPanel block={block} report={report} />
    case 'proscons': return <ProsConsPanel block={block} report={report} />
    case 'recommendation': return <RecommendationPanel block={block} report={report} />
    case 'limitations': return <LimitationsPanel block={block} report={report} />
    case 'notes': return <NotesPanel block={block} report={report} />
  }
}

function FailedPanel({ block, retrying }: { block: Block; retrying: boolean }) {
  return (
    <div className="rs-panel rs-panel-failed" data-kind={block.kind} data-panel={block.id}>
      <header className="rs-panel-head">
        <h3>{block.title}</h3>
      </header>
      <div className="rs-panel-body">
        <p role="alert">This section did not finish. {failureLine(block.error ?? 'internal')}</p>
        {block.retryable && (
          <button type="button" className="rs-btn" disabled={retrying} onClick={() => researchCommand({ kind: 'retry', sectionId: block.id })}>
            {retrying ? 'Retrying' : 'Retry failed section'}
          </button>
        )}
      </div>
    </div>
  )
}

/** The workspace for a given state. Separate from the store so it can be drawn (and tested) from any state. */
export function ResearchWorkspaceView({ s }: { s: ResearchState }) {
  const reduced = useReducedMotion()
  const gridRef = useRef<HTMLDivElement>(null)
  const report = s.report
  const active = s.activePanel
  useEffect(() => {
    if (!active) return
    gridRef.current?.querySelector(`[data-panel="${active}"]`)?.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [active, reduced])
  if (!s.workspaceOpen || !report) return null

  const c = deriveCounts(report)
  const shown = report.blocks.filter((b) => b.status !== 'skipped' && b.status !== 'pending')
  const failed = failedSections(s)
  const stagger = reduced ? 0 : 0.08
  return (
    <section className={`rs-workspace ${s.expanded ? 'rs-expanded' : ''}`} aria-label="Research workspace" data-walking={s.walking ? 'true' : undefined}>
      <header className="rs-head">
        <div>
          <h2>{report.title}</h2>
          <p className="rs-sub">
            {show(c.sources)} sources · {show(c.findings)} findings · {c.blocksReady}/{c.blocksTotal} panels
            {c.conflicts ? ` · ${c.conflicts} disagreement${c.conflicts === 1 ? '' : 's'}` : ''}
            {s.pinned ? ' · pinned' : ''}
          </p>
        </div>
        {s.errorCode && <p className="rs-sub rs-warn" role="alert">{failureLine(s.errorCode)}</p>}
      </header>
      <div className="rs-scroll">
        <motion.div ref={gridRef} className="rs-grid" initial="hidden" animate="shown" variants={{ hidden: {}, shown: { transition: { staggerChildren: stagger } } }}>
          {shown.map((b) => (
            <motion.div
              key={b.id}
              className={`rs-cell rs-cell-${b.kind}`}
              variants={{ hidden: reduced ? {} : { opacity: 0, y: 14 }, shown: { opacity: 1, y: 0, transition: { duration: reduced ? 0 : 0.28, ease: [0.2, 0.8, 0.2, 1] } } }}
            >
              {b.status === 'failed' ? <FailedPanel block={b} retrying={s.retrying === b.id} /> : <PanelFrame block={b} active={active === b.id}>{renderPanel(b, report)}</PanelFrame>}
            </motion.div>
          ))}
        </motion.div>
        {report.subtopics.some((t) => t.status === 'failed') && (
          <p className="rs-sub rs-warn">
            {report.subtopics.filter((t) => t.status === 'failed').map((t) => t.title).join(', ')} could not be searched.{' '}
            {report.subtopics.filter((t) => t.status === 'failed').map((t) => (
              <button key={t.id} type="button" className="rs-btn rs-btn-quiet" disabled={s.retrying === t.id} onClick={() => researchCommand({ kind: 'retry', sectionId: t.id })}>
                Retry {t.title}
              </button>
            ))}
          </p>
        )}
      </div>
      <nav className="rs-bar" aria-label="Research controls">
        <button type="button" className="rs-btn rs-btn-primary" onClick={() => researchCommand({ kind: 'walk' })}>
          Walk me through it
        </button>
        <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'previous' })}>
          Previous
        </button>
        <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'next' })}>
          Next
        </button>
        <button type="button" className="rs-btn" aria-pressed={s.sourcesOpen} onClick={() => researchCommand({ kind: 'sources', on: !s.sourcesOpen })}>
          {s.sourcesOpen ? 'Hide sources' : 'Show sources'}
        </button>
        <button type="button" className="rs-btn" aria-pressed={s.expanded} onClick={() => researchCommand({ kind: 'expand', on: !s.expanded })}>
          {s.expanded ? 'Back to the stage' : 'Expand into full application'}
        </button>
        <button type="button" className="rs-btn" aria-pressed={s.pinned} onClick={() => researchCommand({ kind: 'pin', on: !s.pinned })}>
          {s.pinned ? 'Unpin' : 'Pin'}
        </button>
        {failed.length > 0 && (
          <button type="button" className="rs-btn" disabled={!!s.retrying} onClick={() => researchCommand({ kind: 'retry', sectionId: failed[0] })}>
            Retry failed section
          </button>
        )}
        <span className="rs-spacer" />
        <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'close' })}>
          Close
        </button>
        <button type="button" className="rs-btn rs-btn-quiet" onClick={() => researchCommand({ kind: 'closeToTray' })}>
          Close and return to tray
        </button>
      </nav>
      {s.sourcesOpen && <SourceDrawer report={report} focus={s.focusSource} />}
    </section>
  )
}

export function ResearchWorkspace() {
  return <ResearchWorkspaceView s={useResearch()} />
}
