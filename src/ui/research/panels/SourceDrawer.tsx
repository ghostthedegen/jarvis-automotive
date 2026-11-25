/** @jsxRuntime automatic @jsxImportSource react */
import { useEffect, useRef } from 'react'
import { researchCommand } from '../../../researchStore'
import { displayHost, safeHttpUrl } from '../../../lib/research/url'
import type { ResearchReport } from '../../../lib/research/types'

/**
 * Every source behind the report, side by side with how much leans on it. A
 * source opens in the default browser through the shell, which checks the
 * address again; an address that fails the check has no Open button.
 */
export function SourceDrawer({ report, focus }: { report: ResearchReport; focus: string | null }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.querySelector('[data-focus="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [focus])
  const citedBy = (id: string) => report.claims.filter((c) => c.sourceIds.includes(id)).length
  return (
    <aside
      ref={ref}
      className="rs-drawer"
      role="dialog"
      aria-label="Sources"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          researchCommand({ kind: 'sources', on: false })
        }
      }}
    >
      <header className="rs-drawer-head">
        <h3>Sources ({report.sources.length})</h3>
        <button type="button" className="rs-btn" onClick={() => researchCommand({ kind: 'sources', on: false })}>
          Hide sources
        </button>
      </header>
      <ol className="rs-sources">
        {report.sources.map((s) => {
          const open = safeHttpUrl(s.url)
          return (
            <li key={s.id} className="rs-source" data-focus={focus === s.id ? 'true' : undefined}>
              <p className="rs-source-title">{s.title}</p>
              <p className="rs-source-meta">
                <span>{displayHost(s.url) || s.host}</span>
                <span className={`rs-tier rs-tier-${s.tier}`}>{s.tier}</span>
                {s.pageAge && <span>{s.pageAge}</span>}
                <span>
                  supports {citedBy(s.id)} claim{citedBy(s.id) === 1 ? '' : 's'}
                </span>
              </p>
              {open && (
                <button type="button" className="rs-btn rs-btn-quiet" onClick={() => researchCommand({ kind: 'openSource', sourceId: s.id })}>
                  Open in browser
                </button>
              )}
            </li>
          )
        })}
      </ol>
    </aside>
  )
}
