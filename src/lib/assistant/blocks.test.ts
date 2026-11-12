import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DETAIL_MARK } from '../answer'
import type { Recording } from '../scan/types'
import type { Action, Plan } from '../garage/types'
import {
  buildResult,
  chartsFrom,
  cleanInline,
  codesIn,
  errorResult,
  garageResult,
  layoutBlocks,
  MAX_PRIMARY,
  plainResult,
  spokenFor,
  stageLayout,
  type Block,
  type DiagnosisBlock,
} from './blocks'

const DIAGNOSIS = [
  'Sir, the underboost code is the lead, but nothing is confirmed yet. Start with a smoke test of the intake. Shall I walk you through the checks?',
  DETAIL_MARK,
  'Vehicle: BMW 320d, 2016 [Mechanic]. Engine variant not known.',
  'Fault codes:',
  '- P0299 [current] Turbocharger underboost [Scanner p2 L9]',
  '- P0401 [stored] EGR flow insufficient [Scanner p2 L10]',
  'Severity: Drive gently and book it in; limp mode is likely under load.',
  'Safety:',
  '- Let the engine cool before touching the turbo or EGR pipework.',
  'Evidence:',
  '- Boost pressure 1.1 bar against 1.8 bar requested at 2,500 rpm [Scanner row 7]',
  'Possible causes:',
  '1. Boost leak between turbo and intake [Interpretation]',
  '2. Sticking variable vane actuator [Interpretation]',
  'Tests:',
  '1. Smoke test the intake tract.',
  '2. Check the vane actuator moves through its full travel.',
  '3. Compare requested and actual boost in live data on a road test.',
  'Missing information:',
  '- A live-data recording as a CSV.',
  'References:',
  '- No verified reference consulted.',
  'Status: All faults suspected; nothing technician-confirmed.',
].join('\n')

const opts = { requestId: 'r1', final: true }

test('a plain answer is one answer block, with the closing offer as the next step', () => {
  const r = buildResult('The battery is at twelve point four volts, sir. Shall I log it?', opts)
  assert.equal(r.kind, 'answer')
  assert.equal(r.blocks.length, 1)
  const b = r.blocks[0] as Extract<Block, { kind: 'answer' }>
  assert.equal(b.text, 'The battery is at twelve point four volts, sir.')
  assert.equal(b.next, 'Shall I log it?')
})

test('an important value is highlighted only when one was actually written', () => {
  const r = buildResult('Charging voltage read 14.2 V at idle.', opts)
  assert.equal((r.blocks[0] as Extract<Block, { kind: 'answer' }>).highlight, '14.2 V')
  const none = buildResult('The render is complete.', opts)
  assert.equal((none.blocks[0] as Extract<Block, { kind: 'answer' }>).highlight, null)
})

test('automotive diagnosis: codes, meaning, severity, causes, ordered checks, safety, evidence', () => {
  const r = buildResult(DIAGNOSIS, opts)
  assert.equal(r.kind, 'diagnosis')
  const d = r.blocks.find((b) => b.kind === 'diagnosis') as DiagnosisBlock
  assert.deepEqual(d.codes, ['P0299', 'P0401'])
  assert.equal(d.meaning.length, 2)
  assert.match(d.severity, /^Drive gently/)
  assert.deepEqual(d.causes.map((c) => c.split(' [')[0]), ['Boost leak between turbo and intake', 'Sticking variable vane actuator'])
  assert.equal(d.checks.length, 3)
  assert.match(d.checks[0], /^Smoke test/)
  assert.equal(d.safety.length, 1)
  assert.equal(d.evidence.length, 1)
  assert.match(d.vehicle, /BMW 320d/)
  assert.equal(r.title, 'P0299 · P0401 — BMW 320d')
  assert.deepEqual(r.tags.codes, ['P0299', 'P0401'])
})

