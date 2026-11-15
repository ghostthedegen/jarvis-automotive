import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PROGRESS_AFTER_MS, createAcks } from './acks.ts'

function run() {
  let now = 0
  const out: Array<[string, string]> = []
  const acks = createAcks((line, kind) => out.push([kind, line]), () => now)
  return { acks, out, wait: (ms: number) => void (now += ms) }
}

test('acks: a quick answer is given directly, with no acknowledgement', () => {
  const { acks, out } = run()
  acks.answering()
  acks.slow('On it.')
  acks.tool('Checking the records.', 'Checking garage records')
  assert.deepEqual(out, [])
})

test('acks: a tool starting is acknowledged once, at once', () => {
  const { acks, out } = run()
  acks.tool('Checking the records.', 'Checking garage records')
  acks.tool('Checking the records.', 'Checking garage records')
  acks.slow('On it.')
  assert.deepEqual(out, [['ack', 'Checking the records.']])
})

test('acks: slow work with nothing to show is acknowledged once', () => {
  const { acks, out } = run()
  acks.slow('On it.')
  acks.slow('On it.')
  assert.deepEqual(out, [['ack', 'On it.']])
})

test('acks: one genuine update when a long job moves on to a new step', () => {
  const { acks, out, wait } = run()
  acks.tool('Checking now.', 'Reading the page')
  wait(PROGRESS_AFTER_MS - 1)
  acks.tool('x', 'Searching the web')
  assert.equal(out.length, 1, 'too soon: nothing')
  wait(2)
  acks.tool('x', 'Reading the page')
  assert.equal(out.length, 1, 'the same step again is not progress')
  acks.tool('x', 'Searching the web')
  assert.deepEqual(out[1], ['progress', 'Still on it. Searching the web.'])
  wait(PROGRESS_AFTER_MS * 3)
  acks.tool('x', 'Checking garage records')
  assert.equal(out.length, 2, 'only one update, however long it runs')
})

test('acks: no update once the answer has begun, and none for an unnamed tool', () => {
  const { acks, out, wait } = run()
  acks.tool('On it.', 'Reading the page')
  wait(PROGRESS_AFTER_MS + 1)
  acks.tool('x', 'Running something · odd')
  assert.equal(out.length, 1)
  acks.answering()
  acks.tool('x', 'Searching the web')
  assert.equal(out.length, 1)
})

test('acks: nothing is said on a timer except the single slow acknowledgement', () => {
  // The only timer in the turn arms acks.slow, once; every other line answers a tool event.
  const app = readFileSync('src/App.tsx', 'utf8')
  const timers = [...app.matchAll(/setTimeout\(\(\) => acks\.(\w+)/g)].map((m) => m[1])
  assert.deepEqual(timers, ['slow'])
  assert.doesNotMatch(app, /setInterval\([^)]*acks/)
})
