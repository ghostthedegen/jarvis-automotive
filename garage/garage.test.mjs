import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createGarageHost } from './host.mjs'
import { writeAtomic, sniffReceipt, safeFileName } from './store.mjs'
import * as v from './validate.mjs'
import * as W from './workbook.mjs'

const fresh = () => mkdtempSync(path.join(tmpdir(), 'jarvis-garage-'))

async function host() {
  const root = fresh()
  const h = createGarageHost({ root })
  const call = async (op, args) => {
    const r = await h.call(op, args)
    return r
  }
  const ok = async (op, args) => {
    const r = await h.call(op, args)
    assert.equal(r.ok, true, `${op} failed: ${JSON.stringify(r.error)}`)
    return r.result
  }
  return { root, h, call, ok }
}

/** Preview and confirm in one go, as the mechanic clicking Confirm would. */
async function confirm(g, action, { acknowledged = false } = {}) {
  const plan = await g.ok('preview', { action })
  assert.equal(plan.blocked, null, `blocked: ${plan.blocked}`)
  return g.ok('commit', { planId: plan.planId, acknowledged })
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')

/* ---------------------------------------------------------------- validation */

test('validation keeps leading zeros, reads UK dates and refuses impossible ones', () => {
  assert.equal(v.phone('phone', '07700 900123'), '07700 900123')
  assert.equal(v.phoneKey('+44 7700 900123'), v.phoneKey('07700900123'))
  assert.throws(() => v.phone('phone', '=1+1'), v.FieldError)
  assert.equal(v.calendarDate('d', '05/01/2024'), '2024-01-05')
  assert.equal(v.calendarDate('d', '5 Jan 2024'), '2024-01-05')
  assert.throws(() => v.calendarDate('d', '31/02/2024'), /not a real date/)
  assert.throws(() => v.calendarDate('d', '01/01/2099'), /future/)
  assert.equal(v.pence('t', '£1,234.50'), 123450)
  assert.equal(v.pence('t', 0.1 + 0.2), 30)
  assert.throws(() => v.pence('t', '-5'), v.FieldError)
  assert.throws(() => v.pence('t', '12.345'), v.FieldError)
  assert.equal(v.registration('r', 'ab12cde'), 'AB12 CDE')
  assert.throws(() => v.registration('r', 'HELLO'), /registration/)
  assert.equal(v.mileage('m', '87,000'), 87000)
  assert.equal(v.mileage('m', '87k'), 87000)
  assert.throws(() => v.vin('vin', 'IOQ45678901234567'), v.FieldError)
})

test('text that could be read as a formula is neutralised, and names refuse it', () => {
  assert.equal(v.safeText('notes', '=HYPERLINK("http://evil","x")'), `'=HYPERLINK("http://evil","x")`)
  assert.equal(v.safeText('notes', '@SUM(A1)'), `'@SUM(A1)`)
  assert.equal(v.safeText('notes', '+cmd'), `'+cmd`)
  assert.equal(v.safeText('notes', 'plain'), 'plain')
  assert.throws(() => v.personName('name', '=cmd|calc'), v.FieldError)
  assert.equal(safeFileName('../../=evil.xlsx'), 'evil')
})

test('ids are stable-format and distinct', () => {
  const ids = new Set(Array.from({ length: 2000 }, () => v.newId('CUS')))
  assert.equal(ids.size, 2000)
  for (const id of ids) assert.match(id, v.ID_PATTERN)
})

/* ------------------------------------------------------------- workflows 1-4 */

test('1-4: create a workbook, add a customer, add and link a vehicle, update its mileage', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', { name: 'Smith Motors' })
  assert.equal(st.active.writable, true)
  assert.deepEqual(st.active.counts, { customer: 0, vehicle: 0, purchase: 0, activity: 0 })

  const added = await confirm(g, { type: 'add_customer', customer: { name: 'James Wilson', phone: '07700 900123' } })
  const cus = added.changes[0].id
  assert.match(cus, /^CUS-/)

  const car = await confirm(g, {
    type: 'add_vehicle',
    customer: { name: 'james wilson' },
    vehicle: { make: 'ford', model: 'Focus', year: 2018, registration: 'ab18 xyz' },
  })
  const veh = car.changes[0].id

  const plan = await g.ok('preview', { action: { type: 'update_vehicle', vehicle: { id: veh }, changes: { mileage: '87,000' } } })
  assert.equal(plan.changes[0].rows[0].after, '87,000 miles')
  await g.ok('commit', { planId: plan.planId })

  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.customers[0].phone, '07700 900123', 'leading zero kept')
  assert.equal(rec.vehicles[0].customerId, cus)
  assert.equal(rec.vehicles[0].make, 'Ford')
  assert.equal(rec.vehicles[0].registration, 'AB18 XYZ')
  assert.equal(rec.vehicles[0].mileage, 87000)
  assert.equal(rec.vehicles[0].version, 2)
  assert.equal(rec.activity.length, 3)
  assert.ok(rec.activity.every((a) => !String(a.changes).includes('900123')), 'no phone number in the activity log')

  // The phone column is real text in the file, not a number.
  const file = path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)
  const zip = await JSZip.loadAsync(readFileSync(file))
  const strings = await zip.file('xl/sharedStrings.xml').async('string')
  assert.match(strings, /07700 900123/)

  // A backup was taken before each change.
  assert.equal(readdirSync(path.join(g.root, 'backups', st.active.id)).filter((f) => f.endsWith('.xlsx')).length, 3)
})

/* ------------------------------------------------- customer and vehicle at once */

const JAMES = { name: 'James Wilson', phone: '07700 900123' }
const wbFile = (g, st) => path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)

