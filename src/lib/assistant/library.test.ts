import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DETAIL_MARK } from '../answer'
import { buildResult, errorResult, garageResult, type Result } from './blocks'
import { canPin, dayIn, findLast, LIBRARY_KEY, LIBRARY_MAX, libraryOrder, loadLibrary, persistable, saveLibrary, search, upsert } from './library'
import type { Plan } from '../garage/types'

function memory() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  }
}

const day = (y: number, mo: number, d: number) => new Date(y, mo - 1, d, 10).getTime()

const diagnosis = (code: string, vehicle: string, at: number): Result =>
  buildResult([`The ${code} code is the lead, sir.`, DETAIL_MARK, `Vehicle: ${vehicle}`, 'Fault codes:', `- ${code} reported`, 'Tests:', '1. Smoke test.'].join('\n'), {
    requestId: 'r1',
    final: true,
    createdAt: at,
    turnId: 't1',
  })

const plan: Plan = { planId: 'p1', kind: 'write', title: 'Add customer', warnings: [], duplicates: [], blocked: null, requiresAck: false, undoes: null, focus: null, changes: [], expiresInMs: 1 }

test('only results with nothing personal in them are written to storage', () => {
  const garage = garageResult('r2', plan, { type: 'add_customer', customer: { name: 'Sam Patel', phone: '07700 900123' } }, 'On screen.')
  const err = errorResult('r3', { failed: 'Lost', understood: 'my customer Sam Patel' })
  const streaming = { ...diagnosis('P0299', 'BMW 320d', day(2026, 11, 12)), final: false }
  assert.equal(persistable(garage), false)
  assert.equal(persistable(err), false)
  assert.equal(persistable(streaming), false)
  assert.equal(persistable(diagnosis('P0299', 'BMW 320d', day(2026, 11, 12))), true)

  const s = memory()
  saveLibrary([garage, err, diagnosis('P0299', 'BMW 320d', day(2026, 11, 12))], s)
  const raw = s.raw.get(LIBRARY_KEY)!
  assert.ok(!raw.includes('Sam Patel'), 'no customer name')
  assert.ok(!raw.includes('07700'), 'no phone number')
  assert.ok(!raw.includes('my customer'), 'no transcript')
  assert.ok(!raw.includes('"turnId"'), 'no link to the conversation')
  assert.ok(!raw.includes('"requestId":"r'), 'no request id')
  assert.equal(loadLibrary(s).length, 1)
})

test('reopening the previous report after a restart', () => {
  const s = memory()
  const older = diagnosis('P0401', 'Golf', day(2026, 11, 10))
  const newer = diagnosis('P0299', 'BMW 320d', day(2026, 11, 12))
  saveLibrary([newer, older], s)
  const back = loadLibrary(s)
  assert.equal(findLast(back, 'report')?.tags.codes[0], 'P0299')
  assert.equal(findLast(back, 'report', newer.id)?.tags.codes[0], 'P0401')
  assert.equal(findLast(back, 'chart'), null)
  assert.equal(findLast(back, 'procedure')?.id, newer.id)
})

test('storage that is unreadable or tampered with gives nothing, not a crash', () => {
  const s = memory()
  s.setItem(LIBRARY_KEY, '{not json')
  assert.deepEqual(loadLibrary(s), [])
  s.setItem(LIBRARY_KEY, JSON.stringify([{ id: 'x', title: 'x', createdAt: 1, kind: 'garage', blocks: [], sessionOnly: false }]))
  assert.deepEqual(loadLibrary(s), [])
  assert.deepEqual(loadLibrary(null), [])
  const full = { ...memory(), setItem: () => { throw new Error('QuotaExceeded') } }
  assert.equal(saveLibrary([diagnosis('P0299', 'BMW', 1)], full), false)
})

test('search by fault code, vehicle, title words and date', () => {
  const now = new Date(2026, 10, 12, 15)
  const list = [diagnosis('P0299', 'BMW 320d', day(2026, 11, 12)), diagnosis('P0401', 'VW Golf', day(2026, 11, 11)), diagnosis('P0420', 'Ford Focus', day(2026, 10, 3))]
  assert.equal(search(list, 'p0401', now)[0].tags.codes[0], 'P0401')
  assert.equal(search(list, 'golf', now)[0].tags.codes[0], 'P0401')
  assert.equal(search(list, 'BMW today', now).length, 1)
  assert.equal(search(list, 'yesterday', now)[0].tags.codes[0], 'P0401')
  assert.equal(search(list, '3 October', now)[0].tags.codes[0], 'P0420')
  assert.equal(search(list, '03/10/2026', now)[0].tags.codes[0], 'P0420')
  assert.equal(search(list, 'focus yesterday', now).length, 0)
  assert.equal(dayIn('nothing here', now), null)
})

