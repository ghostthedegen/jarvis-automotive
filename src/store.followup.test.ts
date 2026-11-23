import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('follow-up window: Off is a choice, 10 s stays the default, and an absent stored value is the default, not Off', () => {
  const src = readFileSync(new URL('./store.ts', import.meta.url), 'utf8')
  assert.match(src, /FOLLOW_UP_CHOICES = \[10000, 20000, 30000, 60000, 0\] as const/)
  assert.match(src, /raw !== null && raw !== undefined/)
  assert.match(src, /: FOLLOW_UP_CHOICES\[0\]/)
})
