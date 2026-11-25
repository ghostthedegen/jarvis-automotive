import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResearchClient, SENDABLE } from './client'
import { CLIENT_TYPES, type ClientFrame } from './protocol'

function rig(ok = true) {
  const sent: ClientFrame[] = []
  const events: string[] = []
  const client = createResearchClient(async (f) => (events.push('send'), sent.push(f), ok), () => 'req-1')
  return { sent, events, client }
}

test('the client can send only the six allowed frame types', async () => {
  const { sent, client } = rig()
  await client.create('Zorblax-9 hover-bikes')
  await client.cancel('j1')
  await client.retry('j1', 'b3')
  await client.get('j1')
  await client.status()
  await client.dismiss('j1')
  assert.deepEqual(new Set(sent.map((f) => f.type)), new Set(CLIENT_TYPES))
  assert.equal(SENDABLE, CLIENT_TYPES)
  assert.equal(sent.length, 6)
})

test('a private or unusable topic is refused here and never sent', async () => {
  const { sent, client } = rig()
  assert.deepEqual(await client.create('tyres for AB12 CDE'), { ok: false, code: 'private_topic' })
  assert.deepEqual(await client.create('hi'), { ok: false, code: 'bad_topic' })
  assert.equal(sent.length, 0)
})

test('the app hears of the request before it is sent, and only the cleaned topic goes out', async () => {
  const { sent, events, client } = rig()
  const made = await client.create('  Zorblax-9\u202e hover-bikes ', () => events.push('accepted'))
  assert.deepEqual(events, ['accepted', 'send'])
  assert.deepEqual(made, { ok: true, reqId: 'req-1', topic: 'Zorblax-9 hover-bikes' })
  assert.deepEqual(sent[0], { type: 'research.create', reqId: 'req-1', topic: 'Zorblax-9 hover-bikes' })
})

test('a send that fails reports offline', async () => {
  assert.deepEqual(await rig(false).client.create('Zorblax-9 hover-bikes'), { ok: false, code: 'offline' })
})
