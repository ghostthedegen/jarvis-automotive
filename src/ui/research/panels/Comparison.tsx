/** @jsxRuntime automatic @jsxImportSource react */
import { SupportBadge, type PanelProps } from './shared'
import { claimOf } from './helpers'
import type { ComparisonBlock } from '../../../lib/research/types'

/** A table that scrolls on its own: the page never scrolls sideways. A gap says what it is: no sourced data. */
export function ComparisonPanel({ block, report }: PanelProps<ComparisonBlock>) {
  return (
    <div className="rs-table-wrap" tabIndex={0} role="region" aria-label={`${block.title}, scrollable`}>
      <table className="rs-table">
        <thead>
          <tr>
            <th scope="col">&nbsp;</th>
            {block.subjects.map((s) => (
              <th key={s} scope="col">
                {s}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((r) => (
            <tr key={r.attribute}>
              <th scope="row">{r.attribute}</th>
              {r.cells.map((cell, i) => {
                const claim = cell ? claimOf(report, cell.claimId) : undefined
                return (
                  <td key={`${r.attribute}-${i}`} className={cell ? '' : 'rs-nodata'}>
                    {cell ? (
                      <>
                        <span>{cell.text}</span>
                        {claim?.kind === 'fact' && claim.quote && <p>{claim.quote}</p>}
                        {claim && claim.support === 'conflicted' && <SupportBadge claim={claim} />}
                      </>
                    ) : (
                      'No sourced data'
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
