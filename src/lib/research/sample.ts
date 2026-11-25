import type { Block, Claim, ResearchReport, Source } from './types'

/**
 * A fictional finished report ("Zorblax-9 hover-bikes" do not exist), shaped
 * exactly like the bridge's. For tests and the static demo only: nothing in
 * the app imports it.
 */

const src = (n: number, host: string, title: string, tier: Source['tier'] = 'unclassified'): Source => ({
  id: `s${n}`, url: `https://${host}/zorblax-9`, title, publisher: host, host, accessedAt: '2026-11-24T10:00:00.000Z', pageAge: '2 months ago', tier,
})

const fact = (n: number, text: string, sourceIds: string[], support: Claim['support'] = 'single_source'): Claim => ({
  id: `c${n}`, text, kind: 'fact', sourceIds, basisClaimIds: [], support, asOf: '2026-10', quote: text.slice(0, 120),
})

const base = (n: number, kind: Block['kind'], title: string) => ({ id: `b${n}`, kind, title, status: 'ready' as const, error: null, retryable: false, skipReason: null })

export type SampleOptions = {
  /** The comparison panel failed and can be retried. */
  failedComparison?: boolean
  /** Fewer panels and sources, so the short answer is chosen. */
  small?: boolean
}

export function sampleReport({ failedComparison = false, small = false }: SampleOptions = {}): ResearchReport {
  const sources = [
    src(1, 'zorb-guide.example', 'Zorblax-9 buyer’s guide'),
    src(2, 'register.example.gov', 'Official hover-bike register', 'primary'),
    src(3, 'testbench.example', 'Testbench Zorblax-9 report'),
    src(4, 'priceline.example', 'Priceline listing for the Zorblax-9'),
    src(5, 'bargainbay.example', 'Bargain Bay Zorblax-9 deal'),
  ]
  const claims: Claim[] = [
    fact(1, 'The Zorblax-9 is sold as a premium hover-bike with three trim levels.', [1, 2].map((n) => `s${n}`), 'corroborated'),
    fact(2, 'The Zorblax-9 Alpha weighs 42 kg.', ['s1', 's2'], 'corroborated'),
    fact(3, 'The Zorblax-9 Beta weighs 47 kg.', ['s1']),
    fact(4, 'The Zorblax-9 Gamma weighs 51 kg.', ['s3']),
    fact(5, 'The Zorblax-9 Alpha costs 1,299 pounds.', ['s4'], 'conflicted'),
    fact(6, 'The Zorblax-9 Alpha costs 1,399 pounds.', ['s5'], 'conflicted'),
    fact(7, 'The Zorblax-9 Beta costs 1,499 pounds.', ['s4']),
    fact(8, 'The Zorblax-9 Gamma costs 1,899 pounds.', ['s4']),
    fact(9, 'Reviewers praise the Zorblax-9 Alpha for battery life.', ['s3']),
    fact(10, 'Reviewers criticise the Zorblax-9 Gamma for noise.', ['s3']),
    { id: 'c11', text: 'The Alpha is probably the lightest of the three.', kind: 'inference', sourceIds: [], basisClaimIds: ['c2', 'c3', 'c4'], support: 'corroborated', asOf: null, quote: null },
  ]
  const numbers = [
    { id: 'n1', label: 'price', subject: 'Alpha', value: 1299, unit: 'GBP', display: '£1,299', claimId: 'c5', asOf: '2026-10' },
    { id: 'n2', label: 'price', subject: 'Beta', value: 1499, unit: 'GBP', display: '£1,499', claimId: 'c7', asOf: '2026-10' },
    { id: 'n3', label: 'price', subject: 'Gamma', value: 1899, unit: 'GBP', display: '£1,899', claimId: 'c8', asOf: '2026-10' },
    { id: 'n4', label: 'weight', subject: 'Alpha', value: 42, unit: 'kg', display: '42 kg', claimId: 'c2', asOf: '2026-10' },
  ]
  const blocks: Block[] = [
    { ...base(1, 'summary', 'Summary'), kind: 'summary', claimIds: ['c1', 'c2', 'c9'] },
    {
      ...base(2, 'findings', 'Key findings'), kind: 'findings',
      findings: [
        { id: 'f1', headline: 'Three trim levels, one premium range', claimIds: ['c1'] },
        { id: 'f2', headline: 'Alpha is the lightest at 42 kg', claimIds: ['c2'] },
        { id: 'f3', headline: 'Prices run from £1,299 to £1,899', claimIds: ['c5'] },
        { id: 'f4', headline: 'Gamma draws noise complaints', claimIds: ['c10'] },
      ],
    },
    failedComparison
      ? { ...base(3, 'comparison', 'Comparison'), kind: 'comparison', status: 'failed', error: 'malformed_reply', retryable: true, subjects: [], rows: [] }
      : {
          ...base(3, 'comparison', 'Comparison'), kind: 'comparison', subjects: ['Alpha', 'Beta', 'Gamma'],
          rows: [
            { attribute: 'price', cells: [{ text: '£1,299', claimId: 'c5' }, { text: '£1,499', claimId: 'c7' }, { text: '£1,899', claimId: 'c8' }] },
            { attribute: 'weight', cells: [{ text: '42 kg', claimId: 'c2' }, { text: '47 kg', claimId: 'c3' }, { text: '51 kg', claimId: 'c4' }] },
            { attribute: 'range', cells: [null, null, null] },
          ],
        },
    { ...base(4, 'numbers', 'Numbers'), kind: 'numbers', numberIds: ['n1', 'n2', 'n3', 'n4'] },
    {
      ...base(5, 'chart', 'Price by model'), kind: 'chart', chartKind: 'bar', unit: 'GBP',
      series: [{ label: 'price', points: [{ x: 'Alpha', y: 1299, numberId: 'n1' }, { x: 'Beta', y: 1499, numberId: 'n2' }, { x: 'Gamma', y: 1899, numberId: 'n3' }] }],
    },
    { ...base(6, 'proscons', 'Pros and cons'), kind: 'proscons', subjects: [{ name: 'Alpha', pros: ['c9'], cons: [] }, { name: 'Gamma', pros: [], cons: ['c10'] }] },
    { ...base(7, 'recommendation', 'Recommendation'), kind: 'recommendation', claimIds: ['c9'], caveatClaimIds: ['c10'] },
    { ...base(8, 'notes', 'Notes and inferences'), kind: 'notes', claimIds: ['c11'] },
    { ...base(9, 'media', 'Sources at a glance'), kind: 'media', items: sources.slice(0, 4).map((s) => ({ sourceId: s.id, caption: s.title })) },
    { ...base(10, 'limitations', 'Limitations'), kind: 'limitations', items: [{ code: 'claim_dropped', text: '1 statement could not be checked against the sources and was left out.' }] },
  ]
  const report: ResearchReport = {
    schema: 1, jobId: 'job-zorblax-0001', title: 'Research: Zorblax-9 hover-bikes', topic: 'Zorblax-9 hover-bikes',
    createdAt: '2026-11-24T10:00:00.000Z', finishedAt: '2026-11-24T10:02:30.000Z', degraded: failedComparison,
    sources, claims, conflicts: [{ id: 'x1', subject: 'Alpha', claimIds: ['c5', 'c6'], note: 'Sources give different values for price of Alpha.', resolution: 'unresolved', preferredClaimId: null }],
    numbers, blocks,
    subtopics: [
      { id: 't1', title: 'Overview', status: 'ready', sourceCount: 2 }, { id: 't2', title: 'Specifications', status: 'ready', sourceCount: 3 },
      { id: 't3', title: 'Pricing', status: 'ready', sourceCount: 2 }, { id: 't4', title: 'Reviews', status: 'ready', sourceCount: 1 },
    ],
  }
  return small ? shrink(report) : report
}

/** Two sources, two findings, two panels: too little for the workspace. */
function shrink(r: ResearchReport): ResearchReport {
  const keep = new Set(['s1', 's3'])
  const claims = r.claims.filter((c) => c.id === 'c1' || c.id === 'c9').map((c) => ({ ...c, sourceIds: c.sourceIds.filter((s) => keep.has(s)), support: 'single_source' as const }))
  const ids = new Set(claims.map((c) => c.id))
  const blocks: Block[] = r.blocks.map((b) => {
    if (b.kind === 'summary') return { ...b, claimIds: ['c1', 'c9'] }
    if (b.kind === 'findings') return { ...b, findings: b.findings.filter((f) => f.claimIds.every((c) => ids.has(c))) }
    return { ...b, status: 'skipped', skipReason: 'too little evidence' } as Block
  })
  return { ...r, sources: r.sources.filter((s) => keep.has(s.id)), claims, conflicts: [], numbers: [], blocks }
}
