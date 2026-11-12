import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { GarageSnapshot } from './lib/assistant/garageWatch'
import type { Pending } from './garageStore'

/**
 * The assistant store against a stand-in for the main store (which reads Vite's
 * import.meta.env and so cannot load under plain Node). Only the phase is read
 * from it.
 */
let phase = 'listening'
mock.module('./store', { namedExports: { useStore: { getState: () => ({ phase }) } } })

const { useAssistant, presenceNow, followGarage } = await import('./assistantStore')
const { newRequestId } = await import('./lib/assistant/lifecycle')
const { buildResult, garageResult } = await import('./lib/assistant/blocks')

const A = () => useAssistant.getState()

function begin(text = 'question') {
  const id = newRequestId()
  A().emit({ type: 'request_received', requestId: id, input: 'voice', text, at: Date.now() })
  return id
}

test('a stale asynchronous response never replaces the newer one on screen', () => {
  const first = begin('first')
  const firstResult = buildResult('The first answer.', { requestId: first, final: false, id: 'res-first' })
  assert.equal(A().putResult(firstResult, { present: true }), true)
  const second = begin('second')
  const secondResult = buildResult('The second answer.', { requestId: second, final: true, id: 'res-second' })
  A().putResult(secondResult, { present: true })
  assert.equal(A().currentId, 'res-second')
  // The first answer finishes late: it is completed where it is kept, never shown over the second.
  assert.equal(A().putResult({ ...firstResult, final: true }, { present: true }), true)
  assert.equal(A().currentId, 'res-second')
  // And one that was never shown is dropped altogether.
  assert.equal(A().putResult(buildResult('Ghost.', { requestId: first, final: true, id: 'res-ghost' }), { present: true }), false)
  assert.ok(!A().results.some((r) => r.id === 'res-ghost'))
})

test('window hide and restore: the core sleeps, the task and result stay exactly as they were', () => {
  const id = begin('long job')
  A().emit({ type: 'task_started', requestId: id, label: 'Searching the web', source: 'WebSearch', at: Date.now() })
  const before = { task: A().lifecycle.task, current: A().currentId }
  phase = 'tooling'
  A().setSleeping(true)
  assert.equal(presenceNow(), 'sleep')
  A().setSleeping(false)
  assert.equal(presenceNow(), 'working')
  assert.deepEqual(A().lifecycle.task, before.task)
  assert.equal(A().currentId, before.current)
  phase = 'listening'
})

test('restoring an earlier result, and going back', () => {
  const id = begin()
  const r1 = buildResult('One.', { requestId: id, final: true, id: 'res-one' })
  const r2 = buildResult('Two.', { requestId: id, final: true, id: 'res-two' })
  A().putResult(r1, { present: true })
  A().putResult(r2, { present: true })
  assert.equal(A().currentId, 'res-two')
  assert.equal(A().present('res-one'), true)
  assert.equal(A().currentId, 'res-one')
  assert.equal(A().back(), true)
  assert.equal(A().currentId, 'res-two')
  A().maximise('x')
  assert.equal(A().back(), true, 'back first restores a maximised block')
  assert.equal(A().maximised, null)
  assert.equal(A().present('nope'), false)
})

test('cancellation shows as interrupted, then listening', () => {
  const id = begin()
  A().emit({ type: 'cancelled', requestId: id, at: Date.now() })
  phase = 'listening'
  assert.equal(presenceNow(), 'interrupted')
  assert.equal(presenceNow(Date.now() + 2000), 'listening')
})

const plan = { planId: 'plan-1', kind: 'write' as const, title: 'Add customer', warnings: [], duplicates: [], blocked: null, requiresAck: false, undoes: null, focus: null, changes: [], expiresInMs: 1 }
const pending = (busy = false): Pending => ({ plan, action: { type: 'add_customer', customer: { name: 'Sam Patel' } }, source: 'voice', acknowledged: false, busy })

function garageHarness() {
  let listener: ((n: GarageSnapshot, p: GarageSnapshot) => void) | null = null
  let state: GarageSnapshot = { pending: null, outcome: null }
  const off = followGarage((fn) => {
    listener = fn
    return () => (listener = null)
  })
  return {
    set(next: GarageSnapshot) {
      const prev = state
      state = next
      listener?.(next, prev)
    },
    off,
  }
}

function awaitingConfirmation() {
  const id = begin('add customer Sam Patel 07700 900123')
  const g = garageHarness()
  g.set({ pending: pending(), outcome: null })
  const r = garageResult(id, plan, pending().action, 'The change is on screen, sir. Confirm it to save.')
  A().putResult(r, { present: true })
  A().emit({ type: 'confirmation_required', requestId: id, resultId: r.id, operation: plan.title, at: Date.now() })
  return { id, g }
}