test('a diagnosis brings its checklist and notes; "no verified reference" is not counted as a source', () => {
  const r = buildResult(DIAGNOSIS, opts)
  const kinds = r.blocks.map((b) => b.kind)
  assert.deepEqual(kinds, ['answer', 'diagnosis', 'checklist', 'report', 'sources'])
  const src = r.blocks.find((b) => b.kind === 'sources') as Extract<Block, { kind: 'sources' }>
  assert.deepEqual(src.sources, [])
  assert.equal(src.note, 'No verified reference consulted.')
})

test('severity is never invented: an answer without it says it was not assessed', () => {
  const r = buildResult(DIAGNOSIS.replace(/^Severity:.*\n/m, ''), opts)
  const d = r.blocks.find((b) => b.kind === 'diagnosis') as DiagnosisBlock
  assert.equal(d.severity, '')
})

test('sources are only those the answer named', () => {
  const r = buildResult(DIAGNOSIS.replace('- No verified reference consulted.', '- BMW TIS: N47 boost control\n- Workshop bulletin SI 11 03 13'), opts)
  const src = r.blocks.find((b) => b.kind === 'sources') as Extract<Block, { kind: 'sources' }>
  assert.equal(src.sources.length, 2)
  const plain = buildResult('It is fourteen degrees.', opts)
  assert.equal(plain.blocks.some((b) => b.kind === 'sources'), false)
})

test('a report: title, executive summary, findings, recommendations, notes', () => {
  const text = [
    'The fleet is mostly healthy, but two vans are overdue.',
    DETAIL_MARK,
    'Fleet summary:',
    'Findings:',
    '- Twelve vans serviced on time.',
    '- Two vans overdue by a month.',
    'Recommendations:',
    '- Book the two overdue vans this week.',
    'Background:',
    '- Figures from the service log.',
  ].join('\n')
  const r = buildResult(text, opts)
  assert.equal(r.kind, 'report')
  const rep = r.blocks.find((b) => b.kind === 'report') as Extract<Block, { kind: 'report' }>
  assert.equal(rep.findings.length, 2)
  assert.equal(rep.recommendations.length, 1)
  assert.ok(rep.notes.some((n) => /Figures from the service log/.test(n)))
  assert.equal(rep.summary, 'The fleet is mostly healthy, but two vans are overdue.')
})

test('a numbered procedure becomes a checklist', () => {
  const r = buildResult(['Here is the order, sir.', DETAIL_MARK, '1. Disconnect the battery.', '2. Remove the cover.', '3. Unplug the sensor.'].join('\n'), opts)
  assert.equal(r.kind, 'procedure')
  const c = r.blocks.find((b) => b.kind === 'checklist') as Extract<Block, { kind: 'checklist' }>
  assert.deepEqual(c.steps, ['Disconnect the battery.', 'Remove the cover.', 'Unplug the sensor.'])
})

