import { test } from 'node:test'
import assert from 'node:assert/strict'
import { researchAvailability } from './index.mjs'
import { rig } from './testkit.mjs'
import { selectProvider } from '../providers/index.mjs'

const stub = { messages: { create: async () => ({}) } }
const anthropic = { name: 'anthropic', ready: true, code: 'ok', client: stub, credentialKind: 'apiKey' }

test('research is off unless JARVIS_RESEARCH is set', () => {
  assert.deepEqual(researchAvailability({ env: {}, provider: anthropic }), { ok: false, code: 'disabled' })
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: '0' }, provider: anthropic }), { ok: false, code: 'disabled' })
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: 'yes' }, provider: anthropic }), { ok: false, code: 'disabled' })
})

test('with it off, create is rejected with "disabled" and nothing runs', async () => {
  const r = rig({ env: {} })
  r.send({ type: 'research.create', reqId: 'r1', topic: 'Zorblax-9 hover-bikes' })
  assert.deepEqual(r.last('research.rejected'), { type: 'research.rejected', reqId: 'r1', code: 'disabled' })
  assert.equal(r.jobs.all().length, 0)
  assert.equal(r.fake.requests.length, 0)
})

test('real mode needs the Claude API provider, a credential and a client', () => {
  const env = { JARVIS_RESEARCH: '1' }
  assert.deepEqual(researchAvailability({ env, provider: { name: 'none', ready: false } }), { ok: false, code: 'no_ai' })
  assert.deepEqual(researchAvailability({ env, provider: { name: 'claude-code', ready: true } }), { ok: false, code: 'provider_unsupported' })
  assert.deepEqual(researchAvailability({ env, provider: { name: 'anthropic', ready: false, code: 'no_credential' } }), { ok: false, code: 'no_ai' })
  assert.deepEqual(researchAvailability({ env, provider: { ...anthropic, client: undefined } }), { ok: false, code: 'no_ai' })
  assert.deepEqual(researchAvailability({ env, provider: null }), { ok: false, code: 'no_ai' })
  assert.deepEqual(researchAvailability({ env, provider: anthropic }), { ok: true, mode: 'real' })
})

test('a JARVIS service token is refused unless the owner opts in (web search forwarding is untested)', () => {
  const token = { ...anthropic, credentialKind: 'token' }
  assert.deepEqual(researchAvailability({ env: { JARVIS_RESEARCH: '1' }, provider: token }), { ok: false, code: 'provider_unsupported' })
  assert.equal(researchAvailability({ env: { JARVIS_RESEARCH: '1', JARVIS_RESEARCH_ALLOW_TOKEN: '1' }, provider: token }).ok, true)
})

test('the real provider selection exposes the client and the credential kind, and only for the Claude API', () => {
  const p = selectProvider({ env: { JARVIS_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant-test-0123456789abcdef0123' } })
  assert.equal(p.ready, true)
  assert.equal(p.credentialKind, 'apiKey')
  assert.equal(typeof p.client?.messages?.create, 'function')
  assert.equal(selectProvider({ env: {} }).client, undefined)
})

test('a provider that cannot be reached fails the job as offline', async () => {
  const job = await rig({ modelOptions: { error: { op: 'search', code: 'offline' } } }).run()
  assert.equal(job.stage, 'failed')
  assert.equal(job.code, 'offline')
})


test('research requires a bridge client key in fake and real modes', async () => {
  for (const env of [{ JARVIS_RESEARCH: 'fake' }, { JARVIS_RESEARCH: '1' }]) {
    const denied = rig({ env, provider: anthropic, keyed: false })
    denied.send({ type: 'research.create', reqId: 'r1', topic: 'Zorblax-9 hover-bikes' })
    assert.equal(denied.last('research.rejected').code, 'disabled')
    assert.equal(denied.jobs.all().length, 0)
    const allowed = rig({ env, provider: anthropic, keyed: true })
    assert.equal((await allowed.run()).stage, 'ready')
  }
})
