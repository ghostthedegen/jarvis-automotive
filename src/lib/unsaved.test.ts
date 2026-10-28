import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createUnsaved } from './unsaved'

test('unsaved work is listed once per label and cleared when saved', () => {
  const u = createUnsaved()
  const seen: string[][] = []
  u.subscribe((l) => seen.push(l))
  u.set('a', 'Technician notes not saved')
  u.set('b', 'Technician notes not saved')
  u.set('c', 'A finding not added')
  assert.deepEqual(u.labels(), ['A finding not added', 'Technician notes not saved'])
  u.set('a', null)
  u.set('b', null)
  u.set('c', null)
  assert.deepEqual(u.labels(), [])
  assert.deepEqual(seen.at(-1), [])
})

test('listeners hear only real changes', () => {
  const u = createUnsaved()
  let calls = 0
  u.subscribe(() => calls++)
  u.set('a', 'X')
  u.set('a', 'X')
  u.set('b', null)
  assert.equal(calls, 2) // the initial call, then one change
})
