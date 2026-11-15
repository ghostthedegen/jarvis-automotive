import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeLine, resultNoun, showLine } from './screenSpeech.ts'
import type { Result } from './blocks.ts'

const result = (kinds: string[]): Result => ({ id: 'r1', title: 'James Wilson GK53 UJL', blocks: kinds.map((kind, i) => ({ id: `b${i}`, kind })) }) as unknown as Result

test('screen speech: says where the app now is', () => {
  assert.equal(placeLine({ area: 'library', view: null }, { area: 'home', view: null }), 'You’re back on Home.')
  assert.equal(placeLine({ area: 'home', view: null }, { area: 'home', view: null }), 'You’re already on Home.')
  assert.equal(placeLine({ area: 'home', view: null }, { area: 'automotive', view: { kind: 'overview' } }), 'Automotive is open.')
  assert.equal(
    placeLine({ area: 'home', view: null }, { area: 'automotive', view: { kind: 'records', tab: 'customers' } }),
    'I’ve brought Garage Records forward.',
  )
  assert.equal(placeLine({ area: 'home', view: null }, { area: 'automotive', view: { kind: 'scan', tab: 'findings' } }), 'Vehicle Diagnostics is open.')
  assert.equal(
    placeLine({ area: 'automotive', view: { kind: 'scan', tab: 'live' } }, { area: 'automotive', view: { kind: 'scan', tab: 'live' } }),
    'Live Data is already open.',
  )
  assert.equal(placeLine({ area: 'home', view: null }, { area: 'settings', view: null }), 'Settings are open.')
})

test('screen speech: a result is named by kind, never by its title', () => {
  assert.equal(resultNoun(result(['diagnosis', 'chart'])), 'the diagnostic summary')
  assert.equal(resultNoun(result(['report'])), 'the report')
  assert.equal(resultNoun(result(['garage'])), 'the record')
  assert.equal(resultNoun(result(['answer'])), 'the result')
  for (const kinds of [['diagnosis'], ['garage'], ['answer']]) {
    assert.doesNotMatch(showLine(result(kinds), { hidden: true, onStage: false }), /James|GK53/)
  }
})

test('screen speech: only claims what the app knew', () => {
  const r = result(['diagnosis'])
  assert.equal(showLine(r, { hidden: false, onStage: true }), 'The diagnostic summary is already on screen.')
  assert.equal(showLine(r, { hidden: true, onStage: false }), 'The window was hidden. I’ll bring the diagnostic summary up.')
  assert.equal(showLine(r, { hidden: false, onStage: false }), '', 'a plain change needs no words')
  assert.equal(showLine(null, { hidden: false, onStage: true }), '')
})