test('a new customer and their registration are saved together, from one preview', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const plan = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'gk53ujl' } } })
  assert.equal(plan.title, 'Add customer and vehicle')
  assert.equal(plan.blocked, null)
  assert.equal(plan.requiresAck, false)
  assert.deepEqual(plan.changes.map((c) => [c.op, c.type]), [['insert', 'customer'], ['insert', 'vehicle']])
  const owner = plan.changes[1].rows.find((r) => r.field === 'customerId')
  assert.equal(owner.after, 'James Wilson (new customer above)')
  assert.ok(plan.changes[1].rows.some((r) => r.field === 'registration' && r.after === 'GK53 UJL'))
  // No make, model or VIN was asked for.
  assert.ok(!plan.changes[1].rows.some((r) => ['make', 'model', 'vin'].includes(r.field)))

  const done = await g.ok('commit', { planId: plan.planId })
  assert.equal(done.summary, 'New customer James Wilson added, with GK53 UJL linked to them.')
  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.vehicles.length, 1)
  assert.equal(rec.vehicles[0].customerId, rec.customers[0].id)
  assert.equal(rec.vehicles[0].registration, 'GK53 UJL')
  assert.equal(rec.vehicles[0].make, '')
  assert.equal(rec.activity.length, 2, 'one activity line per record')
  assert.equal(new Set(rec.activity.map((a) => a.opId)).size, 1, 'both under one operation')
  assert.equal(readdirSync(path.join(g.root, 'backups', st.active.id)).filter((f) => f.endsWith('.xlsx')).length, 1, 'one save, one backup')
})

test('a customer already on file with that phone number gets the vehicle; no second customer', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const cus = (await confirm(g, { type: 'add_customer', customer: JAMES })).changes[0].id
  // The number as said differently still identifies them.
  const plan = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: { name: 'james wilson', phone: '+44 7700 900123' }, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(plan.title, 'Add vehicle to existing customer')
  assert.deepEqual(plan.changes.map((c) => c.type), ['vehicle'])
  assert.equal(plan.requiresAck, false)
  const done = await g.ok('commit', { planId: plan.planId })
  assert.equal(done.summary, 'GK53 UJL added and linked to existing customer James Wilson.')
  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.vehicles[0].customerId, cus)
})

test('a phone number on file for someone else is never linked silently', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Sarah Jones', phone: '07700 900123' } })
  const before = readFileSync(wbFile(g, st))
  const r = await g.call('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'ambiguous')
  assert.match(r.error.message, /already on file for Sarah Jones, not James Wilson/)
  assert.deepEqual(r.error.details.candidates.map((c) => c.label), ['Sarah Jones'])
  assert.deepEqual(readFileSync(wbFile(g, st)), before)
})

test('a name alone that is already on file is handed back to choose; choosing links to that record', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const cus = (await confirm(g, { type: 'add_customer', customer: JAMES })).changes[0].id
  const r = await g.call('preview', { action: { type: 'add_customer_vehicle', customer: { name: 'James Wilson' }, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(r.error.code, 'ambiguous')
  assert.deepEqual(r.error.details.candidates.map((c) => c.id), [cus])
  // What the interface sends after the mechanic picks them (garageStore choose()).
  await confirm(g, { type: 'add_customer_vehicle', customer: { id: cus, name: 'James Wilson' }, vehicle: { registration: 'GK53 UJL' } })
  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.vehicles[0].customerId, cus)
})

test('choosing a customer does not drop what was said: differences from their record still need a tick', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const sarah = (await confirm(g, { type: 'add_customer', customer: { name: 'Sarah Jones', phone: '07700 900123' } })).changes[0].id
  const said = { name: 'James Wilson', phone: '07700 900123', email: 'james@example.com' }
  const r = await g.call('preview', { action: { type: 'add_customer_vehicle', customer: said, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(r.error.code, 'ambiguous')
  // The mechanic chooses Sarah Jones anyway.
  const plan = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: { ...said, id: sarah }, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(plan.requiresAck, true)
  assert.match(plan.warnings[0], /Sarah Jones's name and email on file are different/)
  assert.equal((await g.call('commit', { planId: plan.planId })).error.code, 'blocked')
  await g.ok('commit', { planId: plan.planId, acknowledged: true })
  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.customers[0].name, 'Sarah Jones', 'the chosen record is not edited')
  assert.equal(rec.vehicles[0].customerId, sarah)
})

test('the same name with a different phone is a possible duplicate that needs a tick', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: JAMES })
  const plan = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: { name: 'James Wilson', phone: '07700 900999' }, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(plan.requiresAck, true)
  assert.equal(plan.duplicates[0].strength, 'likely')
  assert.equal((await g.call('commit', { planId: plan.planId })).error.code, 'blocked')
  await g.ok('commit', { planId: plan.planId, acknowledged: true })
  assert.equal((await g.ok('records')).customers.length, 2)
})

test('details that differ from the existing customer are pointed out and left unchanged', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { ...JAMES, email: 'james@example.com' } })
  const plan = await g.ok('preview', {
    action: { type: 'add_customer_vehicle', customer: { ...JAMES, postcode: 'SW1A 1AA' }, vehicle: { registration: 'GK53 UJL' } },
  })
  assert.equal(plan.requiresAck, true)
  assert.match(plan.warnings[0], /postcode on file is different .* will not be changed/)
  await g.ok('commit', { planId: plan.planId, acknowledged: true })
  assert.equal((await g.ok('records')).customers[0].postcode, '')
})

