/** @jsxRuntime automatic @jsxImportSource react */
import { ClaimList, ConflictList, type PanelProps } from './shared'
import { claimOf } from './helpers'
import type { FindingsBlock, LimitationsBlock, NotesBlock, ProsConsBlock, RecommendationBlock, SummaryBlock } from '../../../lib/research/types'

export function SummaryPanel({ block, report }: PanelProps<SummaryBlock>) {
  return <ClaimList ids={block.claimIds} report={report} />
}

export function FindingsPanel({ block, report }: PanelProps<FindingsBlock>) {
  return (
    <>
      <ol className="rs-findings">
        {block.findings.map((f) => (
          <li key={f.id}>
            <h4 className="rs-finding-head">{f.headline}</h4>
            <ClaimList ids={f.claimIds.slice(0, 2)} report={report} />
          </li>
        ))}
      </ol>
      <ConflictList conflicts={report.conflicts} report={report} />
    </>
  )
}

export function RecommendationPanel({ block, report }: PanelProps<RecommendationBlock>) {
  return (
    <>
      <ClaimList ids={block.claimIds} report={report} />
      {block.caveatClaimIds.length > 0 && (
        <div className="rs-caveats">
          <h4>Caveats</h4>
          <ClaimList ids={block.caveatClaimIds} report={report} />
        </div>
      )}
    </>
  )
}

export function NotesPanel({ block, report }: PanelProps<NotesBlock>) {
  return (
    <>
      <p className="rs-note-lead">These are inferences drawn from the claims above, not facts any source states.</p>
      <ClaimList ids={block.claimIds} report={report} />
    </>
  )
}

export function LimitationsPanel({ block }: PanelProps<LimitationsBlock>) {
  return (
    <ul className="rs-limits">
      {block.items.map((i, n) => (
        <li key={`${i.code}-${n}`}>{i.text}</li>
      ))}
    </ul>
  )
}

export function ProsConsPanel({ block, report }: PanelProps<ProsConsBlock>) {
  return (
    <div className="rs-pc">
      {block.subjects.map((s) => (
        <div key={s.name} className="rs-pc-col">
          <h4>{s.name}</h4>
          {s.pros.length > 0 && (
            <div className="rs-pros">
              <h5>For</h5>
              <ul>
                {s.pros.map((id) => (
                  <li key={id}>{claimOf(report, id)?.text}{claimOf(report, id)?.quote && <p>{claimOf(report, id)?.quote}</p>}</li>
                ))}
              </ul>
            </div>
          )}
          {s.cons.length > 0 && (
            <div className="rs-cons">
              <h5>Against</h5>
              <ul>
                {s.cons.map((id) => (
                  <li key={id}>{claimOf(report, id)?.text}{claimOf(report, id)?.quote && <p>{claimOf(report, id)?.quote}</p>}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
