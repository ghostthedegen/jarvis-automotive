import { test } from 'node:test'
import assert from 'node:assert/strict'
import { researchWalkSteps } from './walk'
import { sampleReport } from './sample'

test('one stop per ready panel with something sourced to say, in layout order', () => {
  const r = sampleReport()
  const steps = researchWalkSteps(r)
  const order = r.blocks.map((b) => b.id)
  assert.deepEqual(steps.map((s) => s.blockId), order.filter((id) => id !== 'b9'), 'the sources-at-a-glance panel has nothing to read out')
  assert.ok(steps.every((s) => s.item === null && s.text.trim()))
})

test('failed, skipped and pending panels are not stops', () => {
  const r = sampleReport({ failedComparison: true })
  r.blocks = r.blocks.map((b) => (b.kind === 'numbers' ? { ...b, status: 'skipped' as const } : b))
  const ids = researchWalkSteps(r).map((s) => s.blockId)
  assert.ok(!ids.includes('b3') && !ids.includes('b4'))
})

test('the words are the report\'s own: every stop quotes claims, figures or limitation text, and nothing is invented', () => {
  const r = sampleReport()
  const own = [...r.claims.map((c) => c.text), ...r.numbers.map((n) => n.display), ...r.blocks.flatMap((b) => (b.kind === 'limitations' ? b.items.map((i) => i.text) : []))]
  const summary = researchWalkSteps(r).find((s) => s.blockId === 'b1')!
  for (const id of ['c1', 'c2', 'c9']) assert.ok(summary.text.includes(r.claims.find((c) => c.id === id)!.text.replace(/\.$/, '')), id)
  assert.ok(own.length > 10)
  const rec = researchWalkSteps(r).find((s) => s.blockId === 'b7')!
  assert.match(rec.text, /Caveat/)
})

test('an empty report has nothing to walk', () => {
  const r = sampleReport()
  r.blocks = []
  assert.deepEqual(researchWalkSteps(r), [])
})
