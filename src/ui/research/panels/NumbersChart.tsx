/** @jsxRuntime automatic @jsxImportSource react */
import { SourceChips, type PanelProps } from './shared'
import { claimOf } from './helpers'
import type { ChartBlock, NumbersBlock, NumberFact } from '../../../lib/research/types'

export function NumbersPanel({ block, report }: PanelProps<NumbersBlock>) {
  const facts = block.numberIds.map((id) => report.numbers.find((n) => n.id === id)).filter((n): n is NumberFact => !!n)
  return (
    <ul className="rs-numbers">
      {facts.map((n) => {
        const claim = claimOf(report, n.claimId)
        return (
          <li key={n.id} className="rs-number">
            <span className="rs-number-label">{n.subject ? `${n.subject} · ${n.label}` : n.label}</span>
            <strong className="rs-number-value">{n.display}</strong>
            {claim?.kind === 'fact' && claim.quote && <p>{claim.quote}</p>}
            {n.asOf && <span className="rs-asof">as of {n.asOf}</span>}
            {claim && <SourceChips claim={claim} report={report} />}
          </li>
        )
      })}
    </ul>
  )
}

const W = 480
const H = 230
const PAD = { l: 14, r: 14, t: 18, b: 44 }

/** Inline SVG: bars (or a line) drawn from verified numbers only, with each value written out. */
export function ChartPanel({ block, report }: PanelProps<ChartBlock>) {
  const series = block.series[0]
  if (!series) return null
  const shown = (id: string, y: number) => report.numbers.find((n) => n.id === id)?.display ?? String(y)
  const max = Math.max(...series.points.map((p) => p.y), 0)
  const min = Math.min(...series.points.map((p) => p.y), 0)
  const span = max - min || 1
  const slot = (W - PAD.l - PAD.r) / series.points.length
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * ((max - v) / span)
  const summary = `${block.title}: ${series.points.map((p) => `${p.x} ${shown(p.numberId, p.y)}`).join(', ')}`
  return (
    <figure className="rs-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} preserveAspectRatio="xMidYMid meet">
        <line className="rs-axis" x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} />
        {block.chartKind === 'line' ? (
          <polyline className="rs-line" fill="none" points={series.points.map((p, i) => `${PAD.l + slot * (i + 0.5)},${y(p.y)}`).join(' ')} />
        ) : null}
        {series.points.map((p, i) => {
          const cx = PAD.l + slot * (i + 0.5)
          const w = Math.min(64, slot * 0.6)
          return (
            <g key={p.numberId}>
              {block.chartKind === 'bar' ? <rect className="rs-bar" x={cx - w / 2} y={Math.min(y(p.y), y(0))} width={w} height={Math.max(1, Math.abs(y(0) - y(p.y)))} rx="2" /> : <circle className="rs-dot" cx={cx} cy={y(p.y)} r="4" />}
              <text className="rs-chart-value" x={cx} y={y(p.y) - 6} textAnchor="middle">
                {shown(p.numberId, p.y)}
              </text>
              <text className="rs-chart-label" x={cx} y={H - 22} textAnchor="middle">
                {p.x}
              </text>
            </g>
          )
        })}
      </svg>
      <figcaption>
        {series.label} ({block.unit}). Every bar is a figure a source states.
      </figcaption>
    </figure>
  )
}
