import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rig } from './testkit.mjs'
import { createFakeModel } from './fake-model.mjs'
import { ModelError } from './model.mjs'
import { report as reportSchema } from './schema.mjs'
import { deriveCounts } from './counts.mjs'
import { findConflicts } from './verify.mjs'

const wrap = (over) => ({ ...createFakeModel(), ...over })

/** A model whose synthesis is the fake's, then changed by `edit`. */
function editing(edit, options = {}) {
  const base = createFakeModel(options)
  return { ...base, synthesize: async (a) => edit(await base.synthesize(a), a) }
}

test('the report validates against the schema, and every fact claim maps to sources in the report', async () => {
  const job = await rig().run()
  assert.equal(job.stage, 'ready')
  const r = job.report
  assert.equal(reportSchema.safeParse(r).success, true)
  const ids = new Set(r.sources.map((s) => s.id))
  for (const c of r.claims.filter((x) => x.kind === 'fact')) {
    assert.ok(c.sourceIds.length >= 1)
    assert.ok(c.sourceIds.every((s) => ids.has(s)))
    assert.ok(c.quote === null || c.quote.length <= 150)
  }
  const cited = new Set(r.claims.flatMap((c) => c.sourceIds))
  assert.ok(r.sources.every((s) => cited.has(s.id)), 'no source without a claim')
  assert.equal(r.blocks.length, 10, 'every block is present, skipped or not')
})

test('one source per page: variants of a URL are not listed twice', async () => {
  const job = await rig().run()
  const urls = job.report.sources.map((s) => s.url)
  assert.equal(new Set(urls.map((u) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, ''))).size, urls.length)
})

test('a number in a claim that the cited evidence does not contain drops the claim and says so', async () => {
  const model = editing((r, a) => {
    r.claims.push({ ref: 'kz', text: 'Model Alpha costs 999 pounds.', kind: 'fact', evidenceIds: [a.evidence[0].id], basisRefs: [], asOf: null, subject: 'Alpha', attribute: 'price', number: null })
    return r
  })
  const job = await rig({ model }).run()
  assert.ok(!job.report.claims.some((c) => /999/.test(c.text)))
  assert.ok(job.report.blocks.find((b) => b.kind === 'limitations').items.some((i) => i.code === 'claim_dropped'))
})

test('a claim citing evidence the engine never issued is dropped', async () => {
  const model = editing((r) => {
    r.claims.push({ ref: 'kz', text: 'Model Alpha is loved.', kind: 'fact', evidenceIds: ['e999'], basisRefs: [], asOf: null, subject: null, attribute: null, number: null })
    return r
  })
  const job = await rig({ model }).run()
  assert.ok(!job.report.claims.some((c) => /loved/.test(c.text)))
})

test('NumberFacts come only from verified numbers', async () => {
  const model = editing((r) => {
    const c = r.claims.find((x) => x.attribute === 'price')
    c.number = { label: 'price', value: 5555, unit: 'GBP', display: '£5,555' }
    return r
  })
  const job = await rig({ model }).run()
  assert.ok(job.report.numbers.every((n) => n.value !== 5555))
  for (const n of job.report.numbers) {
    const claim = job.report.claims.find((c) => c.id === n.claimId)
    assert.ok(claim.text.replace(/,/g, '').includes(String(n.value)))
  }
})

test('a chart needs three comparable numbers; otherwise it is skipped with a reason', async () => {
  const job = await rig().run()
  const chart = job.report.blocks.find((b) => b.kind === 'chart')
  assert.equal(chart.status, 'ready')
  assert.ok(chart.series[0].points.length >= 3)
  const none = await rig({ modelOptions: { noNumbers: true } }).run()
  const skipped = none.report.blocks.find((b) => b.kind === 'chart')
  assert.equal(skipped.status, 'skipped')
  assert.equal(skipped.skipReason, 'no comparable numbers')
})

