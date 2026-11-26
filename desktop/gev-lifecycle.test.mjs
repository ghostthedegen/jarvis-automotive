import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { fakeElectron } from './gev-fakes.mjs'
import { gevClient } from '../src/lib/gev/client.ts'
import { useGev } from '../src/gevStore.ts'

const require = createRequire(import.meta.url)
const { createGev, validateRequest } = require('./lib/gev.cjs')

// Execute the actual App closure with its dependencies supplied by the test.
function answerHarness() {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const match = source.match(/  const answerGev = async [\s\S]*?\n  }\n  const researchLatest/)
  assert.ok(match, 'the globe answer closure exists')
  const code = ts.transpileModule(`${match[0].replace(/\n  const researchLatest$/, '')}\nreturn answerGev`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const events = []
  const turn = { current: 1 }, audioEpoch = { current: 1 }, speaker = { current: null }
  let resolve
  const operation = new Promise((r) => { resolve = r })
  const s = { pushTurn: () => events.push('user'), setPhase: (p) => events.push(p), ensureTurn: () => events.push('ensure'), appendToLastTurn: () => events.push('append') }
  const nav = { area: 'globe', go: () => events.push('navigate') }
  const deps = {
    store: { getState: () => s }, useAssistant: { getState: () => ({ emit: () => events.push('emit') }) },
    newId: () => 'id', walker: { current: { dismiss: () => events.push('dismiss') } }, showsGlobe: () => false,
    useNav: { getState: () => nav }, turn, audioEpoch, useGev: { getState: () => ({ cameras: [], selection: null }) },
    runGev: () => { events.push('operation'); return operation }, guardGevApi: () => ({}), gevClient: {},
    addresser: { opening: (line) => { events.push('opening'); return line } }, clearIdle: () => events.push('clearIdle'),
    afterSpeech: () => events.push('afterSpeech'), speaker,
    createSpeaker: () => { events.push('speaker'); return { push: () => events.push('push'), end: async () => {} } },
  }
  const answer = Function(...Object.keys(deps), code)(...Object.values(deps))
  return { answer, events, turn, audioEpoch, resolve }
}

test('globe turn enters thinking before operation and superseded turn has no later side effects', async () => {
  const h = answerHarness()
  const result = h.answer({}, 'show globe', 'request')
  assert.ok(h.events.indexOf('thinking') >= 0 && h.events.indexOf('thinking') < h.events.indexOf('operation'))
  const before = [...h.events]
  h.turn.current++
  h.resolve({ area: 'home', line: 'old answer' })
  await result
  assert.deepEqual(h.events, before)
})

test('stale audio epoch suppresses speech for an old globe answer', async () => {
  const h = answerHarness()
  const result = h.answer({}, 'show globe', 'request')
  h.audioEpoch.current++
  h.resolve({ area: 'globe', line: 'old answer' })
  await result
  assert.ok(h.events.includes('append'))
  assert.ok(h.events.includes('afterSpeech'))
  assert.ok(!h.events.includes('speaker') && !h.events.includes('speaking') && !h.events.includes('push'))
})

test('pending place choices expire by timer and a later choice reports no-pending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const f = fakeElectron()
  const candidates = [{ name: 'Cambridge', country: 'UK', lat: 52, lon: 0, rangeM: 150000 }, { name: 'Cambridge', country: 'US', lat: 42, lon: -71, rangeM: 150000 }]
  const gev = createGev({ electron: f.electron, getWindow: () => f.win, isTrusted: () => true, places: { search: () => ({ kind: 'many', candidates }) } })
  globalThis.window = { jarvisDesktop: { isDesktop: true, gev: { call: (request) => gev.dispatch(validateRequest(request).req) } } }
  try {
    await gevClient.search('Cambridge')
    assert.equal(useGev.getState().choices.length, 2)
    t.mock.timers.tick(30_000)
    assert.deepEqual(useGev.getState().choices, [])
    t.mock.timers.tick(1)
    assert.equal((await gevClient.choose(0)).reason, 'no-pending')
  } finally {
    delete globalThis.window
  }
})