test('a registration already recorded blocks the whole add, for another owner or the same one', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer_vehicle', customer: { name: 'Sarah Jones', phone: '07700 900456' }, vehicle: { registration: 'GK53 UJL' } })
  const before = readFileSync(wbFile(g, st))

  const other = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'gk53 ujl' } } })
  assert.match(other.blocked, /already recorded \(same registration, owned by Sarah Jones\)/)
  assert.equal(other.duplicates.find((d) => d.strength === 'exact').type, 'vehicle')
  assert.equal((await g.call('commit', { planId: other.planId, acknowledged: true })).error.code, 'blocked')

  const same = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: { name: 'Sarah Jones', phone: '07700 900456' }, vehicle: { registration: 'GK53UJL' } } })
  assert.match(same.blocked, /already on Sarah Jones's record/)

  assert.deepEqual(readFileSync(wbFile(g, st)), before, 'neither customer nor vehicle written')
})

test('a cancelled combined preview saves nothing and cannot be confirmed afterwards', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const before = readFileSync(wbFile(g, st))
  const plan = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'GK53 UJL' } } })
  await g.ok('cancel', { planId: plan.planId })
  assert.equal((await g.call('commit', { planId: plan.planId })).error.code, 'expired')
  assert.deepEqual(readFileSync(wbFile(g, st)), before)
  const rec = await g.ok('records')
  assert.equal(rec.customers.length + rec.vehicles.length, 0)
})

test('when saving fails, neither the customer nor the vehicle is written; a retry then saves both', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const file = wbFile(g, st)
  const dir = path.dirname(file)
  const before = readFileSync(file)
  const action = { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'GK53 UJL' } }

  // Excel holding the workbook open.
  const owner = path.join(dir, `~$${st.active.id}.xlsx`)
  writeFileSync(owner, 'owner')
  let plan = await g.ok('preview', { action })
  assert.equal((await g.call('commit', { planId: plan.planId })).error.code, 'locked')
  assert.deepEqual(readFileSync(file), before)
  renameSync(owner, path.join(g.root, 'owner-file-moved-aside'))

  // The disk failing the very last step — the rename over the workbook —
  // after the backup was taken and both records were written and verified.
  plan = await g.ok('preview', { action })
  const realRename = fsp.rename
  mock.method(fsp, 'rename', async (from, to) => {
    if (to === file) throw Object.assign(new Error('simulated disk failure'), { code: 'EIO' })
    return realRename(from, to)
  })
  syncBuiltinESMExports()
  let failed
  try {
    failed = await g.call('commit', { planId: plan.planId })
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'io')
  assert.match(failed.error.message, /Nothing was changed/)
  assert.deepEqual(readFileSync(file), before, 'workbook untouched')
  assert.ok(!readdirSync(dir).some((f) => f.endsWith('.tmp')), 'no half-written file left')
  let rec = await g.ok('records')
  assert.equal(rec.customers.length + rec.vehicles.length, 0)

  await confirm(g, action)
  rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.vehicles[0].customerId, rec.customers[0].id)
})

test('reversing a combined add voids both records together', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const add = await confirm(g, { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'GK53 UJL' } })
  await confirm(g, { type: 'undo', opId: add.opId })
  const rec = await g.ok('records')
  assert.deepEqual([rec.customers[0].status, rec.vehicles[0].status], ['Voided', 'Voided'])
  // Voided records are not duplicates: the same add works again.
  const again = await g.ok('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'GK53 UJL' } } })
  assert.equal(again.blocked, null)
  assert.equal(again.duplicates.length, 0)
})

test('a combined add without a name, or with a malformed plate, is refused', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  assert.equal((await g.call('preview', { action: { type: 'add_customer_vehicle', customer: { phone: '07700 900123' }, vehicle: { registration: 'GK53 UJL' } } })).error.code, 'invalid')
  const bad = await g.call('preview', { action: { type: 'add_customer_vehicle', customer: JAMES, vehicle: { registration: 'HELLO' } } })
  assert.equal(bad.error.code, 'invalid')
  assert.match(bad.error.message, /not a vehicle registration/)
})

test('a lower mileage needs acknowledgement; confirming without it is refused', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_vehicle', vehicle: { registration: 'AB12CDE', mileage: 90000 } })
  const plan = await g.ok('preview', { action: { type: 'update_vehicle', vehicle: { registration: 'ab12 cde' }, changes: { mileage: 80000 } } })
  assert.equal(plan.requiresAck, true)
  const refused = await g.call('commit', { planId: plan.planId })
  assert.equal(refused.ok, false)
  await g.ok('commit', { planId: plan.planId, acknowledged: true })
})

/* --------------------------------------------------------- workflow 6 and 7 */

test('6: duplicate customers are refused (same phone) or flagged (same name)', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'James Wilson', phone: '07700900123' } })

  const same = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Jim Wilson', phone: '+44 7700 900123' } } })
  assert.ok(same.blocked)
  assert.equal(same.duplicates[0].strength, 'exact')
  const refused = await g.call('commit', { planId: same.planId, acknowledged: true })
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'blocked')

  const name = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'JAMES  WILSON' } } })
  assert.equal(name.blocked, null)
  assert.equal(name.requiresAck, true)
  assert.equal(name.duplicates[0].reason, 'same name')
})

test('7: ambiguous and partial customer matches are rejected with candidates, never picked', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'James Wilson', phone: '07700900111' } })
  await confirm(g, { type: 'add_customer', customer: { name: 'James Wilson', phone: '07700900222' } }, { acknowledged: true })
  await confirm(g, { type: 'add_customer', customer: { name: 'Sarah Jameson' } })

  const both = await g.call('preview', { action: { type: 'add_vehicle', customer: { name: 'James Wilson' }, vehicle: { registration: 'XY99ZZZ' } } })
  assert.equal(both.ok, false)
  assert.equal(both.error.code, 'ambiguous')
  assert.equal(both.error.details.candidates.length, 2)

  // A single partial match is still not an answer.
  const partial = await g.call('preview', { action: { type: 'show_history', customer: { name: 'Sarah' } } })
  assert.equal(partial.ok, false)
  assert.equal(partial.error.code, 'ambiguous')
  assert.equal(partial.error.details.candidates.length, 1)

  const none = await g.call('preview', { action: { type: 'show_history', customer: { name: 'Nobody' } } })
  assert.equal(none.error.code, 'not_found')

  // Choosing a candidate by id resolves it.
  const pick = both.error.details.candidates[1].id
  await confirm(g, { type: 'add_vehicle', customer: { id: pick }, vehicle: { registration: 'XY99ZZZ' } })
})

