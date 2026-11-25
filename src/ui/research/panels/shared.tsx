/** @jsxRuntime automatic @jsxImportSource react */
import type { ReactNode } from 'react'
import { researchCommand } from '../../../researchStore'
import { SUPPORT_LABEL, claimOf } from './helpers'
import type { Block, Claim, Conflict, ResearchReport } from '../../../lib/research/types'

/**
 * Pieces every panel shares. Everything is drawn as React text nodes: report
 * text came from the web by way of a model, so nothing here ever sets HTML,
 * and nothing loads a remote image.
 */

export type PanelProps<B extends Block = Block> = { block: B; report: ResearchReport }

export function SupportBadge({ claim }: { claim: Claim }) {
  const label = claim.kind === 'inference' ? 'Inference' : SUPPORT_LABEL[claim.support]
  return <span className={`rs-badge rs-badge-${claim.kind === 'inference' ? 'inference' : claim.support}`}>{label}</span>
}

/** Small numbered chips, one per source behind a claim; a click shows that source in the drawer. */
export function SourceChips({ claim, report }: { claim: Claim; report: ResearchReport }) {
  const ids = claim.kind === 'fact' ? claim.sourceIds : [...new Set(claim.basisClaimIds.flatMap((b) => claimOf(report, b)?.sourceIds ?? []))]
  if (!ids.length) return null
  return (
    <span className="rs-chips">
      {ids.map((id) => {
        const s = report.sources.find((x) => x.id === id)
        return s ? (
          <button key={id} type="button" className="rs-chip" title={`${s.publisher}: ${s.title}`} onClick={() => researchCommand({ kind: 'sources', on: true, focus: id })}>
            {s.publisher}
          </button>
        ) : null
      })}
    </span>
  )
}

export function ClaimLine({ claim, report }: { claim: Claim; report: ResearchReport }) {
  return (
    <li className="rs-claim">
      <p className="rs-claim-text">{claim.text}</p>
      {claim.kind === 'fact' && claim.quote && <p>{claim.quote}</p>}
      <div className="rs-claim-meta">
        <SupportBadge claim={claim} />
        {claim.asOf && <span className="rs-asof">as of {claim.asOf}</span>}
        <SourceChips claim={claim} report={report} />
      </div>
    </li>
  )
}

export function ClaimList({ ids, report }: { ids: string[]; report: ResearchReport }) {
  const claims = ids.map((id) => claimOf(report, id)).filter((c): c is Claim => !!c)
  return claims.length ? (
    <ul className="rs-claims">
      {claims.map((c) => (
        <ClaimLine key={c.id} claim={c} report={report} />
      ))}
    </ul>
  ) : null
}

export function ConflictList({ conflicts, report }: { conflicts: Conflict[]; report: ResearchReport }) {
  if (!conflicts.length) return null
  return (
    <div className="rs-conflicts" role="note">
      <h4>Where sources disagree</h4>
      <ul>
        {conflicts.map((c) => {
          const preferred = c.preferredClaimId ? claimOf(report, c.preferredClaimId) : null
          return (
            <li key={c.id}>
              <span>{c.note}</span>{' '}
              {preferred ? (
                <span className="rs-prefer">
                  {c.resolution === 'preferred_primary' ? 'Preferred, from a primary source' : 'Preferred, the newer figure'}: {preferred.text}
                </span>
              ) : (
                <span className="rs-prefer">Not resolved: both figures are shown.</span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The frame of one panel: title, status and the narrated highlight. */
export function PanelFrame({ block, active, children }: { block: Block; active: boolean; children: ReactNode }) {
  return (
    <div className="rs-panel" data-kind={block.kind} data-active={active ? 'true' : undefined} data-panel={block.id}>
      <header className="rs-panel-head">
        <h3>{block.title}</h3>
      </header>
      <div className="rs-panel-body">{children}</div>
      {active && <span className="rs-scan" aria-hidden="true" />}
    </div>
  )
}
