import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import '../ui/research/research.css'
import './demo.css'
import { ResearchCard } from '../ui/research/ResearchCard'
import { ResearchWorkspace } from '../ui/research/ResearchWorkspace'
import { setResearchCommandHandler, useResearch, type ResearchCommand } from '../researchStore'
import { INITIAL } from '../lib/research/state'
import { researchWalkSteps } from '../lib/research/walk'
import { compactResult } from '../lib/research/select'
import { failedBlockReport, fullReport, smallReport, STAGES, TOPIC } from './fixtures'
import type { ResearchReport } from '../lib/research/types'
import type { ResearchState } from '../lib/research/state'

/**
 * A static demo of the research card and workspace on made-up data. The
 * buttons in the strip are the demo's own; the card and workspace are the real
 * components, and their controls work against the same store the app uses —
 * except nothing is spoken and nothing is fetched.
 */

const JOB = 'job-zorblax-0001'
const set = (over: Partial<ResearchState>) => useResearch.setState({ ...INITIAL, ...over })
const patch = (over: Partial<ResearchState>) => useResearch.setState(over)

let walkTimer: ReturnType<typeof setInterval> | null = null
const stopWalk = () => {
  if (walkTimer) clearInterval(walkTimer)
  walkTimer = null
}

function panelIds(): string[] {
  const r = useResearch.getState().report
  return r ? researchWalkSteps(r).map((s) => s.blockId) : []
}

/** The highlight moves panel to panel on a timer: the demo's stand-in for the narrated walk. */
function startWalk() {
  stopWalk()
  const ids = panelIds()
  if (!ids.length) return
  let i = 0
  patch({ walking: true, activePanel: ids[0] })
  walkTimer = setInterval(() => {
    i += 1
    if (i >= ids.length) {
      stopWalk()
      patch({ walking: false, activePanel: null })
    } else patch({ activePanel: ids[i] })
  }, 2400)
}

function step(delta: number) {
  const ids = panelIds()
  const at = ids.indexOf(useResearch.getState().activePanel ?? '')
  if (ids.length) patch({ activePanel: ids[Math.min(ids.length - 1, Math.max(0, at + delta))] })
}

/** A retry in the demo takes a moment, then the section is built. */
function retry(sectionId: string) {
  patch({ retrying: sectionId })
  setTimeout(() => patch({ report: fullReport(), degraded: false, retrying: null }), 1100)
}

function run(cmd: ResearchCommand) {
  const s = useResearch.getState()
  switch (cmd.kind) {
    case 'present': return patch({ flow: 'presenting', workspaceOpen: true, walking: false, activePanel: null, sourcesOpen: false, expanded: false })
    case 'decline': return patch({ flow: 'declined' })
    case 'close':
    case 'closeToTray': stopWalk(); return patch({ flow: 'closed', workspaceOpen: false, walking: false, activePanel: null, sourcesOpen: false, expanded: false })
    case 'walk': return startWalk()
    case 'next': return step(1)
    case 'previous': return step(-1)
    case 'sources': return patch({ sourcesOpen: cmd.on, focusSource: cmd.on ? cmd.focus ?? s.focusSource : null })
    case 'openSource': return undefined
    case 'pin': return patch({ pinned: cmd.on })
    case 'expand': return patch({ expanded: cmd.on })
    case 'retry': return retry(cmd.sectionId)
    case 'cancel': return patch({ flow: 'cancelled', progress: null })
    case 'dismiss':
    case 'again': stopWalk(); return set({})
  }
}

const seedResearching = (index: number) => {
  stopWalk()
  const frame = STAGES[index].progress
  set({ flow: 'researching', jobId: JOB, topic: TOPIC, progress: { ...frame, jobId: JOB, at: Date.now() } })
}
const seedReady = (report: ResearchReport = fullReport()) => {
  stopWalk()
  set({ flow: 'ready_prompt', jobId: JOB, topic: TOPIC, report, degraded: report.degraded })
}
const seedOpen = (report: ResearchReport = fullReport(), over: Partial<ResearchState> = {}) => {
  stopWalk()
  set({ flow: 'presenting', jobId: JOB, topic: TOPIC, report, degraded: report.degraded, workspaceOpen: true, ...over })
}

