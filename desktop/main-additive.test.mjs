import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Every line below was added to main.cjs with the owner's approval. Anything else changes the pinned hash.
const listenerLine = "    if (win && !win.isDestroyed()) win.webContents.send('jarvis:ar-listener', { listening: state.listener === 'listening' })\n"
const gevLine = "  if (process.env.JARVIS_GEV === '1') require('./lib/gev.cjs').init({ electron: require('electron'), getWindow: () => win, isTrusted: (url) => sec.isTrusted(url, trusted), log: (level, message) => log[level]?.(message) })\n"

test('main retains every origin/main line with only the approved additions', () => {
  let main = readFileSync(new URL('./main.cjs', import.meta.url), 'utf8')
  for (const line of [listenerLine, gevLine]) {
    assert.equal(main.split(line).length, 2, 'each approved line appears exactly once')
    main = main.replace(line, '')
  }
  assert.equal(createHash('sha256').update(main).digest('hex'), '54b7cfe246683b6dc2e8225fa23751980e9f4d12bd9f12fdfc1975657195b0c4')
})

test('the listener state main compares with is one wake.cjs really sets', () => {
  const wake = readFileSync(new URL('./lib/wake.cjs', import.meta.url), 'utf8')
  assert.match(wake, /set\('listening'/)
  assert.doesNotMatch(wake, /set\('running'/)
})
