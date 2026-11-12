import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGarageWatch, garageChanges, type GarageSnapshot } from './garageWatch'
import type { Pending } from '../../garageStore'
import type { Plan } from '../garage/types'

const plan = (id: string): Plan => ({ planId: id, kind: 'write', title: `Plan ${id}`, warnings: [], duplicates: [], blocked: null, requiresAck: false, undoes: null, focus: null, changes: [], expiresInMs: 1 })
const pending = (id: string, busy = false): Pending => ({ plan: plan(id), action: { type: 'add_customer', customer: { name: 'X' } }, source: 'voice', acknowledged: false, busy })
const snap = (p: Pending | null, outcome: GarageSnapshot['outcome'] = null): GarageSnapshot => ({ pending: p, outcome })

test('a new preview is awaiting confirmation', () => {
  assert.deepEqual(garageChanges(snap(null), snap(pending('a'))), [{ kind: 'awaiting', planId: 'a', operation: 'Plan a' }])
})

test('saved only when the workbook reported success', () => {
  const before = snap(pending('a', true))
  const ok = { kind: 'ok' as const, text: 'Saved: Plan a. Backup taken first.' }
  assert.deepEqual(garageChanges(before, snap(null, ok)), [{ kind: 'saved', planId: 'a', operation: 'Plan a', message: ok.text }])
  // Busy is not saved.
  assert.deepEqual(garageChanges(snap(pending('a')), snap(pending('a', true))), [{ kind: 'saving', planId: 'a' }])
})

test('workbook save failure is a failure, with or without the preview kept', () => {
  const err = { kind: 'error' as const, text: 'Not saved: the workbook is open in Excel.' }
  assert.deepEqual(garageChanges(snap(pending('a', true)), snap(pending('a', false), err)), [{ kind: 'failed', planId: 'a', message: err.text }])
  assert.deepEqual(garageChanges(snap(pending('a', true)), snap(null, err)), [{ kind: 'failed', planId: 'a', message: err.text }])
})

test('cancelled, and replaced by a newer preview', () => {
  const info = { kind: 'info' as const, text: 'Cancelled. Nothing was changed.' }
  assert.deepEqual(garageChanges(snap(pending('a')), snap(null, info)), [{ kind: 'cancelled', planId: 'a' }])
  assert.deepEqual(garageChanges(snap(pending('a')), snap(pending('b'))), [
    { kind: 'superseded', planId: 'a' },
    { kind: 'awaiting', planId: 'b', operation: 'Plan b' },
  ])
})

test('a write in flight when a new preview arrives: saved goes to the preview written, never the new one', () => {
  const watch = createGarageWatch()
  const ok = { kind: 'ok' as const, text: 'Saved: Plan a.' }
  const steps: GarageSnapshot[] = [
    snap(pending('a')),
    snap(pending('a', true)), // Confirm on a
    snap(pending('b')), // b proposed while a is still being written
    snap(null, ok), // a's write comes back
  ]
  const all = steps.slice(1).flatMap((s, i) => watch(steps[i], s))
  assert.deepEqual(all, [
    { kind: 'saving', planId: 'a' },
    { kind: 'awaiting', planId: 'b', operation: 'Plan b' },
    { kind: 'saved', planId: 'a', operation: 'Plan a', message: ok.text },
    { kind: 'cancelled', planId: 'b' },
  ])
  assert.ok(!all.some((c) => c.kind === 'superseded' && c.planId === 'a'), 'a write in flight is not "replaced"')
})

test('an ok outcome with no write in flight saves nothing', () => {
  const watch = createGarageWatch()
  const ok = { kind: 'ok' as const, text: 'Saved.' }
  assert.deepEqual(watch(snap(pending('b')), snap(null, ok)), [{ kind: 'cancelled', planId: 'b' }])
})

test('a failed write that kept its preview can be confirmed again and then saved', () => {
  const watch = createGarageWatch()
  const err = { kind: 'error' as const, text: 'Not saved: open in Excel.' }
  const ok = { kind: 'ok' as const, text: 'Saved: Plan a.' }
  const s = [snap(pending('a')), snap(pending('a', true)), snap(pending('a'), err), snap(pending('a', true), err), snap(null, ok)]
  const all = s.slice(1).flatMap((x, i) => watch(s[i], x))
  assert.deepEqual(all.map((c) => c.kind), ['saving', 'failed', 'saving', 'saved'])
})

test('nothing changed, nothing reported', () => {
  const s = snap(pending('a'))
  assert.deepEqual(garageChanges(s, { ...s }), [])
})