test('6: duplicate vehicles are refused by registration and by VIN', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_vehicle', vehicle: { registration: 'AB12CDE', vin: 'WF0XXXGCDX1234567' } })
  const reg = await g.ok('preview', { action: { type: 'add_vehicle', vehicle: { registration: 'ab12 cde' } } })
  assert.ok(reg.blocked)
  const vin = await g.ok('preview', { action: { type: 'add_vehicle', vehicle: { registration: 'ZZ12ZZZ', vin: 'wf0xxxgcdx1234567' } } })
  assert.ok(vin.blocked)
})

/* --------------------------------------------------------- workflow 5 and 6 */

test('5-6: a receipt is stored with its purchase, and the same receipt is refused twice', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const c = await confirm(g, { type: 'add_customer', customer: { name: 'James Wilson' } })
  await confirm(g, { type: 'add_vehicle', customer: { id: c.changes[0].id }, vehicle: { registration: 'AB18XYZ' } })

  const up = await g.ok('stageReceipt', { name: 'C:\\Users\\x\\receipt.pdf', bytes: PDF })
  assert.equal(up.kind, 'pdf')
  assert.equal(up.duplicateOf, null)

  const action = {
    type: 'add_purchase',
    customer: { registration: 'AB18 XYZ' },
    vehicle: { registration: 'AB18XYZ' },
    purchase: {
      merchant: 'Euro Car Parts',
      receiptNumber: 'INV-1001',
      purchaseDate: '12/03/2025',
      items: [{ description: 'Brake pads', quantity: 2, unitPrice: '24.99', lineTotal: '49.98' }],
      subtotal: '49.98',
      vat: '10.00',
      total: '59.98',
    },
    receipt: { uploadId: up.uploadId },
  }
  const done = await confirm(g, action)
  const rec = await g.ok('records')
  const p = rec.purchases[0]
  assert.equal(p.total, 5998)
  assert.equal(p.purchaseDate, '2025-03-12')
  assert.equal(p.source, 'receipt')
  assert.match(p.items, /2 × Brake pads \(£49\.98\)/)
  const stored = readdirSync(path.join(g.root, 'receipts'))
  assert.equal(stored.length, 1)
  assert.equal(p.receiptRef, stored[0])
  assert.deepEqual(Buffer.from((await g.ok('receipt', { ref: p.receiptRef })).bytes), PDF)
  assert.ok(done.opId)

  // The same file again: flagged at upload and blocked at preview.
  const again = await g.ok('stageReceipt', { name: 'copy.pdf', bytes: PDF })
  assert.equal(again.duplicateOf.id, p.id)
  const dup = await g.ok('preview', { action: { ...action, receipt: { uploadId: again.uploadId } } })
  assert.ok(dup.blocked)
  assert.ok(dup.duplicates.some((d) => d.reason.includes('exact receipt')))

  // A different file with the same merchant and number is also blocked.
  const other = await g.ok('stageReceipt', { name: 'scan.pdf', bytes: Buffer.concat([PDF, Buffer.from('% rescanned\n')]) })
  const byNumber = await g.ok('preview', { action: { ...action, receipt: { uploadId: other.uploadId } } })
  assert.ok(byNumber.duplicates.some((d) => d.reason === 'same merchant and receipt number'))
  assert.ok(byNumber.blocked)

  // Same date and total without a number is only "likely": acknowledgement needed.
  const likely = await g.ok('preview', {
    action: { type: 'add_purchase', customer: { registration: 'AB18XYZ' }, purchase: { purchaseDate: '2025-03-12', total: 59.98 } },
  })
  assert.equal(likely.blocked, null)
  assert.equal(likely.requiresAck, true)
})

test('a receipt keeps one extension in its label', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  const up = await g.ok('stageReceipt', { name: 'Invoice 42.PDF', bytes: PDF })
  const plan = await g.ok('preview', { action: { type: 'add_purchase', customer: { name: 'Ann Able' }, receipt: { uploadId: up.uploadId }, purchase: { purchaseDate: '01/03/2025', total: '10.00' } } })
  assert.equal(plan.changes[0].rows.find((r) => r.field === 'receiptRef').after, 'Invoice 42.pdf')
})

test('receipts are identified by content, not by name', async () => {
  assert.equal(sniffReceipt(new Uint8Array(PDF)).kind, 'pdf')
  assert.equal(sniffReceipt(new Uint8Array(Buffer.from('MZ this is an exe pretending'))), null)
  const g = await host()
  await g.ok('createWorkbook', {})
  const r = await g.call('stageReceipt', { name: 'receipt.pdf', bytes: Buffer.from('<html><script>alert(1)</script></html>') })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'unsupported')
})

test('a purchase cannot be filed against another customer\'s vehicle', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const a = await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })
  await confirm(g, { type: 'add_vehicle', customer: { id: a.changes[0].id }, vehicle: { registration: 'AA11AAA' } })
  const r = await g.call('preview', {
    action: { type: 'add_purchase', customer: { name: 'Bob Baker' }, vehicle: { registration: 'AA11AAA' }, purchase: { purchaseDate: '2025-01-01', total: 10 } },
  })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'blocked')
})

/* ------------------------------------------------------------------ workflow 8 */

