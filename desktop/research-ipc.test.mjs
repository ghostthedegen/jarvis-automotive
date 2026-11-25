import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const dir = fileURLToPath(new URL('.', import.meta.url))
const read = (rel) => readFileSync(join(dir, rel), 'utf8')

test('research adds no IPC channel and no preload object: it rides the bridge socket', () => {
  assert.ok(!/research/i.test(read('preload.cjs')), 'preload exposes nothing about research')
  assert.ok(!/research/i.test(read('main.cjs')), 'the main process has no research handler')
  // lib/bridge.cjs alone may name the JARVIS_RESEARCH launch gate (research-flag.test.mjs); no other shell file knows research.
  for (const f of readdirSync(join(dir, 'lib')).filter((x) => x.endsWith('.cjs') && x !== 'bridge.cjs')) {
    assert.ok(!/research/i.test(read(join('lib', f))), `desktop/lib/${f}`)
  }
})

test('the only research mention in the shell is the isolated-profile gate in lib/bridge.cjs', () => {
  const bridge = read('lib/bridge.cjs')
  assert.equal([...bridge.matchAll(/JARVIS_RESEARCH/g)].length >= 1, true)
  assert.ok(bridge.includes('researchFlag'))
  assert.ok(!/research/i.test(bridge.replace(/researchFlag|JARVIS_RESEARCH|Research Workspace|research\b/gi, '')))
})
