import { test } from 'node:test'
import assert from 'node:assert/strict'
import { corePlacement, stageTop } from './corePlacement'
import { FAST_MS, observe, particlesFor, RECOVER_WINDOWS, SLOW_MS, START, TIERS, WINDOW, type Quality } from './coreQuality'
import { coreMotionFor, type Presence } from './presence'
import { captionFor, type CaptionInput } from './caption'
import { makeScreenTracker, screenNote } from './screen'
import type { Task } from './lifecycle'
import { atEdge } from '../../revealStore'
import { clearDraft, hasContent, readDraft, writeDraft } from '../drafts'

// -- placement ---------------------------------------------------------------

test('idle Home: the core is centred and large', () => {
  const p = corePlacement('home', false, 1366, 768)
  assert.equal(p.x, 683)
  assert.equal(p.y, 384)
  assert.ok(p.r >= 150 && p.r <= 260, `radius ${p.r}`)
})

test('presenting on Home: the core rises and shrinks, and the stage starts below it', () => {
  const idle = corePlacement('home', false, 1366, 768)
  const up = corePlacement('home', true, 1366, 768)
  assert.ok(up.r < idle.r / 2)
  assert.ok(up.y < idle.y)
  assert.ok(stageTop(up) > up.y + up.r, 'the stage never overlaps the core')
  assert.ok(stageTop(up) < 768 / 3, 'and leaves most of the screen to the result')
})

test('other areas: a small presence in the top-left corner', () => {
  for (const area of ['automotive', 'library', 'settings'] as const) {
    const p = corePlacement(area, false, 1920, 1080)
    assert.ok(p.r <= 20 && p.x < 60 && p.y < 60, area)
  }
})

test('placement stays sane at small and 150%-scaled windows', () => {
  for (const [w, h] of [[1024, 640], [910, 512], [1280, 720]]) {
    const p = corePlacement('home', false, w, h)
    assert.ok(p.r >= 90 && p.y - p.r >= 0 && p.y + p.r <= h, `${w}x${h}`)
  }
})

// -- quality -----------------------------------------------------------------

const run = (q: Quality, ms: number, frames: number) => {
  for (let i = 0; i < frames; i++) q = observe(q, ms)
  return q
}

test('quality: starts with the most particles', () => {
  assert.equal(particlesFor(START), TIERS[0])
})

test('quality: a sustained slow window steps down one tier', () => {
  const q = run(START, SLOW_MS + 6, WINDOW)
  assert.equal(q.tier, 1)
  assert.equal(particlesFor(q), TIERS[1])
})

test('quality: a single long stall does not step down', () => {
  let q = observe(START, 2000)
  q = run(q, 1000 / 60, WINDOW - 1)
  assert.equal(q.tier, 0)
})

test('quality: comfortable windows step back up only after several in a row', () => {
  let q = run(START, SLOW_MS + 6, WINDOW)
  assert.equal(q.tier, 1)
  q = run(q, FAST_MS - 4, WINDOW * (RECOVER_WINDOWS - 1))
  assert.equal(q.tier, 1)
  q = run(q, FAST_MS - 4, WINDOW)
  assert.equal(q.tier, 0)
})

test('quality: never goes below the last tier', () => {
  const q = run(START, 200, WINDOW * 20)
  assert.equal(q.tier, TIERS.length - 1)
})

// -- motion ------------------------------------------------------------------

test('core motion: each state is distinct', () => {
  const states: Presence[] = ['standby', 'listening', 'thinking', 'working', 'presenting', 'speaking', 'error', 'sleep']
  const seen = new Set(states.map((s) => JSON.stringify(coreMotionFor(s, false))))
  assert.equal(seen.size, states.length)
})

test('core motion: listening and speaking follow the level, thinking does not', () => {
  assert.ok(coreMotionFor('listening', false).react > 0.5)
  assert.ok(coreMotionFor('speaking', false).react > 0.5)
  assert.equal(coreMotionFor('thinking', false).react, 0)
  assert.ok(coreMotionFor('thinking', false).inflow > 0.5, 'thinking draws energy inward')
  assert.equal(coreMotionFor('sleep', false).settle, 1)
})

test('core motion: reduced motion stops the ripple and calms the rest', () => {
  for (const s of ['listening', 'speaking', 'working'] as Presence[]) {
    const full = coreMotionFor(s, false)
    const calm = coreMotionFor(s, true)
    assert.equal(calm.wave, 0)
    assert.ok(calm.swirl <= full.swirl * 0.25 + 1e-9)
    assert.ok(calm.react <= full.react * 0.25 + 1e-9)
    assert.equal(calm.glow, full.glow, 'the state still shows through brightness')
  }
})

// -- caption -----------------------------------------------------------------

