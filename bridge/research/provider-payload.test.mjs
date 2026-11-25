import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rig } from './testkit.mjs'
import { researchAvailability } from './index.mjs'
import { localSubtopics, SUBTOPIC_TEMPLATES } from './subtopics.mjs'
import {
  createAnthropicModel, buildSearchRequest, buildSynthRequest, buildComposeRequest, RESEARCH_MODEL, SEARCH_TOOL_TYPE,
} from './anthropic-model.mjs'
import { COMPOSE_SYSTEM, SEARCH_SYSTEM, SYNTH_SYSTEM } from './prompts.mjs'

const TOPIC = 'Zorblax-9 hover-bikes'
const DATE = '2026-11-24'
const dataOf = (body) => JSON.parse(/```json\n([\s\S]*)\n```/.exec(body.messages[0].content)[1])

/** A stub Anthropic client that records every request body and answers like the API would. */
function recordingClient() {
  const bodies = []
  const returned = [] // evidence the search tool itself handed back
  const create = async (params) => {
    bodies.push(JSON.parse(JSON.stringify(params)))
    const usage = { input_tokens: 1, output_tokens: 1 }
    if (params.tools) {
      const n = bodies.filter((b) => b.tools).length
      const url = `https://src${n}.testbench.example/page`
      const text = `Model Alpha number ${n} weighs ${40 + n} kg.`
      returned.push(text)
      return { usage, content: [
        { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url, title: `Page ${n}`, page_age: '1 day' }] },
        { type: 'text', text: 'note', citations: [{ type: 'web_search_result_location', url, cited_text: text }] },
      ] }
    }
    const data = dataOf(params)
    if (params.system === SYNTH_SYSTEM) {
      const claims = data.evidence.map((e, i) => ({ ref: `k${i + 1}`, text: e.text, kind: 'fact', evidenceIds: [e.id], basisRefs: [], asOf: null, subject: 'Alpha', attribute: 'weight', number: null }))
      return { usage, content: [{ type: 'text', text: JSON.stringify({ claims, conflicts: [] }) }] }
    }
    return { usage, content: [{ type: 'text', text: JSON.stringify({ claimIds: (data.claims ?? []).slice(0, 2).map((c) => c.id) }) }] }
  }
  return { bodies, returned, messages: { create } }
}

test('every provider request is exactly what the per-call builders produce, and holds only allowed data', async () => {
  const client = recordingClient()
  const model = createAnthropicModel({ client, env: {} })
  const r = rig({ model })
  await r.run(`  ${TOPIC}  `)
  const { bodies, returned } = client
  assert.ok(bodies.length >= 6)
  const subs = localSubtopics(TOPIC)
  const searches = bodies.filter((b) => b.tools)
  assert.equal(searches.length, subs.length)
  searches.forEach((b, i) => assert.deepEqual(b, buildSearchRequest({ model: RESEARCH_MODEL, subtopic: subs[i], date: dataOf(b).date, maxUses: 1 })))
  for (const b of bodies) {
    assert.equal(b.model, RESEARCH_MODEL)
    assert.deepEqual(Object.keys(b).sort(), (b.tools ? ['max_tokens', 'messages', 'model', 'system', 'tools'] : ['max_tokens', 'messages', 'model', 'system']))
    assert.ok([SEARCH_SYSTEM, SYNTH_SYSTEM, COMPOSE_SYSTEM].includes(b.system))
    assert.equal(b.messages.length, 1)
    const d = dataOf(b)
    if (b.system === SEARCH_SYSTEM) {
      assert.deepEqual(Object.keys(d).sort(), ['date', 'query', 'subtopic'])
      assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/)
      assert.ok(subs.some((s) => s.title === d.subtopic && s.query === d.query))
      assert.deepEqual(b.tools, [{ type: SEARCH_TOOL_TYPE, name: 'web_search', max_uses: 1 }])
    } else if (b.system === SYNTH_SYSTEM) {
      assert.deepEqual(Object.keys(d).sort(), ['evidence', 'topic'])
      assert.equal(d.topic, TOPIC)
      assert.deepEqual(b, buildSynthRequest({ model: RESEARCH_MODEL, topic: TOPIC, evidence: d.evidence }))
      for (const e of d.evidence) {
        assert.deepEqual(Object.keys(e).sort(), ['id', 'text'])
        assert.ok(returned.includes(e.text), 'evidence is text the search tool returned')
      }
    } else {
      assert.deepEqual(Object.keys(d).sort(), ['claims', 'section', 'topic'])
      assert.equal(d.topic, TOPIC)
      assert.ok(['summary', 'findings', 'comparison', 'proscons', 'recommendation', 'notes'].includes(d.section))
      for (const c of d.claims) {
        assert.deepEqual(Object.keys(c).sort(), ['evidence', 'id'])
        assert.match(c.id, /^c[1-9][0-9]*$/)
        for (const text of c.evidence) assert.ok(returned.includes(text))
      }
      assert.deepEqual(b, buildComposeRequest({ model: RESEARCH_MODEL, kind: d.section, topic: TOPIC, claims: d.claims }))
    }
  }
})

