import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

test('main retains every origin/main line with only the approved listener notification added', () => {
  const main = readFileSync(new URL('./main.cjs', import.meta.url), 'utf8')
  const addition = "    if (win && !win.isDestroyed()) win.webContents.send('jarvis:ar-listener', { listening: state.listener === 'listening' })\n"
  assert.equal(main.split(addition).length, 2)
  const original = main.replace(addition, '')
  assert.equal(createHash('sha256').update(original).digest('hex'), '54b7cfe246683b6dc2e8225fa23751980e9f4d12bd9f12fdfc1975657195b0c4')
})

test('the listener state main compares with is one wake.cjs really sets', () => {
  const wake = readFileSync(new URL('./lib/wake.cjs', import.meta.url), 'utf8')
  assert.match(wake, /set\('listening'/)
  assert.doesNotMatch(wake, /set\('running'/)
})
