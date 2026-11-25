import { speakable } from '../answer'
import type { WalkStep } from '../assistant/walkthrough'
import type { Block, ResearchReport } from './types'

/**
 * "Walk me through it": one stop per panel that is ready, in the order the
 * panels are laid out. The text is the report's own: panel title, then its
 * claims or figures verbatim. Nothing is written for the walk; a panel with
 * nothing sourced to say is not a stop.
 */

const claimTexts = (report: ResearchReport, ids: string[]): string[] =>
  ids.map((id) => report.claims.find((c) => c.id === id)?.text).filter((t): t is string => !!t)

function bodyOf(report: ResearchReport, b: Block): string[] {
  switch (b.kind) {
    case 'summary':
    case 'notes':
      return claimTexts(report, b.claimIds)
    case 'findings':
      return b.findings.flatMap((f) => claimTexts(report, f.claimIds.slice(0, 1)))
    case 'recommendation':
      return [...claimTexts(report, b.claimIds), ...claimTexts(report, b.caveatClaimIds).map((t) => `Caveat: ${t}`)]
    case 'proscons':
      return b.subjects.flatMap((s) => [...claimTexts(report, s.pros).map((t) => `${s.name}, good: ${t}`), ...claimTexts(report, s.cons).map((t) => `${s.name}, not so good: ${t}`)])
    case 'comparison':
      return b.rows.flatMap((r) => r.cells.map((c) => c?.text ?? '').filter(Boolean).map((t) => `${r.attribute}: ${t}`))
    case 'numbers':
      return b.numberIds.map((id) => report.numbers.find((x) => x.id === id)).filter((x) => !!x).map((x) => `${x!.subject ? `${x!.subject} ` : ''}${x!.label}: ${x!.display}`)
    case 'chart':
      return b.series.flatMap((s) => s.points.map((p) => `${p.x}: ${report.numbers.find((x) => x.id === p.numberId)?.display ?? ''}`))
    case 'limitations':
      return b.items.map((i) => i.text)
    case 'media':
      return []
  }
}

export function researchWalkSteps(report: ResearchReport): WalkStep[] {
  const out: WalkStep[] = []
  for (const b of report.blocks) {
    if (b.status !== 'ready') continue
    const body = bodyOf(report, b).filter(Boolean)
    if (!body.length) continue
    out.push({ blockId: b.id, item: null, text: speakable(`${b.title}. ${body.join(' ')}`) })
  }
  return out
}