test('the builders take nothing but fixed text, the topic, the date, a local subtopic and returned evidence', () => {
  const sub = { id: 't1', title: 'Overview', query: `${TOPIC}: overview`, extra: 'CUSTOMER Mr Patel AB12 CDE' }
  const s = buildSearchRequest({ model: RESEARCH_MODEL, subtopic: sub, date: DATE, customer: 'Mr Patel' })
  assert.ok(!JSON.stringify(s).includes('Patel'))
  const y = buildSynthRequest({ model: RESEARCH_MODEL, topic: TOPIC, evidence: [{ id: 'e1', text: 'x' }], garage: 'vehicle AB12 CDE' })
  const c = buildComposeRequest({ model: RESEARCH_MODEL, kind: 'summary', topic: TOPIC, claims: [{ id: 'c1' }], voice: 'hey jarvis' })
  assert.ok(!JSON.stringify([y, c]).match(/AB12|jarvis|vehicle/))
})

test('anthropic-model.mjs reaches the provider through one place, with a builder result', () => {
  const src = readFileSync(fileURLToPath(new URL('./anthropic-model.mjs', import.meta.url)), 'utf8')
  assert.equal([...src.matchAll(/messages\.create\(/g)].length, 1)
  assert.ok(!/PLANNER|PLAN_SYSTEM|plan\(/.test(src))
})

test('local subtopics: fixed templates, pure, capped, no model involved', () => {
  assert.deepEqual(localSubtopics(TOPIC), localSubtopics(TOPIC))
  assert.equal(localSubtopics(TOPIC).length, SUBTOPIC_TEMPLATES.length)
  assert.deepEqual(localSubtopics(TOPIC).map((s) => s.id), ['t1', 't2', 't3', 't4'])
  assert.ok(localSubtopics(TOPIC).every((s) => s.query.startsWith(`${TOPIC}: `)))
  assert.deepEqual(localSubtopics(TOPIC, 2).map((s) => s.id), ['t1', 't2'])
  assert.equal(localSubtopics(TOPIC, 0).length, 0)
  assert.equal(localSubtopics(TOPIC, 99).length, SUBTOPIC_TEMPLATES.length)
  assert.ok(localSubtopics('x'.repeat(500)).every((s) => s.query.length <= 200))
})

test('the engine makes no planning call: the first model call is a search for a local subtopic', async () => {
  const r = rig()
  await r.run(TOPIC)
  assert.equal(r.fake.plan, undefined)
  assert.equal(r.fake.requests[0].op, 'search')
  assert.equal(r.fake.requests[0].subtopic, 'Overview')
})

test('a disallowed JARVIS_RESEARCH_MODEL makes research unavailable with a fixed config code', () => {
  const provider = { name: 'anthropic', ready: true, client: {}, credentialKind: 'apiKey' }
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: '1', JARVIS_RESEARCH_MODEL: 'claude-opus-5' }, provider }), { ok: false, code: 'bad_config' })
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: '1', JARVIS_RESEARCH_MODEL: 'claude-sonnet-5-5' }, provider }), { ok: true, mode: 'real' })
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: '1' }, provider }), { ok: true, mode: 'real' })
  const r = rig({ env: { JARVIS_RESEARCH: '1', JARVIS_RESEARCH_MODEL: 'claude-opus-5' }, provider, model: null })
  r.send({ type: 'research.create', reqId: 'r1', topic: TOPIC })
  assert.equal(r.last('research.rejected').code, 'bad_config')
})


test('unrelated process data never enters any provider request', async () => {
  const sentinels = ['CUSTOMER_ZZ_PATEL', 'VIN_WVWZZZ12345678901', 'REG_AB12CDE', 'TRANSCRIPT_PRIVATE_WORDS', '/private/customer/record.txt']
  process.env.RESEARCH_PRIVATE_FIXTURE = sentinels.join(' ')
  try {
    const client = recordingClient()
    const r = rig({ model: createAnthropicModel({ client, env: {} }) })
    await r.run(TOPIC)
    assert.ok(client.bodies.some((b) => b.system === COMPOSE_SYSTEM))
    for (const secret of sentinels) assert.ok(!JSON.stringify(client.bodies).includes(secret))
  } finally { delete process.env.RESEARCH_PRIVATE_FIXTURE }
})
