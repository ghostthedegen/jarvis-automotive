import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAnthropicModel, jsonFrom, mapError, readSearch, RESEARCH_MODEL, MODEL_ALLOWLIST } from './anthropic-model.mjs'
import { ModelError } from './model.mjs'

const reply = (text) => ({ content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 20 } })

test('research uses the one pinned Sonnet model for every call; there is no planner and no fallback', async () => {
  const seen = []
  const client = { messages: { create: async (p) => (seen.push(p.model), reply('{"claims":[],"conflicts":[]}')) } }
  const m = createAnthropicModel({ client, env: {} })
  assert.equal(m.plan, undefined)
  await m.synthesize({ topic: 't', evidence: [] })
  await m.compose({ kind: 'summary', topic: 't', claims: [] })
  await m.search({ subtopic: { id: 't1', title: 'a', query: 'b' }, date: 'd' })
  assert.deepEqual(seen, [RESEARCH_MODEL, RESEARCH_MODEL, RESEARCH_MODEL])
  assert.equal(RESEARCH_MODEL, 'claude-sonnet-5-5')
  assert.deepEqual(MODEL_ALLOWLIST, ['claude-sonnet-5-5'])
  assert.equal(createAnthropicModel({ client, env: { JARVIS_RESEARCH_MODEL: 'claude-sonnet-5-5' } }) !== null, true)
})

test('a model outside the Sonnet allowlist is refused with a fixed config error and never used', async () => {
  const client = { messages: { create: async () => assert.fail('no request may be made') } }
  for (const bad of ['claude-opus-5', 'claude-haiku-5-5', 'x-model', 'claude-sonnet-5-5 ', 'CLAUDE-SONNET-5-5']) {
    assert.throws(() => createAnthropicModel({ client, env: { JARVIS_RESEARCH_MODEL: bad } }), (e) => e instanceof ModelError && e.code === 'bad_config' && e.message === 'bad_config', bad)
  }
  // the retired planner variable has no effect
  const seen = []
  const ok = { messages: { create: async (p) => (seen.push(p.model), reply('{"claims":[],"conflicts":[]}')) } }
  await createAnthropicModel({ client: ok, env: { JARVIS_RESEARCH_PLANNER_MODEL: 'claude-opus-5' } }).synthesize({ topic: 't', evidence: [] })
  assert.deepEqual(seen, [RESEARCH_MODEL])
})

test('plan and synthesis return the JSON the model wrote, with usage; a fenced reply is accepted', async () => {
  const client = { messages: { create: async () => reply('Here you go:\n```json\n{"claims":[],"conflicts":[]}\n```') } }
  const out = await createAnthropicModel({ client, env: {} }).synthesize({ topic: 't', evidence: [] })
  assert.deepEqual(out, { claims: [], conflicts: [], usage: { tokens: 30 } })
  assert.throws(() => jsonFrom('no json here'), (e) => e instanceof ModelError && e.code === 'malformed_reply')
  assert.throws(() => jsonFrom('{ broken'), (e) => e.code === 'malformed_reply')
})

test('search takes results and cited passages from the tool blocks, not from what the model wrote', () => {
  const out = readSearch({
    content: [
      { type: 'server_tool_use', name: 'web_search', input: { query: 'q' } },
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.example/x', title: 'A', page_age: '2 days', encrypted_content: 'opaque' }] },
      { type: 'text', text: 'Visit https://invented.example/now', citations: [{ type: 'web_search_result_location', url: 'https://a.example/x', title: 'A', cited_text: 'Model Alpha weighs 42 kg.', encrypted_index: 'z' }] },
    ],
  })
  assert.deepEqual(out.results, [{ url: 'https://a.example/x', title: 'A', pageAge: '2 days' }])
  assert.deepEqual(out.evidence, [{ url: 'https://a.example/x', text: 'Model Alpha weighs 42 kg.' }])
})

test('web search error blocks (HTTP 200) map to fixed codes', () => {
  const block = (error_code) => ({ content: [{ type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code } }] })
  assert.throws(() => readSearch(block('too_many_requests')), (e) => e.code === 'rate_limited')
  assert.throws(() => readSearch(block('max_uses_exceeded')), (e) => e.code === 'budget_reached')
  assert.throws(() => readSearch(block('unavailable')), (e) => e.code === 'provider_error')
})

test('API failures map to fixed codes and keep no message', () => {
  assert.equal(mapError(Object.assign(new Error('x'), { status: 429 })).code, 'rate_limited')
  assert.equal(mapError(Object.assign(new Error('x'), { name: 'APIConnectionTimeoutError' })).code, 'timeout')
  assert.equal(mapError(Object.assign(new Error('fetch failed'), { name: 'APIConnectionError' })).code, 'offline')
  assert.equal(mapError(Object.assign(new Error('x'), { name: 'AbortError' })).code, 'cancelled')
  assert.equal(mapError(Object.assign(new Error('sk-ant-leak'), { status: 500 })).code, 'provider_error')
  assert.ok(!mapError(Object.assign(new Error('sk-ant-leak'), { status: 500 })).message.includes('sk-'))
})

test('the abort signal is passed to every request', async () => {
  const opts = []
  const client = { messages: { create: async (_p, o) => (opts.push(o), reply('{"claims":[],"conflicts":[]}')) } }
  const ctl = new AbortController()
  await createAnthropicModel({ client, env: {} }).synthesize({ topic: 't', evidence: [], signal: ctl.signal })
  assert.equal(opts[0].signal, ctl.signal)
})

test('model replies reject unexpected fields at every level', async () => {
  const { synthReply, composeReply } = await import('./schema.mjs')
  assert.equal(synthReply.safeParse({ claims: [], extra: true }).success, false)
  assert.equal(synthReply.safeParse({ claims: [{ ref: 'x', text: 'x', kind: 'fact', extra: true }] }).success, false)
  assert.equal(composeReply.findings.safeParse({ findings: [{ headline: 'x', claimIds: ['c1'], extra: true }] }).success, false)
})

test('missing or invalid successful usage does not report zero tokens', async () => {
  for (const usage of [undefined, {}, { input_tokens: -1, output_tokens: 2 }, { input_tokens: '2', output_tokens: 2 }]) {
    const client = { messages: { create: async () => ({ content: [{ type: 'text', text: '{"claims":[],"conflicts":[]}' }], usage }) } }
    const result = await createAnthropicModel({ client }).synthesize({ topic: 't', evidence: [] })
    assert.equal(result.usage.tokens, undefined)
  }
})

test('search request limits provider uses to the reservation', async () => {
  let request
  const client = { messages: { create: async (p) => { request = p; return { content: [], usage: { input_tokens: 1, output_tokens: 1 } } } } }
  await createAnthropicModel({ client }).search({ subtopic: { title: 'x', query: 'x' }, date: 'today', maxUses: 1 })
  assert.equal(request.tools[0].max_uses, 1)
})