test('upsert: newest first, updated in place, capped', () => {
  const a = diagnosis('P0299', 'A', 1)
  const b = diagnosis('P0401', 'B', 2)
  let list = upsert(upsert([], a), b)
  assert.deepEqual(list.map((r) => r.id), [b.id, a.id])
  // Completing the older one does not make it the latest.
  list = upsert(list, { ...a, title: 'completed' })
  assert.deepEqual(list.map((r) => r.id), [b.id, a.id])
  assert.equal(list[1].title, 'completed')
  for (let i = 0; i < LIBRARY_MAX + 5; i++) list = upsert(list, diagnosis('P0300', String(i), i))
  assert.equal(list.length, LIBRARY_MAX)
})

test('plain answers and anything that looks like a person stay in this session', () => {
  const plain = buildResult('The battery reads 12.6 volts, sir. That is healthy.', { requestId: 'r1', final: true })
  assert.equal(plain.kind, 'answer')
  assert.equal(persistable(plain), false, 'a conversational answer is the likeliest to repeat a name')
  const base = diagnosis('P0299', 'BMW 320d', day(2026, 11, 12))
  for (const personal of ['Mrs Patel asked for it back by five.', 'Call the owner on 07700 900123.', 'Email sam@example.com the report.', 'Customer is John, collecting Friday.', 'Deliver to SW1A 1AA.']) {
    const r = { ...base, summary: `${base.summary} ${personal}` }
    assert.equal(persistable(r), false, personal)
  }
  // The car itself is not a person: codes, registrations and readings are kept.
  assert.equal(persistable({ ...base, summary: `${base.summary} GK53 UJL, boost 1.2 bar at 2500 rpm.` }), true)
})

test('a stored record missing what its blocks need is ignored, not rendered', () => {
  const good = diagnosis('P0299', 'BMW 320d', day(2026, 11, 12))
  const s = memory()
  const broken = [
    { ...good, blocks: [{ id: 'x', kind: 'diagnosis' }] },
    { ...good, tags: undefined },
    { ...good, summary: 7 },
    { ...good, blocks: [{ id: 'g', kind: 'garage', planId: 'p', customer: 'Sam', phone: '0', registration: '', warnings: [], blocked: null, requiresAck: false, operation: '' }] },
    { ...good, kind: 'answer' },
    { ...good, final: false },
  ]
  s.setItem(LIBRARY_KEY, JSON.stringify([...broken, { ...good, requestId: '' }]))
  const loaded = loadLibrary(s)
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].id, good.id)
})

test('result ids survive a restart without colliding, and block ids survive a rebuild', () => {
  const a = buildResult('One.', { requestId: 'r1', final: true })
  const b = buildResult('Two.', { requestId: 'r1', final: true })
  assert.notEqual(a.id, b.id, 'the same request number after a restart is a different result')
  assert.ok(!a.id.includes('r1'))
  const text = ['The P0299 code is the lead, sir.', DETAIL_MARK, 'Fault codes:', '- P0299 underboost', 'Tests:', '1. Smoke test.']
  const partial = buildResult(text.slice(0, 4).join('\n'), { requestId: 'r1', final: false, id: 'res-x' })
  const whole = buildResult(text.join('\n'), { requestId: 'r1', final: true, id: 'res-x' })
  // A block that is still the same kind of block keeps its id as more text arrives.
  const same = partial.blocks.filter((p) => whole.blocks.some((w) => w.kind === p.kind))
  assert.ok(same.some((p) => p.kind === 'answer'))
  for (const blk of same) assert.ok(whole.blocks.some((w) => w.id === blk.id && w.kind === blk.kind), `${blk.kind} kept its id`)
  // And rebuilding the same text gives the same ids.
  assert.deepEqual(buildResult(text.join('\n'), { requestId: 'r1', final: true, id: 'res-x' }).blocks.map((b) => b.id), whole.blocks.map((b) => b.id))
})

test('pinned results are kept past the cap, listed first, and survive a restart', () => {
  const old = { ...diagnosis('P0101', 'Old', 1), pinned: true }
  let list = upsert([], old)
  for (let i = 0; i < LIBRARY_MAX + 5; i++) list = upsert(list, diagnosis(`P0${300 + i}`, `V${i}`, 10 + i))
  assert.ok(list.some((r) => r.id === old.id), 'pinned result kept')
  assert.equal(list.filter((r) => !r.pinned).length, LIBRARY_MAX)
  assert.equal(libraryOrder(list)[0].id, old.id)
  // Rebuilding the pinned result as it streams keeps the pin.
  const rebuilt = upsert(list, { ...old, pinned: undefined })
  assert.equal(rebuilt.find((r) => r.id === old.id)?.pinned, true)
  const s = memory()
  assert.equal(saveLibrary(list, s as unknown as Storage), true)
  const back = loadLibrary(s as unknown as Storage)
  assert.equal(back.find((r) => r.id === old.id)?.pinned, true)
})

test('only results that may be stored can be pinned', () => {
  assert.equal(canPin(diagnosis('P0299', 'BMW', 1)), true)
  assert.equal(canPin(buildResult('Just a plain chat answer.', { requestId: 'r', final: true })), false)
  assert.equal(canPin(garageResult('r2', plan, { type: 'add_customer', customer: { name: 'Sam Patel', phone: '07700 900123' } }, 'On screen.')), false)
})