type Action = { label: string; go: () => void }
const GROUPS: { title: string; actions: Action[] }[] = [
  { title: 'Researching: each real stage', actions: STAGES.map((st, i) => ({ label: st.label, go: () => seedResearching(i) })) },
  { title: 'Ready, then on screen', actions: [
    { label: 'Ready prompt', go: () => seedReady() },
    { label: 'Present (panels arrive)', go: () => { seedReady(); setTimeout(() => run({ kind: 'present' }), 50) } },
    { label: 'Walk (highlight moves)', go: () => { seedOpen(); setTimeout(startWalk, 700) } },
    { label: 'Sources drawer', go: () => seedOpen(fullReport(), { sourcesOpen: true, focusSource: 's2' }) },
  ] },
  { title: 'When something goes wrong', actions: [
    { label: 'Failed block + Retry', go: () => seedOpen(failedBlockReport()) },
    { label: 'Cancelled card', go: () => set({ flow: 'cancelled', jobId: JOB, topic: TOPIC }) },
    { label: 'Failed card', go: () => set({ flow: 'failed', topic: TOPIC, errorCode: 'no_sources' }) },
    { label: 'Not enabled', go: () => set({ flow: 'failed', topic: TOPIC, errorCode: 'disabled' }) },
  ] },
  { title: 'Small answers', actions: [{ label: 'Compact answer', go: () => { set({}); stopWalk(); showCompact(true) } }] },
  { title: 'Other', actions: [{ label: 'Reset', go: () => { stopWalk(); set({}); showCompact(false) } }] },
]

let showCompact: (on: boolean) => void = () => {}

function CompactDemo({ on }: { on: boolean }) {
  if (!on) return null
  const result = compactResult(smallReport(), 'demo')
  const report = result.blocks[0]
  const sources = result.blocks[1]
  return (
    <aside className="demo-compact" aria-label="Compact research answer">
      <h2>{result.title}</h2>
      {report.kind === 'report' && (
        <>
          <p>{report.summary}</p>
          <ul>{report.findings.map((f) => <li key={f}>{f}</li>)}</ul>
        </>
      )}
      {sources.kind === 'sources' && <small>Sources: {sources.sources.join(' · ')}</small>}
      <p><small>This is how a short answer appears on the ordinary stage: no workspace, nothing kept in the library.</small></p>
    </aside>
  )
}

const slug = (label: string) => label.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')

function Demo() {
  const [compact, setCompact] = useState(false)
  const [open, setOpen] = useState(true)
  useEffect(() => {
    showCompact = setCompact
    setResearchCommandHandler(run)
    // A link such as #present opens that step directly (the buttons' names, lower case, with dashes).
    const fromHash = () => {
      const wanted = location.hash.slice(1)
      const action = GROUPS.flatMap((g) => g.actions).find((a) => slug(a.label) === wanted)
      setCompact(false)
      if (action) action.go()
      else seedResearching(2)
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => {
      window.removeEventListener('hashchange', fromHash)
      setResearchCommandHandler(null)
    }
  }, [])
  return (
    <>
      <div className="demo-core" aria-hidden="true" />
      <nav className="demo-strip" aria-label="Demo controls (not part of JARVIS)">
        <h1>Demo only</h1>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide demo controls' : 'Show demo controls'}</button>
        {open && <p>Made-up topic and sources. Nothing is fetched or spoken. The card and workspace are the real components.</p>}
        {open && GROUPS.map((g) => (
          <section key={g.title}>
            <h2>{g.title}</h2>
            <div className="demo-row">
              {g.actions.map((a) => (
                <button key={a.label} type="button" onClick={() => { setCompact(false); a.go(); setOpen(false) }}>{a.label}</button>
              ))}
            </div>
          </section>
        ))}
      </nav>
      <ResearchCard />
      <ResearchWorkspace />
      <CompactDemo on={compact} />
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Demo />)