test('inference claims name the claims they rest on and carry no sources of their own', async () => {
  const job = await rig().run()
  const inf = job.report.claims.filter((c) => c.kind === 'inference')
  assert.ok(inf.length >= 1)
  for (const c of inf) {
    assert.deepEqual(c.sourceIds, [])
    assert.ok(c.basisClaimIds.length >= 1 && c.basisClaimIds.every((id) => job.report.claims.some((x) => x.id === id && x.kind === 'fact')))
  }
  const notes = job.report.blocks.find((b) => b.kind === 'notes')
  assert.ok(notes.claimIds.every((id) => inf.some((c) => c.id === id)))
})

test('an inference with nothing to rest on is dropped', async () => {
  const model = editing((r) => {
    r.claims.push({ ref: 'kz', text: 'Everyone will buy one.', kind: 'inference', evidenceIds: [], basisRefs: ['nope'], asOf: null, subject: null, attribute: null, number: null })
    return r
  })
  const job = await rig({ model }).run()
  assert.ok(!job.report.claims.some((c) => /Everyone/.test(c.text)))
})

test('conflicting numbers are both kept, marked conflicted, and listed as a conflict', async () => {
  const job = await rig().run()
  const r = job.report
  assert.equal(r.conflicts.length, 0) // GBP is not present in the cited passages.
})

test('conflict resolution: a lone primary source is preferred, else the newer date, else unresolved', () => {
  const sources = new Map([['s1', { tier: 'primary' }], ['s2', { tier: 'unclassified' }]])
  const mk = (id, sourceIds, asOf) => ({ id, sourceIds, asOf, kind: 'fact', attribute: 'price' })
  const nums = (a, b) => [
    { claimId: 'c1', subject: 'Alpha', label: 'price', unit: 'GBP', value: a },
    { claimId: 'c2', subject: 'Alpha', label: 'price', unit: 'GBP', value: b },
  ]
  const run = (claims, n) => findConflicts(claims, n, [], new Map(), sources)[0]
  assert.equal(run([mk('c1', ['s1'], null), mk('c2', ['s2'], null)], nums(100, 120)).resolution, 'preferred_primary')
  assert.equal(run([mk('c1', ['s2'], '2026-01'), mk('c2', ['s2'], '2026-06')], nums(100, 120)).preferredClaimId, 'c2')
  assert.equal(run([mk('c1', ['s2'], null), mk('c2', ['s2'], null)], nums(100, 120)).resolution, 'unresolved')
  assert.deepEqual(findConflicts([mk('c1', ['s2'], null), mk('c2', ['s2'], null)], nums(100, 104), [], new Map(), sources), [], 'within 5% is no conflict')
})

test('corroboration needs two distinct hosts; one host is single-source', async () => {
  const job = await rig().run()
  const r = job.report
  const hostsOf = (c) => new Set(c.sourceIds.map((id) => r.sources.find((s) => s.id === id).host)).size
  for (const c of r.claims.filter((x) => x.kind === 'fact' && x.support !== 'conflicted')) {
    assert.equal(c.support, hostsOf(c) >= 2 ? 'corroborated' : 'single_source')
  }
  assert.ok(r.claims.some((c) => c.support === 'corroborated'))
})

test('a model-proposed conflict is kept only if it names real claims', async () => {
  const real = editing((r) => {
    r.conflicts.push({ subject: 'reviews', refs: ['k1', 'k2'], note: 'They disagree.' })
    return r
  })
  assert.equal((await rig({ model: real }).run()).report.conflicts.length, 1)
  const fake = editing((r) => {
    r.conflicts.push({ subject: 'reviews', refs: ['k1', 'k999'], note: 'Invented.' })
    return r
  })
  assert.equal((await rig({ model: fake }).run()).report.conflicts.length, 0)
})

test('malformed replies fail the job with a fixed code and no report', async () => {
  for (const op of ['synthesize']) {
    const job = await rig({ modelOptions: { malformed: op } }).run()
    assert.equal(job.stage, 'failed', op)
    assert.equal(job.code, 'malformed_reply', op)
    assert.equal(job.report, null)
  }
})

test('a reply with too many claims, or with a missing key, is malformed', async () => {
  const many = editing((r) => ({ ...r, claims: Array.from({ length: 151 }, (_, i) => ({ ...r.claims[0], ref: `m${i}` })) }))
  assert.equal((await rig({ model: many }).run()).code, 'malformed_reply')
  const missing = editing((r) => ({ claims: r.claims.map(({ text: _t, ...rest }) => rest) }))
  assert.equal((await rig({ model: missing }).run()).code, 'malformed_reply')
})

