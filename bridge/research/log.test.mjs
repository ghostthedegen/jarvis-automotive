import { test } from 'node:test'
import assert from 'node:assert/strict'
import { logEvent, setLogSink } from './log.mjs'
import { rig } from './testkit.mjs'

test('log lines carry only allow-listed keys with numeric or identifier values', () => {
  const lines = []
  setLogSink((l) => lines.push(l))
  logEvent('job_created', { job: 'a1b2c3d4', topic: 'Zorblax-9 hover-bikes', title: 'x', url: 'https://a.example', stage: 'planning', ms: 12.7, n_sources: 3, code: '<script>alert(1)</script>', text: 'secret' })
  logEvent('<b>bad</b>', { stage: 'Has Spaces And Caps' })
  setLogSink(() => {})
  assert.deepEqual(lines, ['[research] job_created job=a1b2c3d4 stage=planning ms=13 n_sources=3', '[research] event'])
})

test('a whole run writes nothing that contains the topic, a title, a URL or source text', async () => {
  const lines = []
  const original = console.log
  const calls = []
  console.log = (...a) => calls.push(a.join(' '))
  setLogSink((l) => lines.push(l))
  try {
    await rig().run('Nimbus quantum kettles')
  } finally {
    console.log = original
    setLogSink(() => {})
  }
  const all = [...lines, ...calls].join('\n')
  assert.ok(lines.length >= 2, 'it does log')
  for (const word of ['Nimbus', 'kettles', 'http', 'Alpha', 'example', 'weighs']) assert.ok(!all.includes(word), word)
})
