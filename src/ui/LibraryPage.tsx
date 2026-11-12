import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useScan } from '../scanStore'
import { vehicles } from '../lib/scan/cases'
import { moveFocus } from '../lib/assistant/keys'
import type { Result } from '../lib/assistant/blocks'
import { useStore } from '../store'
import { useNav } from '../navStore'
import { Library } from './AssistantHud'
import { AnswerText } from './AnswerText'
import { VisualStrip } from './Visuals'
import { WebNotes } from './WebNotes'

/**
 * The Library: results JARVIS has produced (kept ones and this session's,
 * searchable, pinnable, reopened on Home) beside this session's conversation.
 *
 * The conversation is what is already on screen elsewhere — the store's
 * turns — and is not saved anywhere by being shown here. It ends with the
 * session, as it always has.
 */

function Conversation() {
  const turns = useStore((s) => s.turns)
  const visuals = useStore((s) => s.visuals)
  const web = useStore((s) => s.web)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => end.current?.scrollIntoView?.({ block: 'end' }), [])
  return (
    <section className="ax-lib-convo" aria-label="This conversation">
      <div className="ax-lib-log" role="log" aria-label="Conversation history" tabIndex={0}>
        {turns.length === 0 ? (
          <p className="ax-dim">Nothing said yet in this session. Conversations are not kept after JARVIS closes.</p>
        ) : (
          turns.map((t) => (
            <div key={t.id} className={`ax-msg ax-msg-${t.role}`}>
              {t.role === 'jarvis' ? <AnswerText text={t.text} /> : t.text}
              {t.role === 'jarvis' && visuals[t.id] && <VisualStrip turnId={t.id} set={visuals[t.id]} />}
              {t.role === 'jarvis' && web[t.id] && <WebNotes notes={web[t.id]} />}
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </section>
  )
}

type Section = 'all' | 'pinned' | 'diagnoses' | 'reports' | 'conversation' | 'work'

const SECTIONS: { id: Section; label: string; only?: (r: Result) => boolean }[] = [
  { id: 'all', label: 'All results' },
  { id: 'pinned', label: 'Pinned', only: (r) => !!r.pinned },
  { id: 'diagnoses', label: 'Diagnostics', only: (r) => r.kind === 'diagnosis' },
  { id: 'reports', label: 'Reports', only: (r) => r.kind === 'report' || r.kind === 'procedure' },
  { id: 'conversation', label: 'This conversation' },
  { id: 'work', label: 'Recent work' },
]

/** Scans imported on this computer, newest first: reopened in Automotive. */
function RecentWork() {
  const cases = useScan((s) => s.cases)
  const go = useNav((s) => s.go)
  const list = vehicles(cases)
  if (!list.length) return <p className="ax-dim">No vehicle work yet. Imported scans appear here.</p>
  return (
    <ul className="ao-list">
      {list.map((v) => (
        <li key={v.key}>
          <button
            type="button"
            className="ao-item"
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && e.stopPropagation()}
            onClick={() => {
              useScan.getState().select(v.latest.id)
              go('automotive', { kind: 'scan', tab: 'findings' })
            }}
          >
            <span className="ao-item-name">{v.label}</span>
            <span className="ao-item-sub">
              {v.latest.report.dtcs.length ? v.latest.report.dtcs.slice(0, 3).map((d) => d.code).join(' · ') : 'No codes'}
              {v.count > 1 ? ` · ${v.count} scans` : ''} · {new Date(v.latest.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function LibraryPage() {
  const go = useNav((s) => s.go)
  const [section, setSection] = useState<Section>('all')
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const keys = (e: KeyboardEvent) => {
    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
    if (e.key === 'Escape') {
      e.stopPropagation()
      e.preventDefault()
      go('home')
    }
  }
  const tabKeys = (e: KeyboardEvent, i: number) => {
    const to = moveFocus(i, e.key, SECTIONS.length)
    if (to === null) return
    e.preventDefault()
    tabs.current[to]?.focus()
    setSection(SECTIONS[to].id)
  }
  const current = SECTIONS.find((x) => x.id === section)!
  return (
    <div className="ax-page ax-library" role="region" aria-labelledby="lib-title" onKeyDown={keys}>
      <header className="ax-page-head">
        <h1 className="ax-page-title" id="lib-title">
          Library
        </h1>
      </header>
      <nav className="ax-seg" role="tablist" aria-label="Library sections">
        {SECTIONS.map((x, i) => (
          <button
            key={x.id}
            ref={(el) => {
              tabs.current[i] = el
            }}
            type="button"
            role="tab"
            aria-selected={section === x.id}
            tabIndex={section === x.id ? 0 : -1}
            className={`ax-seg-item ${section === x.id ? 'on' : ''}`}
            onKeyDown={(e) => tabKeys(e, i)}
            onClick={() => setSection(x.id)}
          >
            {x.label}
          </button>
        ))}
      </nav>
      <div className="ax-page-body" role="tabpanel" aria-label={current.label}>
        {section === 'conversation' ? (
          <Conversation />
        ) : section === 'work' ? (
          <RecentWork />
        ) : (
          // Opening one shows it on Home, where results are presented.
          <Library key={section} page only={current.only} onClose={() => go('home')} onOpen={() => go('home')} />
        )}
      </div>
    </div>
  )
}