test('confirmation before record changes: nothing is saved until the workbook says so', () => {
  const { g } = awaitingConfirmation()
  assert.equal(A().lifecycle.task?.status, 'awaiting_confirmation')
  assert.equal(A().garage['plan-1'].state, 'awaiting')
  g.set({ pending: pending(true), outcome: null })
  assert.equal(A().garage['plan-1'].state, 'saving')
  assert.equal(A().lifecycle.task?.status, 'awaiting_confirmation', 'saving is not saved')
  g.set({ pending: null, outcome: { kind: 'ok', text: 'Saved: Add customer. Backup taken first.' } })
  assert.equal(A().garage['plan-1'].state, 'saved')
  assert.equal(A().lifecycle.task?.status, 'succeeded')
  g.off()
})

test('workbook save failure shows failure, and a retry can still succeed', () => {
  const { g } = awaitingConfirmation()
  g.set({ pending: pending(true), outcome: null })
  g.set({ pending: pending(false), outcome: { kind: 'error', text: 'Not saved: the workbook is open in Excel.' } })
  assert.equal(A().garage['plan-1'].state, 'failed')
  assert.equal(A().lifecycle.task?.status, 'failed')
  assert.match(A().lifecycle.task?.error ?? '', /open in Excel/)
  // Tried again after closing Excel.
  g.set({ pending: pending(true), outcome: { kind: 'error', text: 'Not saved: the workbook is open in Excel.' } })
  assert.equal(A().lifecycle.task?.status, 'awaiting_confirmation')
  g.set({ pending: null, outcome: { kind: 'ok', text: 'Saved: Add customer.' } })
  assert.equal(A().lifecycle.task?.status, 'succeeded')
  g.off()
})

test('a cancelled preview is cancelled, never saved', () => {
  const { g } = awaitingConfirmation()
  g.set({ pending: null, outcome: { kind: 'info', text: 'Cancelled. Nothing was changed.' } })
  assert.equal(A().garage['plan-1'].state, 'cancelled')
  assert.equal(A().lifecycle.task?.status, 'cancelled')
  g.off()
})

test('garage previews are never written to storage', () => {
  const id = begin()
  const r = garageResult(id, plan, pending().action, 'On screen.')
  assert.equal(r.sessionOnly, true)
})

test('an answer the user cut off is never put on screen afterwards', () => {
  const id = begin('long question')
  const shown = A().currentId
  A().emit({ type: 'cancelled', requestId: id, at: Date.now() })
  // A frame scheduled while it streamed fires after the cut-off.
  assert.equal(A().putResult(buildResult('Half an answer', { requestId: id, final: false, id: 'res-cut' }), { present: true }), false)
  assert.equal(A().currentId, shown)
  assert.ok(!A().results.some((r) => r.id === 'res-cut'))
})

test('pinning: a diagnosis can be pinned and unpinned; a garage preview cannot', async () => {
  const { DETAIL_MARK } = await import('./lib/answer')
  const id = begin('pin me')
  const text = ['P0299 is the lead, sir.', DETAIL_MARK, 'Vehicle: BMW 320d', 'Fault codes:', '- P0299 underboost', 'Tests:', '1. Smoke test.'].join('\n')
  A().putResult(buildResult(text, { requestId: id, final: true, id: 'res-pin' }), { present: true })
  assert.equal(A().pin('res-pin', true), true)
  assert.equal(A().results.find((x) => x.id === 'res-pin')?.pinned, true)
  assert.equal(A().pin('res-pin', false), true)
  assert.equal(A().results.find((x) => x.id === 'res-pin')?.pinned, false)
  assert.equal(A().pin('no-such-result', true), false)

  const g = begin('add a customer')
  const plan = { planId: 'p-pin', kind: 'write', title: 'Add customer', warnings: [], duplicates: [], blocked: null, requiresAck: false, undoes: null, focus: null, changes: [], expiresInMs: 1 }
  A().putResult(garageResult(g, plan as never, { type: 'add_customer', customer: { name: 'Sam Patel', phone: '07700 900123' } } as never, 'On screen.'), { present: true })
  const preview = A().results.find((x) => x.requestId === g)
  assert.ok(preview)
  assert.equal(A().pin(preview.id, true), false)
  assert.notEqual(A().results.find((x) => x.id === preview.id)?.pinned, true)
})

test('checklist ticks toggle per block and stay sorted', () => {
  A().tick('blk-1', 2)
  A().tick('blk-1', 0)
  assert.deepEqual(A().ticked['blk-1'], [0, 2])
  A().tick('blk-1', 2)
  assert.deepEqual(A().ticked['blk-1'], [0])
  A().tick('blk-1', 0, true)
  assert.deepEqual(A().ticked['blk-1'], [0])
  A().tick('blk-1', 0, false)
  assert.deepEqual(A().ticked['blk-1'], [])
  assert.equal(A().ticked['blk-2'], undefined)
})
