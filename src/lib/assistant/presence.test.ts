import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ERROR_MS, HEARD_MS, INTERRUPTED_MS, motionFor, presenceOf, PRESENCE_LABEL, PRESENTING_MS, type Presence, type PresenceInput } from './presence'

const NOW = 100_000
const base: PresenceInput = {
  phase: 'dormant',
  task: null,
  working: false,
  sleeping: false,
  now: NOW,
  heardAt: 0,
  interruptedAt: 0,
  presentedAt: 0,
  errorAt: 0,
}
const p = (patch: Partial<PresenceInput>) => presenceOf({ ...base, ...patch })

test('every assistant visual state is reachable from real state', () => {
  const seen = new Set<Presence>([
    p({}),
    p({ phase: 'listening' }),
    p({ phase: 'thinking', heardAt: NOW - 100 }),
    p({ phase: 'thinking', heardAt: NOW - HEARD_MS - 1 }),
    p({ phase: 'tooling', task: 'working', working: true }),
    p({ phase: 'speaking', presentedAt: NOW - 100 }),
    p({ phase: 'speaking' }),
    p({ phase: 'listening', task: 'failed', errorAt: NOW - 100 }),
    p({ phase: 'listening', interruptedAt: NOW - 100 }),
    p({ sleeping: true, phase: 'speaking' }),
  ])
  assert.deepEqual([...seen].sort(), Object.keys(PRESENCE_LABEL).sort())
})

test('standby before power-on and during boot', () => {
  assert.equal(p({ phase: 'offline' }), 'standby')
  assert.equal(p({ phase: 'boot' }), 'standby')
})

test('brief states lapse on their own', () => {
  assert.equal(p({ phase: 'thinking', heardAt: NOW - HEARD_MS - 5 }), 'thinking')
  assert.equal(p({ phase: 'speaking', presentedAt: NOW - PRESENTING_MS - 5 }), 'speaking')
  assert.equal(p({ phase: 'listening', interruptedAt: NOW - INTERRUPTED_MS - 5 }), 'listening')
  assert.equal(p({ phase: 'listening', task: 'failed', errorAt: NOW - ERROR_MS - 5 }), 'listening')
})

test('interrupted goes straight back to listening', () => {
  assert.equal(p({ phase: 'listening', interruptedAt: NOW - 10 }), 'interrupted')
  assert.equal(p({ phase: 'listening', interruptedAt: NOW - INTERRUPTED_MS - 1 }), 'listening')
})

test('an error is only shown while the task really failed', () => {
  assert.equal(p({ phase: 'listening', task: 'ready', errorAt: NOW - 10 }), 'listening')
})

test('working only while a tool is genuinely running', () => {
  assert.equal(p({ phase: 'thinking', working: false }), 'thinking')
  assert.equal(p({ phase: 'thinking', working: true }), 'working')
})

test('sleep wins over everything', () => {
  assert.equal(p({ sleeping: true, phase: 'listening' }), 'sleep')
})

test('standby is the authored look, untouched', () => {
  assert.deepEqual(motionFor('standby', false), { spin: 1, intensity: 1, lift: 0, breathe: 1, color: null })
})

test('reduced motion: no pulses, no speed-up, the colour still carries the state', () => {
  for (const s of Object.keys(PRESENCE_LABEL) as Presence[]) {
    const m = motionFor(s, true)
    assert.equal(m.lift, 0, s)
    assert.equal(m.breathe, 0, s)
    assert.ok(m.spin <= 0.4, s)
  }
  assert.equal(motionFor('error', true).color, motionFor('error', false).color)
})

test('restrained: nothing more than 25% brighter or 15% faster', () => {
  for (const s of Object.keys(PRESENCE_LABEL) as Presence[]) {
    const m = motionFor(s, false)
    assert.ok(m.intensity <= 1.25, s)
    assert.ok(m.spin <= 1.15, s)
  }
})
