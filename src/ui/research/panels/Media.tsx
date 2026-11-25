/** @jsxRuntime automatic @jsxImportSource react */
import { researchCommand } from '../../../researchStore'
import { displayHost } from '../../../lib/research/url'
import type { MediaBlock } from '../../../lib/research/types'
import type { PanelProps } from './shared'

/** Source cards, not pictures: the page loads nothing from the web. */
export function MediaPanel({ block, report }: PanelProps<MediaBlock>) {
  return (
    <ul className="rs-cards">
      {block.items.map((item) => {
        const s = report.sources.find((x) => x.id === item.sourceId)
        if (!s) return null
        return (
          <li key={item.sourceId}>
            <button type="button" className="rs-card" onClick={() => researchCommand({ kind: 'sources', on: true, focus: s.id })}>
              <span className="rs-card-host">{displayHost(s.url) || s.host}</span>
              <span className="rs-card-title">{item.caption}</span>
              <span className={`rs-tier rs-tier-${s.tier}`}>{s.tier}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
