import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sampleReport } from './sample'
import { parseReport, CLIENT_TYPES } from './protocol'
import { deriveCounts } from './counts'
import { vetTopic } from './privacy'
import { failureLine } from './lines'
// @ts-ignore the bridge is plain JavaScript and ships no declarations
import { rig } from '../../../bridge/research/testkit.mjs'
// @ts-ignore the bridge is plain JavaScript and ships no declarations
import { report as bridgeReport, ERR_CODES, REJECT_CODES, CLIENT_TYPES as BRIDGE_TYPES } from '../../../bridge/research/schema.mjs'
// @ts-ignore the bridge is plain JavaScript and ships no declarations
import { deriveCounts as bridgeCounts } from '../../../bridge/research/counts.mjs'
// @ts-ignore the bridge is plain JavaScript and ships no declarations
import { vetTopic as bridgeVet } from '../../../bridge/research/sanitise.mjs'

test('the renderer sample report is a valid bridge report, so the two schemas agree on shape', () => {
  for (const options of [{}, { failedComparison: true }, { small: true }]) {
    const r = bridgeReport.safeParse(sampleReport(options))
    assert.equal(r.success, true, JSON.stringify(r.error?.issues?.slice(0, 3)))
  }
})

test('a report built by the bridge engine is accepted by the renderer, and both derive the same counts', async () => {
  const job = await rig().run()
  const parsed = parseReport(JSON.parse(JSON.stringify(job.report)))
  assert.ok(parsed)
  assert.deepEqual(deriveCounts(parsed), bridgeCounts(job.report))
  assert.deepEqual(deriveCounts(sampleReport()), bridgeCounts(sampleReport()))
  const degraded = await rig({ modelOptions: { failBlocks: { comparison: 1 } } }).run()
  assert.deepEqual(deriveCounts(parseReport(JSON.parse(JSON.stringify(degraded.report)))!), bridgeCounts(degraded.report))
})

test('the renderer may send the same six frame types the bridge accepts', () => {
  assert.deepEqual([...CLIENT_TYPES].sort(), [...BRIDGE_TYPES].sort())
})

test('every fixed error and rejection code has its own spoken line', () => {
  for (const code of [...ERR_CODES, ...REJECT_CODES]) {
    if (code === 'internal') continue
    assert.notEqual(failureLine(code), failureLine('internal'), code)
  }
})

test('the renderer and the bridge refuse the same private topics and accept the same plain ones', () => {
  const topics = [
    'Zorblax-9 hover-bikes', 'Nimbus quantum kettles', 'ab', 'x'.repeat(201), 'tyres for AB12 CDE', 'ring 07700 900123', 'mail jo@example.com',
    'garage near SW1A 1AA', 'a reply for Mr Patel', 'customer John said', 'read C:\\Users\\me\\notes.txt', 'open /home/ghost/x', 'see https://a.example/page',
    'the car WVWZZZ1JZXW000001', 'best electric kettles in 2026',
  ]
  for (const t of topics) {
    const a = vetTopic(t)
    const b = bridgeVet(t)
    assert.equal(a.ok, b.ok, t)
    if (!a.ok && !b.ok) assert.equal(a.code, b.code, t)
  }
})
