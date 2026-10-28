import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeSpeechGate } from './speech.mjs'

const said = (gate, steps) => {
  let out = ''
  for (const [kind, arg] of steps) {
    if (kind === 'block') gate.textBlock()
    else if (kind === 'tool') gate.tool(arg)
    else out += gate.text(arg) ?? ''
  }
  return out
}

test('the answer said again after the panel is withheld', () => {
  const gate = makeSpeechGate()
  const out = said(gate, [
    ['block'], ['text', 'Sixty miles an hour, sir.'],
    ['tool', 'mcp__jarvis__display'],
    ['block'], ['text', 'Sixty on the motorway, sir.'],
  ])
  assert.equal(out, 'Sixty miles an hour, sir.')
  assert.equal(gate.withheld(), 'Sixty on the motorway, sir.'.length)
})

test('panel first, then the answer, is spoken in full — the old order still works', () => {
  const gate = makeSpeechGate()
  const out = said(gate, [['tool', 'mcp__jarvis_auto__show_visuals'], ['block'], ['text', 'P0299 is underboost, sir.']])
  assert.equal(out, 'P0299 is underboost, sir.')
})

test('real work after the panel means there is something new to say', () => {
  const gate = makeSpeechGate()
  const out = said(gate, [
    ['block'], ['text', 'Searching the archive.'],
    ['tool', 'mcp__jarvis__display'],
    ['tool', 'WebSearch'],
    ['block'], ['text', 'The record is eighty-five thousand feet, sir.'],
  ])
  assert.equal(out, 'Searching the archive.\n\nThe record is eighty-five thousand feet, sir.')
})

test('separate text blocks are separated, deltas of one block are not', () => {
  const gate = makeSpeechGate()
  assert.equal(said(gate, [['block'], ['text', 'One'], ['text', ' two.'], ['tool', 'Read'], ['block'], ['text', 'Three.']]), 'One two.\n\nThree.')
})

test('reset starts the next turn clean', () => {
  const gate = makeSpeechGate()
  said(gate, [['block'], ['text', 'A.'], ['tool', 'mcp__jarvis__display']])
  gate.reset()
  assert.equal(said(gate, [['block'], ['text', 'B.']]), 'B.')
  assert.equal(gate.withheld(), 0)
})

test('a written diagnostic answer after the pictures is let through from its marker, not withheld', () => {
  const gate = makeSpeechGate()
  const out = said(gate, [
    ['block'], ['text', 'Underboost is the lead, sir.'],
    ['tool', 'mcp__jarvis_auto__show_visuals'],
    ['block'], ['text', 'Underboost is the lead. [DE'], ['text', 'TAIL]\nFault codes:\n'], ['text', '- P0299'],
  ])
  assert.equal(out, 'Underboost is the lead, sir.\n\n[DETAIL]\nFault codes:\n- P0299')
  // Only the repeated speech before the marker was withheld.
  assert.equal(gate.withheld(), 'Underboost is the lead. '.length)
})