async function excelBytes(build) {
  const wb = new ExcelJS.Workbook()
  build(wb)
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

test('8: malformed, encrypted, foreign and wrong-shape files are rejected and nothing is imported', async () => {
  const g = await host()
  const before = await g.ok('status')
  const cases = [
    Buffer.from('this is not a spreadsheet'),
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
    Buffer.from('PK\x03\x04 truncated zip'),
    await excelBytes((wb) => wb.addWorksheet('Sheet1').addRow(['hello'])),
    await excelBytes((wb) => wb.addWorksheet('Customers').addRow(['Phone', 'Email'])),
  ]
  for (const bytes of cases) {
    const r = await g.call('importWorkbook', { name: 'bad.xlsx', bytes })
    assert.equal(r.ok, false, 'should be refused')
    assert.equal(r.error.code, 'unsupported')
  }
  const docx = new JSZip()
  docx.file('[Content_Types].xml', '<Types/>')
  docx.file('word/document.xml', '<w:document/>')
  const r = await g.call('importWorkbook', { name: 'letter.xlsx', bytes: await docx.generateAsync({ type: 'uint8array' }) })
  assert.equal(r.ok, false)
  const after = await g.ok('status')
  assert.deepEqual(after.workbooks, before.workbooks)
})

test('8: a workbook with charts, macros or tables imports read-only and is never written', async () => {
  const g = await host()
  const base = await excelBytes((wb) => {
    const ws = wb.addWorksheet('Customers')
    ws.addRow(['Customer ID', 'Name', 'Phone'])
    ws.addRow(['CUS-0000000001', 'Ann Able', '07700900001'])
  })
  const zip = await JSZip.loadAsync(base)
  zip.file('xl/charts/chart1.xml', '<c:chartSpace/>')
  const bytes = await zip.generateAsync({ type: 'uint8array' })
  const st = await g.ok('importWorkbook', { name: 'With chart.xlsx', bytes })
  assert.equal(st.active.writable, false)
  assert.deepEqual(st.active.blockers, ['charts'])
  const file = path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)
  const original = readFileSync(file)

  const plan = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Bob Baker' } } })
  assert.match(plan.blocked, /read-only/)
  const r = await g.call('commit', { planId: plan.planId })
  assert.equal(r.ok, false)
  assert.deepEqual(readFileSync(file), original, 'byte-for-byte unchanged')
  // Reads still work.
  assert.equal((await g.ok('records')).customers[0].name, 'Ann Able')
})

test('sheet content the library would drop silently (sparklines) makes a workbook read-only', async () => {
  const base = await excelBytes((wb) => {
    const ws = wb.addWorksheet('Customers')
    ws.addRow(['Customer ID', 'Name'])
    ws.addRow(['CUS-0000000001', 'Ann Able'])
    wb.addWorksheet('Takings').addRow([1, 2, 3])
  })
  // The template and a plain workbook carry nothing of the kind.
  assert.deepEqual((await W.inspectPackage(base)).blockers, [])
  assert.deepEqual((await W.inspectPackage(await W.createTemplate())).blockers, [])

  // A sparkline on an unrelated sheet, as Excel stores it.
  const zip = await JSZip.loadAsync(base)
  const sheet = 'xl/worksheets/sheet2.xml'
  const xml = await zip.file(sheet).async('string')
  const ext =
    '<extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">' +
    '<x14:sparklineGroups><x14:sparklineGroup><x14:sparklines><x14:sparkline><xm:f>Takings!A1:C1</xm:f><xm:sqref>D1</xm:sqref>' +
    '</x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst>'
  zip.file(sheet, xml.replace('</worksheet>', `${ext}</worksheet>`))
  const withSpark = await zip.generateAsync({ type: 'uint8array' })
  const found = await W.inspectPackage(withSpark)
  assert.equal(found.blockers.length, 1)
  assert.match(found.blockers[0], /sparklines/)

  const g = await host()
  const st = await g.ok('importWorkbook', { name: 'Sparkline.xlsx', bytes: withSpark })
  assert.equal(st.active.writable, false)

  // Something nobody has listed is refused too, not waved through; harmless
  // settings are only mentioned.
  const odd = await JSZip.loadAsync(base)
  odd.file(sheet, xml.replace('</worksheet>', '<ignoredErrors/><futureThing/></worksheet>'))
  const r = await W.inspectPackage(await odd.generateAsync({ type: 'uint8array' }))
  assert.deepEqual(r.blockers, ['sheet content JARVIS cannot keep (futureThing)'])
  assert.match(r.warnings.join(), /suppressed error markers/)
})

test('existing data, formulas, formatting and unrelated sheets survive a write', async () => {
  const g = await host()
  const bytes = await excelBytes((wb) => {
    const notes = wb.addWorksheet('Workshop Notes')
    notes.getCell('A1').value = 'Ramp 2 booked'
    notes.getCell('A1').font = { bold: true, color: { argb: 'FFFF0000' } }
    notes.getCell('B2').value = { formula: 'SUM(C2:C3)', result: 7 }
    notes.getCell('C2').value = 3
    notes.getCell('C3').value = 4
    notes.mergeCells('D1:E1')
    const ws = wb.addWorksheet('Customers')
    ws.addRow(['Customer ID', 'Name', 'Phone', 'Loyalty Points'])
    ws.addRow(['CUS-0000000001', 'Ann Able', '07700900001', { formula: 'LEN(B2)', result: 8 }])
    ws.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }
  })
  const st = await g.ok('importWorkbook', { name: 'Existing.xlsx', bytes })
  assert.equal(st.active.writable, true, JSON.stringify(st.active))
  await confirm(g, { type: 'update_customer', customer: { name: 'Ann Able' }, changes: { phone: '07700 900002' } })
  await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })

  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(path.join(g.root, 'workbooks', `${st.active.id}.xlsx`))
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Workshop Notes', 'Customers', 'Vehicles', 'Purchases', 'Activity Log'])
  const notes = wb.getWorksheet('Workshop Notes')
  assert.equal(notes.getCell('A1').value, 'Ramp 2 booked')
  assert.equal(notes.getCell('A1').font.bold, true)
  assert.equal(notes.getCell('B2').formula, 'SUM(C2:C3)')
  assert.ok(notes.getCell('D1').isMerged)
  const cus = wb.getWorksheet('Customers')
  assert.equal(cus.getCell('D2').formula, 'LEN(B2)', 'extra column formula kept')
  assert.equal(cus.getCell('A2').fill.fgColor.argb, 'FFFFFF00')
  assert.equal(cus.getCell('C2').value, '07700 900002')
  // Missing columns were added to the right, not inserted among the user's.
  assert.equal(cus.getCell('E1').value, 'Email')
})

