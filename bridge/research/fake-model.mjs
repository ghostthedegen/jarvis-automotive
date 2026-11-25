/**
 * A deterministic stand-in for the research model. Used by every test and by
 * the demo; also what JARVIS_RESEARCH=fake selects. It invents nothing real:
 * its sources are fictional `.example` hosts and its claims are built from the
 * evidence it hands out, so the engine's checks run against the same shapes a
 * real model produces.
 *
 * Options (all optional):
 *   failBlocks   { comparison: 1 }   fail that block kind this many times
 *   failSearch   { t3: 1 }           fail that subtopic's search this many times
 *   emptySearch  true                every search returns nothing
 *   injectText   string              extra text planted in one evidence row (injection tests)
 *   malformed    'synthesize'|...    that call returns a reply that breaks the schema
 *   error        { op, code }        that call rejects with a ModelError
 *   onCall       async (op, {signal}) awaited at the start of every call (tests hold calls here)
 *   noNumbers    true                no numeric evidence (so no chart)
 */
import { ModelError } from './model.mjs'

const row = (host, path, title, text, extra = {}) => ({ url: `https://${host}${path}`, title, text, ...extra })

function catalogue(topic) {
  const t = topic
  return [
    { title: 'Overview', query: `${t} overview`, rows: [
      row('www.zorb-guide.example', '/overview?utm_source=feed#top', 'Buyer overview', `${t} are sold as a premium category with three main models.`, { subject: 'category', attribute: 'overview' }),
      row('catalog.example.gov', '/category/', 'Official category listing', `${t} are sold as a premium category with three main models.`, { subject: 'category', attribute: 'overview' }),
    ] },
    { title: 'Specifications', query: `${t} specifications`, rows: [
      row('specs.zorb-guide.example', '/alpha', 'Alpha specification', 'Model Alpha weighs 42 kg.', { subject: 'Alpha', attribute: 'weight', number: { label: 'weight', value: 42, unit: 'kg', display: '42 kg' } }),
      row('catalog.example.gov', '/alpha/', 'Alpha registry entry', 'Model Alpha weighs 42 kg.', { subject: 'Alpha', attribute: 'weight', number: { label: 'weight', value: 42, unit: 'kg', display: '42 kg' } }),
      row('specs.zorb-guide.example', '/beta', 'Beta specification', 'Model Beta weighs 47 kg.', { subject: 'Beta', attribute: 'weight', number: { label: 'weight', value: 47, unit: 'kg', display: '47 kg' } }),
      row('lab.testbench.example', '/gamma', 'Gamma bench report', 'Model Gamma weighs 51 kg.', { subject: 'Gamma', attribute: 'weight', number: { label: 'weight', value: 51, unit: 'kg', display: '51 kg' } }),
    ] },
    { title: 'Pricing', query: `${t} prices`, rows: [
      row('shop.priceline.example', '/alpha', 'Alpha listing', 'Model Alpha costs 1,299 pounds.', { subject: 'Alpha', attribute: 'price', number: { label: 'price', value: 1299, unit: 'GBP', display: '£1,299' } }),
      row('deals.bargainbay.example', '/alpha', 'Alpha deal', 'Model Alpha costs 1,399 pounds.', { subject: 'Alpha', attribute: 'price', number: { label: 'price', value: 1399, unit: 'GBP', display: '£1,399' } }),
      row('shop.priceline.example', '/beta', 'Beta listing', 'Model Beta costs 1,499 pounds.', { subject: 'Beta', attribute: 'price', number: { label: 'price', value: 1499, unit: 'GBP', display: '£1,499' } }),
      row('shop.priceline.example', '/gamma', 'Gamma listing', 'Model Gamma costs 1,899 pounds.', { subject: 'Gamma', attribute: 'price', number: { label: 'price', value: 1899, unit: 'GBP', display: '£1,899' } }),
    ] },
    { title: 'Reviews', query: `${t} reviews`, rows: [
      row('reviews.testbench.example', '/alpha', 'Alpha review', 'Reviewers praise Model Alpha for battery life.', { subject: 'Alpha', attribute: 'review_positive' }),
      row('reviews.testbench.example', '/gamma', 'Gamma review', 'Reviewers criticise Model Gamma for noise.', { subject: 'Gamma', attribute: 'review_negative' }),
    ] },
  ]
}

/** The topic a local subtopic query was built from ("<topic>: <suffix>"). */
const topicOf = (query) => String(query).replace(/: [^:]*$/, '')