const task = (over: Partial<Task> = {}): Task => ({
  requestId: 'r1',
  input: 'voice',
  text: 'What does P0299 mean',
  status: 'working',
  acknowledged: null,
  steps: [],
  resultId: null,
  operation: null,
  error: null,
  startedAt: 0,
  updatedAt: 0,
  ...over,
})
const base: CaptionInput = { presence: 'standby', live: '', task: null, micError: null, dismissed: null }

test('caption: listening shows the words so far, and nothing until there are some', () => {
  assert.deepEqual(captionFor({ ...base, presence: 'listening', live: 'what does' }), { kind: 'listening', text: 'what does' })
  assert.deepEqual(captionFor({ ...base, presence: 'listening' }), { kind: 'listening', text: '' })
})

test('caption: thinking shows nothing', () => {
  assert.deepEqual(captionFor({ ...base, presence: 'thinking', task: task({ status: 'received' }) }), { kind: 'none' })
})

test('caption: working shows only the latest real step', () => {
  const t = task({ steps: [{ label: 'Reading the scan', source: 'scan', at: 1 }] } as Partial<Task>)
  assert.deepEqual(captionFor({ ...base, presence: 'working', task: t }), { kind: 'activity', text: 'Reading the scan' })
})

test('caption: a failure says what happened and offers a retry until dismissed', () => {
  const t = task({ status: 'failed', error: 'The workbook is open in Excel.' })
  const c = captionFor({ ...base, task: t })
  assert.equal(c.kind, 'error')
  assert.ok(c.kind === 'error' && c.retry === 'request' && c.text.includes('Excel'))
  assert.deepEqual(captionFor({ ...base, task: t, dismissed: 'r1' }), { kind: 'none' })
})

test('caption: listening again replaces an earlier failure with the live words', () => {
  const t = task({ status: 'failed', error: 'The workbook is open in Excel.' })
  assert.deepEqual(captionFor({ ...base, presence: 'listening', live: 'add a vehicle', task: t }), { kind: 'listening', text: 'add a vehicle' })
})

test('caption: a microphone failure comes first, with its own retry', () => {
  const c = captionFor({ ...base, presence: 'listening', micError: 'Permission denied' })
  assert.ok(c.kind === 'error' && c.retry === 'mic')
})

// -- screen note -------------------------------------------------------------

test('screen note: names the place and the result', () => {
  assert.equal(screenNote({ area: 'home', view: null, result: null }), '[SCREEN] Home.')
  assert.equal(screenNote({ area: 'home', view: null, result: { kind: 'diagnosis' } }), '[SCREEN] Home; showing a diagnosis.')
  assert.equal(screenNote({ area: 'automotive', view: { kind: 'scan', tab: 'live' }, result: null }), '[SCREEN] Automotive, Live Data.')
  assert.equal(screenNote({ area: 'automotive', view: { kind: 'records', tab: 'customers' }, result: null }), '[SCREEN] Automotive, Garage Records.')
})

test('screen note: never carries a result title, which can hold customer details', () => {
  for (const kind of ['answer', 'diagnosis', 'report', 'procedure', 'garage', 'error'] as const) {
    const r = { kind, title: 'Jane Example 07700 900123 AB12 CDE', sessionOnly: false }
    const note = screenNote({ area: 'home', view: null, result: r })
    assert.doesNotMatch(note, /Jane|07700|AB12/, kind)
  }
  assert.equal(screenNote({ area: 'home', view: null, result: { kind: 'garage' } }), '[SCREEN] Home; showing a Garage Records change.')
})

test('screen note: sent only when it changes, and again after a failed turn', () => {
  const t = makeScreenTracker()
  assert.equal(t.take('[SCREEN] Home.'), '[SCREEN] Home.')
  assert.equal(t.take('[SCREEN] Home.'), null)
  assert.equal(t.take('[SCREEN] Library.'), '[SCREEN] Library.')
  t.forget()
  assert.equal(t.take('[SCREEN] Library.'), '[SCREEN] Library.')
})

// -- reveal, drafts ----------------------------------------------------------

test('atEdge: only the outer strip of the window brings the dock out', () => {
  assert.ok(atEdge(2, 400, 1366, 768))
  assert.ok(atEdge(700, 765, 1366, 768))
  assert.ok(!atEdge(683, 384, 1366, 768))
  assert.ok(!atEdge(40, 400, 1366, 768))
})

test('drafts: kept in memory per key until cleared', () => {
  assert.deepEqual(readDraft('t-add', { name: '' }), { name: '' })
  writeDraft('t-add', { name: 'Fictional Person' })
  assert.deepEqual(readDraft('t-add', { name: '' }), { name: 'Fictional Person' })
  clearDraft('t-add')
  assert.deepEqual(readDraft('t-add', { name: '' }), { name: '' })
})

test('drafts: only typed text counts as unsaved work', () => {
  assert.equal(hasContent({ name: '', phone: '  ' }), false)
  assert.equal(hasContent(false), false)
  assert.equal(hasContent({ name: '', vehicle: { registration: 'AB12 CDE' } }), true)
})