test('a workbook saved by Microsoft Excel itself can be written', async () => {
  // garage/fixtures/excel-saved.xlsx: a JARVIS export opened and saved by
  // Excel 16 on Windows (self-test data only). Excel lists style properties
  // in a different order from the library; that must not read as a change.
  const g = await host()
  const bytes = new Uint8Array(readFileSync(new URL('./fixtures/excel-saved.xlsx', import.meta.url)))
  const st = await g.ok('importWorkbook', { name: 'Saved by Excel.xlsx', bytes })
  assert.equal(st.active.writable, true, JSON.stringify(st.active.blockers))
  const before = (await g.ok('records')).customers.length
  await confirm(g, { type: 'add_customer', customer: { name: 'Dee Dawson', phone: '07700 900777' } })
  const after = await g.ok('records')
  assert.equal(after.customers.length, before + 1)
  assert.ok(after.customers.some((c) => c.name === 'James Wilson' && c.phone === '07700 900123'))
})

test('a cell holding a formula is never overwritten', async () => {
  const g = await host()
  const bytes = await excelBytes((wb) => {
    const ws = wb.addWorksheet('Customers')
    ws.addRow(['Customer ID', 'Name', 'Notes'])
    ws.addRow(['CUS-0000000001', 'Ann Able', { formula: 'UPPER(B2)', result: 'ANN ABLE' }])
  })
  await g.ok('importWorkbook', { name: 'f.xlsx', bytes })
  const plan = await g.ok('preview', { action: { type: 'update_customer', customer: { name: 'Ann Able' }, changes: { notes: 'call back' } } })
  const r = await g.call('commit', { planId: plan.planId })
  assert.equal(r.ok, false)
  assert.match(r.error.message, /formula/)
})

test('rows without IDs or with repeated IDs are reported and left alone', async () => {
  const g = await host()
  const bytes = await excelBytes((wb) => {
    const ws = wb.addWorksheet('Customers')
    ws.addRow(['Customer ID', 'Name'])
    ws.addRow(['', 'No Id'])
    ws.addRow(['CUS-0000000001', 'Twin One'])
    ws.addRow(['CUS-0000000001', 'Twin Two'])
  })
  const st = await g.ok('importWorkbook', { name: 'x.xlsx', bytes })
  assert.equal(st.active.issueCount, 2)
  const r = await g.call('preview', { action: { type: 'update_customer', customer: { id: 'CUS-0000000001' }, changes: { notes: 'x' } } })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'blocked')
  assert.match(r.error.message, /more than one row/)
})

/* --------------------------------------------------------- concurrency, locks */

test('a preview is refused once the workbook changes underneath it', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const p1 = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Ann Able' } } })
  await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })
  const r = await g.call('commit', { planId: p1.planId })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'changed')
  // And a plan cannot be used twice.
  const p2 = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Cat Cole' } } })
  await g.ok('commit', { planId: p2.planId })
  assert.equal((await g.call('commit', { planId: p2.planId })).error.code, 'expired')
})

test('an Excel owner file beside the workbook blocks the write and changes nothing', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const file = path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)
  const before = readFileSync(file)
  writeFileSync(path.join(g.root, 'workbooks', `~$${st.active.id}.xlsx`), 'owner')
  const plan = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Ann Able' } } })
  const r = await g.call('commit', { planId: plan.planId })
  assert.equal(r.error.code, 'locked')
  assert.deepEqual(readFileSync(file), before)
})

test('concurrent commits are applied one at a time without losing either', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const a = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Ann Able' } } })
  const results = await Promise.all([g.call('commit', { planId: a.planId }), g.call('commit', { planId: a.planId })])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal((await g.ok('records')).customers.length, 1)
})

test('writeAtomic never replaces an existing file unless told to', async () => {
  const dir = fresh()
  const f = path.join(dir, 'a.xlsx')
  await writeAtomic(f, Buffer.from('one'), { overwrite: false })
  await assert.rejects(writeAtomic(f, Buffer.from('two'), { overwrite: false }), /already exists/)
  assert.equal(readFileSync(f, 'utf8'), 'one')
  await writeAtomic(f, Buffer.from('two'))
  assert.equal(readFileSync(f, 'utf8'), 'two')
  assert.deepEqual(readdirSync(dir), ['a.xlsx'], 'no temporary files left behind')
})

/* ---------------------------------------------------------- reversal, restore */