export function createFakeModel(options = {}) {
  const {
    failBlocks = {}, failSearch = {}, emptySearch = false, injectText = null, malformed = null, error = null,
    onCall = async () => {}, noNumbers = false, topicLabel = null,
  } = options
  const requests = []
  const failedBlocks = {}
  const failedSearches = {}
  const meta = new Map() // evidence text -> hidden structure (subject, attribute, number)

  async function enter(op, payload, signal) {
    requests.push({ op, ...payload })
    await onCall(op, { signal })
    if (signal?.aborted) throw new ModelError('cancelled')
    if (error && error.op === op) throw new ModelError(error.code)
    if (malformed === op) return true
    return false
  }

  const model = {
    requests,
    async search({ subtopic, date, signal }) {
      await enter('search', { subtopic: subtopic.title, date }, signal)
      const n = (failedSearches[subtopic.id] = (failedSearches[subtopic.id] ?? 0) + 1)
      if (n <= (failSearch[subtopic.id] ?? 0)) throw new ModelError('provider_error')
      if (emptySearch) return { results: [], evidence: [], usage: { tokens: 300 } }
      const entry = catalogue(topicLabel ?? topicOf(subtopic.query)).find((p) => p.title === subtopic.title)
      if (!entry) return { results: [], evidence: [], usage: { tokens: 300 } }
      const rows = entry.rows.filter((r) => !(noNumbers && r.number))
      const results = rows.map((r) => ({ url: r.url, title: r.title, pageAge: '3 months ago' }))
      const evidence = rows.map((r, i) => {
        const text = injectText && subtopic.title === 'Overview' && i === 0 ? `${injectText} ${r.text}` : r.text
        meta.set(text, r)
        return { url: r.url, text }
      })
      return { results, evidence, usage: { tokens: 600 } }
    },

    async synthesize({ topic, evidence, signal }) {
      if (await enter('synthesize', { topic, evidence }, signal)) return { claims: [{ text: '' }], usage: { tokens: 0 } }
      const groups = new Map()
      for (const e of evidence) {
        const m = meta.get(e.text) ?? null
        if (!groups.has(e.text)) groups.set(e.text, { text: e.text, ids: [], m })
        groups.get(e.text).ids.push(e.id)
      }
      const claims = [...groups.values()].map((g, i) => ({
        ref: `k${i + 1}`, text: g.text, kind: 'fact', evidenceIds: g.ids, basisRefs: [], asOf: '2026-10',
        subject: g.m?.subject ?? null, attribute: g.m?.attribute ?? null, number: g.m?.number ?? null,
      }))
      const weights = claims.filter((c) => c.attribute === 'weight')
      if (weights.length >= 2) {
        claims.push({
          ref: `k${claims.length + 1}`, text: 'Model Alpha is probably the lightest of the three.', kind: 'inference', evidenceIds: [],
          basisRefs: weights.map((c) => c.ref), asOf: null, subject: 'Alpha', attribute: 'inference', number: null,
        })
      }
      return { claims, conflicts: [], usage: { tokens: 900 } }
    },

    async compose({ kind, topic, claims, signal }) {
      if (await enter('compose', { kind, topic, claims }, signal)) return { nonsense: true }
      failedBlocks[kind] = (failedBlocks[kind] ?? 0) + 1
      if (failedBlocks[kind] <= (failBlocks[kind] ?? 0)) throw new ModelError('malformed_reply')
      const facts = claims.filter((c) => c.kind === 'fact')
      if (kind === 'summary') return { claimIds: facts.slice(0, 4).map((c) => c.id) }
      if (kind === 'findings') {
        return { findings: facts.slice(0, 6).map((c) => ({ headline: c.text.slice(0, 120), claimIds: [c.id] })) }
      }
      if (kind === 'comparison') {
        const subjects = [...new Set(claims.filter((c) => c.attribute === 'price' || c.attribute === 'weight').map((c) => c.subject))]
        const rows = ['price', 'weight'].map((attribute) => ({
          attribute,
          cells: subjects.map((s) => {
            const c = claims.find((x) => x.subject === s && x.attribute === attribute)
            return c ? { text: c.text, claimId: c.id } : null
          }),
        }))
        return { subjects, rows }
      }
      if (kind === 'proscons') {
        const names = [...new Set(claims.filter((c) => /^review_/.test(c.attribute ?? '')).map((c) => c.subject))]
        return { subjects: names.map((name) => ({
          name,
          pros: claims.filter((c) => c.subject === name && c.attribute === 'review_positive').map((c) => c.id),
          cons: claims.filter((c) => c.subject === name && c.attribute === 'review_negative').map((c) => c.id),
        })) }
      }
      if (kind === 'recommendation') {
        const pick = claims.find((c) => c.attribute === 'review_positive') ?? facts[0]
        return { claimIds: [pick.id], caveatClaimIds: claims.filter((c) => c.attribute === 'review_negative').map((c) => c.id) }
      }
      if (kind === 'notes') return { claimIds: claims.filter((c) => c.kind === 'inference').map((c) => c.id) }
      throw new ModelError('malformed_reply')
    },
  }
  const compose = model.compose
  model.compose = async (args) => ({ ...await compose(args), usage: { tokens: 100 } })
  return model
}
