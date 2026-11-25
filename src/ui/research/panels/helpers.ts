import type { Claim, ResearchReport } from '../../../lib/research/types'

export const SUPPORT_LABEL: Record<Claim['support'], string> = {
  corroborated: 'Corroborated',
  single_source: 'Single source',
  conflicted: 'Sources disagree',
}

export const claimOf = (report: ResearchReport, id: string): Claim | undefined => report.claims.find((c) => c.id === id)