test('a confirmed operation can be reversed, once, and not over later edits', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const add = await confirm(g, { type: 'add_vehicle', vehicle: { registration: 'AB12CDE', mileage: 1000 } })
  const upd = await confirm(g, { type: 'update_vehicle', vehicle: { registration: 'AB12CDE' }, changes: { mileage: 2000 } })

  // Reversing the add first is refused: the update came after it.
  const early = await g.call('preview', { action: { type: 'undo', opId: add.opId } })
  assert.equal(early.error.code, 'blocked')

  const undoUpd = await confirm(g, { type: 'undo', opId: upd.opId })
  assert.ok(undoUpd.opId)
  let rec = await g.ok('records')
  assert.equal(rec.vehicles[0].mileage, 1000)
  assert.equal((await g.call('preview', { action: { type: 'undo', opId: upd.opId } })).error.code, 'blocked')

  // The add still cannot be reversed: the reversal changed the record again.
  assert.equal((await g.call('preview', { action: { type: 'undo', opId: add.opId } })).error.code, 'blocked')
  rec = await g.ok('records')
  assert.ok(rec.operations.find((o) => o.opId === upd.opId).undone)
})

test('reversing an addition voids the record instead of deleting it', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const add = await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  await confirm(g, { type: 'undo', opId: add.opId })
  const rec = await g.ok('records')
  assert.equal(rec.customers.length, 1)
  assert.equal(rec.customers[0].status, 'Voided')
  // A voided customer is not a duplicate any more.
  const again = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Ann Able' } } })
  assert.equal(again.duplicates.length, 0)
})

test('restoring a backup backs up the current workbook first', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  const { backups } = await g.ok('backups')
  assert.equal(backups.length, 1)
  assert.equal((await g.call('restoreBackup', { name: backups[0].name })).ok, false, 'needs confirm')
  await g.ok('restoreBackup', { name: backups[0].name, confirm: true })
  assert.equal((await g.ok('records')).customers.length, 0)
  assert.equal((await g.ok('backups')).backups.length, 2)
  assert.equal((await g.call('restoreBackup', { name: '../../state.json', confirm: true })).ok, false)
})

/** Edits a cell of the workbook on disk, as someone in Excel would. */
async function editInExcel(g, sheet, rowMatch, header, value) {
  const st = await g.ok('status')
  const file = path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const ws = wb.getWorksheet(sheet)
  let col = 0
  ws.getRow(1).eachCell((c, n) => {
    if (c.value === header) col = n
  })
  assert.ok(col, `no ${header} column`)
  ws.eachRow((row, n) => {
    if (n > 1 && String(row.getCell(1).value) === rowMatch) row.getCell(col).value = value
  })
  await wb.xlsx.writeFile(file)
}

test('a reversal is refused when the record was edited outside JARVIS, even at the same Version', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const add = await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able', phone: '07700 900001' } })
  const upd = await confirm(g, { type: 'update_customer', customer: { name: 'Ann Able' }, changes: { phone: '07700 900002' } })
  const id = add.changes[0].id
  await editInExcel(g, 'Customers', id, 'Phone', '07700 900003')
  assert.equal((await g.ok('records')).customers[0].version, 2, 'Version untouched by the outside edit')
  const r = await g.call('preview', { action: { type: 'undo', opId: upd.opId } })
  assert.equal(r.error.code, 'blocked')
  assert.match(r.error.message, /changed since/)
})

test('a reversal must pass the same duplicate and link rules as any other write', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Alice Archer', phone: '07700 900001' } })
  await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })
  const move = await confirm(g, { type: 'update_customer', customer: { name: 'Alice Archer' }, changes: { phone: '07700 900002' } })
  await confirm(g, { type: 'update_customer', customer: { name: 'Bob Baker' }, changes: { phone: '07700 900001' } })
  const back = await g.ok('preview', { action: { type: 'undo', opId: move.opId } })
  assert.match(back.blocked, /another record now has/)
  assert.equal((await g.call('commit', { planId: back.planId })).ok, false)

  // Voiding a customer who has a vehicle since is refused, not left dangling.
  const cat = await confirm(g, { type: 'add_customer', customer: { name: 'Cat Cole' } })
  await confirm(g, { type: 'add_vehicle', customer: { name: 'Cat Cole' }, vehicle: { registration: 'AB12CDE' } })
  const r = await g.call('preview', { action: { type: 'undo', opId: cat.opId } })
  assert.equal(r.error.code, 'blocked')
  assert.match(r.error.message, /1 vehicle/)
})

test('nothing from before a restore can be reversed, and a restore is not itself reversed by undo', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  const second = await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })
  const { backups } = await g.ok('backups')
  const restored = await g.ok('restoreBackup', { name: backups.find((b) => b.opId === second.opId).name, confirm: true })
  assert.equal(restored.journaled, true)
  const r = await g.call('preview', { action: { type: 'undo', opId: second.opId } })
  assert.match(r.error.message, /restored since/)
  assert.equal((await g.call('preview', { action: { type: 'undo', opId: restored.opId } })).error.code, 'blocked')
})

test('email and VIN duplicates are caught however the existing workbook wrote them', async () => {
  const g = await host()
  const bytes = await excelBytes((wb) => {
    const c = wb.addWorksheet('Customers')
    c.addRow(['Customer ID', 'Name', 'Email'])
    c.addRow(['CUS-0000000001', 'Alice Archer', 'ALICE@EXAMPLE.COM'])
    const x = wb.addWorksheet('Vehicles')
    x.addRow(['Vehicle ID', 'Customer ID', 'Registration', 'VIN'])
    x.addRow(['VEH-0000000001', 'CUS-0000000001', '', 'wf0x xxgc dx12 3456 7'])
  })
  await g.ok('importWorkbook', { name: 'Hand made.xlsx', bytes })
  const c = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Someone Else', email: 'alice@example.com' } } })
  assert.match(c.blocked, /already exists/)
  const x = await g.ok('preview', { action: { type: 'add_vehicle', vehicle: { vin: 'WF0XXXGCDX1234567' } } })
  assert.match(x.blocked, /already recorded/)
  const found = await g.ok('preview', { action: { type: 'show_history', customer: { email: 'Alice@Example.com' } } })
  assert.equal(found.focus.customerId, 'CUS-0000000001')
  const car = await g.ok('preview', { action: { type: 'update_vehicle', vehicle: { vin: 'WF0XXXGCDX1234567' }, changes: { mileage: 1000 } } })
  assert.equal(car.changes[0].id, 'VEH-0000000001')
})

