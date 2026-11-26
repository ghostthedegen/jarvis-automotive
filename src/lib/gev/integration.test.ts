import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { AREAS, routeFor } from '../assistant/navigation'
import { deckShown, panelsFor } from '../assistant/layout'

const ws = { scanOpen: false, recordsOpen: false }

test('the globe is a full page: its own panel, no deck, both workspaces put away', () => {
  assert.deepEqual([...panelsFor('globe', ws)], ['globe'])
  assert.equal(deckShown('globe'), false)
  assert.deepEqual(routeFor('globe', { kind: 'scan', tab: 'live' }), { scan: null, records: null })
  assert.equal(panelsFor('home', ws).size, 0)
  assert.equal(AREAS.length, 4)
  assert.ok(!AREAS.some((a) => a.id === 'globe'))
})

test('new globe files never touch the microphone, wake word or voice engine', () => {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const files = [...readdirSync(here).filter((f) => !f.endsWith('.test.ts')).map((f) => join(here, f)), join(here, '../../ui/GlobeArea.tsx'), join(here, '../../gevStore.ts')]
  const banned = /\b(?:vad|voiceStandby|claimMic|mic-claim|getUserMedia|wake|alwaysReady|speaker|voiceEngine)\b/i
  for (const f of files) assert.ok(!banned.test(readFileSync(f, 'utf8')), f)
})