test('streaming Markdown: no raw markup and no half line is ever laid out', () => {
  const full = ['**Sir**, the *likely* cause is a `boost leak`.', DETAIL_MARK, '## Possible causes:', '- **Boost leak** at the intercooler', '- Vane actuator', ''].join('\n')
  const finalCauses = (buildResult(full, opts).blocks.find((b) => b.kind === 'diagnosis') as DiagnosisBlock).causes
  assert.deepEqual(finalCauses, ['Boost leak at the intercooler', 'Vane actuator'])
  for (let n = 1; n <= full.length; n++) {
    const r = buildResult(full.slice(0, n), { requestId: 'r1', final: false })
    const shown = JSON.stringify(r.blocks)
    assert.ok(!shown.includes('**'), `bold markup at ${n}: ${shown}`)
    assert.ok(!shown.includes('`'), `code markup at ${n}`)
    assert.ok(!/"#|\\n#/.test(shown), `heading markup at ${n}`)
    assert.ok(!shown.includes('[DET'), `half a marker at ${n}`)
    // A list line is only laid out once it is complete.
    const dx = r.blocks.find((b) => b.kind === 'diagnosis') as DiagnosisBlock | undefined
    if (dx) assert.ok(dx.causes.every((c) => finalCauses.includes(c)), `half a line laid out at ${n}: ${dx.causes}`)
  }
  const done = buildResult(full, opts)
  assert.match((done.blocks[0] as Extract<Block, { kind: 'answer' }>).text, /^Sir, the likely cause is a boost leak\.$/)
})

test('cleanInline strips inline markup and keeps the words', () => {
  assert.equal(cleanInline('## **Tests**: run `smoke`'), 'Tests: run smoke')
  assert.equal(cleanInline('* item'), '- item')
  assert.equal(cleanInline('2 * 3 = 6'), '2 * 3 = 6')
})

test('long answers: at most four primary blocks; the rest wait behind Show all; sources never primary', () => {
  const blocks: Block[] = Array.from({ length: 7 }, (_, i) => ({ id: `b${i}`, kind: 'answer' as const, text: `Part ${i}`, highlight: null, next: null }))
  blocks.push({ id: 's', kind: 'sources', sources: ['A'], note: '' })
  const l = layoutBlocks(blocks, 99)
  assert.equal(l.primary.length, MAX_PRIMARY)
  assert.equal(l.stacked.length, 3)
  assert.equal(l.sources?.id, 's')
  assert.ok(!l.primary.some((b) => b.kind === 'sources'))
  assert.equal(layoutBlocks(blocks, 2).primary.length, 2)
})

test('a very long answer keeps every word, in one block that scrolls', () => {
  const long = 'Word '.repeat(1500).trim() + '.'
  const r = buildResult(long, opts)
  assert.equal(r.blocks.length, 1)
  assert.equal((r.blocks[0] as Extract<Block, { kind: 'answer' }>).text.length, long.length)
})

test('layout at 1366×768, 1920×1080, 150% scaling and narrow windows', () => {
  assert.deepEqual(stageLayout(1366, 768), { columns: 2, maxPrimary: 2 })
  assert.deepEqual(stageLayout(1920, 1080), { columns: 2, maxPrimary: 4 })
  assert.deepEqual(stageLayout(1280, 720), { columns: 2, maxPrimary: 2 }) // 1920×1080 at 150%
  assert.deepEqual(stageLayout(800, 900), { columns: 1, maxPrimary: 2 })
  for (const [w, h] of [[1366, 768], [1920, 1080], [1280, 720], [2560, 1440], [800, 600]]) {
    assert.ok(stageLayout(w, h).maxPrimary <= MAX_PRIMARY)
  }
})

const recording: Recording = {
  id: 'rec1',
  file: 'roadtest.csv',
  headerLine: 1,
  time: { header: 'Time (s)', unit: 's', format: 'elapsed', first: '0' },
  t: [0, 1, 2, 3, 4],
  lines: [2, 3, 4, 5, 6],
  channels: [
    { id: 'c1', header: 'Boost pressure (bar)', name: 'Boost pressure', unit: 'bar', quantity: 'pressure', values: [1.0, 1.2, null, 1.6, 1.1], invalid: 0 },
    { id: 'c2', header: 'Coolant temperature', name: 'Coolant temperature', unit: '°C', quantity: 'temperature', values: [80, 81, 82, 83, 84], invalid: 0 },
  ],
  issues: [],
}

test('charts only from recorded samples, only for channels the answer names', () => {
  const charts = chartsFrom('The boost pressure falls away under load.', [recording])
  assert.equal(charts.length, 1)
  const c = charts[0]
  assert.equal(c.title, 'Boost pressure')
  assert.equal(c.unit, 'bar')
  assert.equal(c.min, 1.0)
  assert.equal(c.max, 1.6)
  assert.equal(c.latest, 1.1)
  assert.equal(c.samples, 4)
  assert.match(c.explanation, /roadtest\.csv/)
  assert.deepEqual(chartsFrom('Nothing about channels here.', [recording]), [])
  assert.deepEqual(chartsFrom('The boost pressure is low.', []), [])
})

test('no chart when the data does not exist', () => {
  const thin: Recording = { ...recording, channels: [{ ...recording.channels[0], values: [1.2, null, null, null, null] }] }
  assert.deepEqual(chartsFrom('boost pressure', [thin]), [])
  const r = buildResult('The boost pressure looks low, sir.', opts)
  assert.equal(r.blocks.some((b) => b.kind === 'chart'), false)
})

test('customer and vehicle action: the preview, never a claim it was saved; kept for this session only', () => {
  const plan: Plan = {
    planId: 'p1',
    kind: 'write',
    title: 'Add customer and vehicle',
    warnings: ['Check the registration GK53 UJL'],
    duplicates: [],
    blocked: null,
    requiresAck: true,
    undoes: null,
    focus: null,
    changes: [],
    expiresInMs: 60_000,
  }
  const action: Action = { type: 'add_customer_vehicle', customer: { name: 'Sam Patel', phone: '07700 900123' }, vehicle: { registration: 'GK53 UJL' } }
  const r = garageResult('r9', plan, action, 'The change is on screen, sir. Confirm it to save.')
  const g = r.blocks[0] as Extract<Block, { kind: 'garage' }>
  assert.equal(g.customer, 'Sam Patel')
  assert.equal(g.phone, '07700 900123')
  assert.equal(g.registration, 'GK53 UJL')
  assert.equal(g.operation, 'Add customer and vehicle')
  assert.equal(g.requiresAck, true)
  assert.equal(r.sessionOnly, true)
  assert.ok(!/saved/i.test(JSON.stringify(g).replace('Confirm it to save', '')))
})

test('error result: what failed, what was understood, nothing more', () => {
  const r = errorResult('r3', { failed: 'The bridge went quiet.', understood: 'explain P0420' })
  const e = r.blocks[0] as Extract<Block, { kind: 'error' }>
  assert.equal(e.failed, 'The bridge went quiet.')
  assert.equal(e.understood, 'explain P0420')
  assert.deepEqual(e.known, [])
  assert.equal(r.sessionOnly, true)
  assert.deepEqual(r.tags.codes, ['P0420'])
})

test('walk-through speech is the block\'s own content, without links or labels', () => {
  const b: Block = { id: 'a', kind: 'answer', text: 'See https://example.com/page for the diagram. The leak is at the intercooler.', highlight: null, next: null }
  const s = spokenFor(b)
  assert.ok(!s.includes('http'))
  assert.match(s, /The leak is at the intercooler/)
  const r = buildResult(DIAGNOSIS, opts)
  const d = r.blocks.find((x) => x.kind === 'diagnosis')!
  const said = spokenFor(d)
  assert.ok(!/Scanner p2|row 7|\[/.test(said), said)
  assert.equal(spokenFor(r.blocks.find((x) => x.kind === 'sources')!), '')
})

test('the copy of a result is its visible text', () => {
  const r = buildResult(DIAGNOSIS, opts)
  const text = plainResult(r)
  assert.match(text, /Smoke test the intake tract/)
  assert.match(text, /No verified reference consulted/)
})

test('fault codes are read as written', () => {
  assert.deepEqual(codesIn('p0299 and U0100-00, then P0299 again'), ['P0299', 'U0100-00'])
})

test('the stylesheet carries the HUD reduced-motion and short-window rules', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')
  const hud = css.slice(css.indexOf('/* -- Assistant HUD'))
  assert.match(hud, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.hud-dot-listening/)
  assert.match(hud, /@media \(max-height: 800px\)/)
  assert.match(hud, /\.hud-block-body \{[\s\S]*overflow-y: auto/)
  // Nothing tiny: every font size in the HUD rules is at least 11.5px.
  for (const m of hud.matchAll(/font-size: (\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 11.5, m[0])
})
