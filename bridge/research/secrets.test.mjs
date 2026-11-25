import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rig } from './testkit.mjs'
import { createAnthropicModel } from './anthropic-model.mjs'

const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const CLIENT_KEY = 'clientkey_0123456789abcdefghijklmnop'

test('no frame or report ever contains a credential, the socket key or an sk- token', async () => {
  const env = { JARVIS_RESEARCH: 'fake', ANTHROPIC_API_KEY: KEY, JARVIS_CLIENT_KEY: CLIENT_KEY }
  const r = rig({ env, provider: { name: 'anthropic', ready: true, client: {}, credentialKind: 'apiKey', detail: KEY } })
  const job = await r.run()
  r.send({ type: 'research.get', jobId: job.id })
  r.send({ type: 'research.status' })
  const wire = JSON.stringify(r.socket.frames)
  for (const secret of [KEY, CLIENT_KEY, 'ANTHROPIC_API_KEY']) assert.ok(!wire.includes(secret), secret)
  assert.ok(!/sk-[A-Za-z0-9_-]{10,}/.test(wire))
  assert.ok(!/jarvis-key/.test(wire))
})

test('a failing provider call surfaces only a fixed code, never the SDK message', async () => {
  const client = { messages: { create: async () => { const e = new Error(`401 invalid x-api-key ${KEY}`); e.status = 401; throw e } } }
  const model = createAnthropicModel({ client, env: {} })
  const r = rig({ model })
  const job = await r.run()
  assert.equal(job.stage, 'failed')
  assert.equal(job.code, 'provider_error')
  assert.ok(!JSON.stringify(r.socket.frames).includes(KEY))
})