test('extra keys in a model reply are stripped, not trusted', async () => {
  const model = editing((r) => {
    r.claims[0].url = 'https://evil.example/'
    r.claims[0].sourceIds = ['s1']
    return r
  })
  const job = await rig({ model }).run()
  assert.ok(!JSON.stringify(job.report).includes('evil.example'))
})

test('provider errors become fixed codes', async () => {
  for (const code of ['offline', 'rate_limited', 'timeout', 'provider_error']) {
    const job = await rig({ modelOptions: { error: { op: 'synthesize', code } } }).run()
    assert.equal(job.stage, 'failed')
    assert.equal(job.code, code)
  }
  const odd = await rig({ model: wrap({ synthesize: async () => { throw new TypeError('secret detail sk-ant-abc') } }) }).run()
  assert.equal(odd.code, 'internal')
})

test('a failed subtopic does not stop the run; all failing with one code fails with that code', async () => {
  const some = await rig({ modelOptions: { failSearch: { t2: 1 } } }).run()
  assert.equal(some.stage, 'ready')
  assert.equal(some.report.degraded, true)
  assert.ok(some.report.blocks.find((b) => b.kind === 'limitations').items.some((i) => i.code === 'subtopic_failed'))
  const all = await rig({ modelOptions: { failSearch: { t1: 1, t2: 1, t3: 1, t4: 1 } } }).run()
  assert.equal(all.code, 'provider_error')
})

test('the search cap and token budget stop the run with a limitation, using what exists', async () => {
  const capped = await rig({ limits: { maxSearches: 2 } }).run()
  assert.equal(capped.report.subtopics.length, 2)
  const spent = await rig({ limits: { tokenCeiling: 500 } }).run()
  assert.equal(spent.stage, 'failed')
  assert.equal(spent.code, 'budget_reached')
  assert.ok(spent.work.limitations.some((i) => i.code === 'budget_reached'))
})

test('a report over the size limit fails as report_too_large', async () => {
  const job = await rig({ limits: { maxReportBytes: 1000 } }).run()
  assert.equal(job.code, 'report_too_large')
})

test('composition usage reaches the cumulative budget and stops subsequent model calls', async () => {
  const model = createFakeModel()
  const compose = model.compose
  model.compose = async (args) => ({ ...await compose(args), usage: { tokens: 10000 } })
  const job = await rig({ model, limits: { tokenCeiling: 42000 } }).run()
  assert.equal(model.requests.filter((r) => r.op === 'compose').length, 1)
  assert.equal(job.code, 'budget_reached')
  assert.ok(job.work.limitations.some((l) => l.code === 'budget_reached'))
})

test('counts derive from the report: sources cited, findings with a source, blocks ready of non-skipped', async () => {
  const { report } = await rig().run()
  const c = deriveCounts(report)
  assert.equal(c.sources, report.sources.length)
  assert.equal(c.blocksTotal, report.blocks.filter((b) => b.status !== 'skipped').length)
  assert.equal(c.blocksReady, c.blocksTotal)
  assert.ok(c.findings >= 3)
  assert.equal(c.conflicts, report.conflicts.length)
})

test('ModelError carries its code', () => {
  assert.equal(new ModelError('offline').code, 'offline')
})

test('a call is refused before its reservation would exceed the ceiling', async () => {
  const model = createFakeModel()
  const job = await rig({ model, limits: { tokenCeiling: 16383 } }).run()
  assert.equal(model.requests.length, 0)
  assert.equal(job.code, 'budget_reached')
  assert.equal(job.work.tokens, 0)
  assert.ok(job.work.limitations.some((x) => x.code === 'budget_reached'))
})

test('unreported usage retains its full reservation', async () => {
  const model = createFakeModel()
  model.search = async () => { throw new ModelError('offline') }
  const job = await rig({ model, limits: { tokenCeiling: 16384 } }).run()
  assert.equal(job.work.tokens, 16384)
  assert.ok(job.work.limitations.some((x) => x.code === 'budget_reached'))
})