test('a torn journal line costs only that line; later entries still append and reverse', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const first = await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  const journal = path.join(g.root, 'journal', `${st.active.id}.jsonl`)
  writeFileSync(journal, readFileSync(journal, 'utf8') + '{"opId":"OP-TRUNCATED","chan')
  const rec = await g.ok('records')
  assert.equal(rec.journalDamaged, 1)
  assert.deepEqual(rec.operations.map((o) => o.opId), [first.opId])
  const second = await confirm(g, { type: 'add_customer', customer: { name: 'Bob Baker' } })
  const after = await g.ok('records')
  assert.deepEqual(after.operations.map((o) => o.opId), [second.opId, first.opId])
  await confirm(g, { type: 'undo', opId: second.opId })
})

test('a restore that saved reports success even when its journal entry cannot be written', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able' } })
  const pending = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Bob Baker' } } })
  const journal = path.join(g.root, 'journal', `${st.active.id}.jsonl`)
  renameSync(journal, `${journal}.aside`)
  mkdirSync(journal) // appending to a folder fails
  const { backups } = await g.ok('backups')
  const r = await g.ok('restoreBackup', { name: backups[0].name, confirm: true })
  assert.equal(r.journaled, false)
  assert.equal((await g.ok('records')).customers.length, 0, 'the restore happened')
  assert.equal((await g.call('commit', { planId: pending.planId })).error.code, 'expired', 'old previews are gone')
})

test('a second process saving to the same workbook is kept out by the lock file; a stale lock is cleared', async () => {
  const g = await host()
  const st = await g.ok('createWorkbook', {})
  const file = path.join(g.root, 'workbooks', `${st.active.id}.xlsx`)
  const lock = path.join(g.root, 'workbooks', `${st.active.id}.lock`)
  const before = readFileSync(file)
  writeFileSync(lock, '{"pid":1}')
  const plan = await g.ok('preview', { action: { type: 'add_customer', customer: { name: 'Ann Able' } } })
  const r = await g.call('commit', { planId: plan.planId })
  assert.equal(r.error.code, 'locked')
  assert.deepEqual(readFileSync(file), before)
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(lock, old, old)
  await g.ok('commit', { planId: plan.planId })
  assert.equal(existsSync(lock), false, 'released after the commit')
})

/* ------------------------------------------------------------- workflow 9-10 */

test('9: records persist across a restart (a new host on the same folder)', async () => {
  const g = await host()
  await g.ok('createWorkbook', { name: 'Persist' })
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able', phone: '01234 567890' } })
  const again = createGarageHost({ root: g.root })
  const r = await again.call('records', {})
  assert.equal(r.ok, true)
  assert.equal(r.result.customers[0].name, 'Ann Able')
  assert.equal(r.result.customers[0].phone, '01234 567890')
  assert.equal(r.result.workbook.name, 'Persist')
})

test('10: an export is a complete, re-importable copy, and never overwrites by default', async () => {
  const g = await host()
  await g.ok('createWorkbook', { name: 'Export Me' })
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able', phone: '07700900001' } })
  const out = await g.ok('exportWorkbook')
  assert.match(out.filename, /^Export Me \d{4}-\d{2}-\d{2}\.xlsx$/)
  const st = await g.ok('importWorkbook', { name: out.filename, bytes: out.bytes })
  assert.equal(st.active.counts.customer, 1)

  const dir = fresh()
  const dest = path.join(dir, 'out.xlsx')
  const store = g.h.store
  await store.exportTo({ dest })
  await assert.rejects(store.exportTo({ dest }), (e) => e.code === 'exists')
  await store.exportTo({ dest, overwrite: true })
  await assert.rejects(store.exportTo({ dest: 'relative.xlsx' }), (e) => e.code === 'invalid')
  assert.ok(existsSync(dest))
})

test('the host refuses unknown operations and malformed actions', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  const { h } = g
  // Exporting to a path is the desktop shell's job, behind a save dialog.
  assert.equal((await h.call('exportTo', { dest: path.join(fresh(), 'x.xlsx') })).error.code, 'invalid')
  assert.equal((await h.call('__proto__', {})).error.code, 'invalid')
  assert.equal((await h.call('preview', { action: { type: 'drop_tables' } })).error.code, 'invalid')
  assert.equal((await h.call('preview', { action: { type: 'add_customer', customer: { name: 'x'.repeat(500) } } })).error.code, 'invalid')
})

test('the activity log in the workbook never carries contact details', async () => {
  const g = await host()
  await g.ok('createWorkbook', {})
  await confirm(g, { type: 'add_customer', customer: { name: 'Ann Able', phone: '07700900123', email: 'ann@example.com', postcode: 'AB1 2CD' } })
  await confirm(g, { type: 'update_customer', customer: { name: 'Ann Able' }, changes: { email: 'ann2@example.com' } })
  const text = JSON.stringify((await g.ok('records')).activity)
  assert.ok(!text.includes('07700900123'))
  assert.ok(!text.includes('example.com'))
  assert.ok(!text.includes('AB1 2CD'))
})

test('verifyWrite catches a change outside the cells meant to be touched', async () => {
  const m = await W.openWorkbook(await W.createTemplate())
  const before = W.fingerprint(m.wb)
  m.wb.getWorksheet('Customers').getCell('B1').value = 'Tampered'
  await assert.rejects(W.verifyWrite(before, await W.toBytes(m.wb), new Set()), /unexpectedly/)
})
