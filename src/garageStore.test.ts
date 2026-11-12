import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

/**
 * The store between requests and the record host. The host itself is tested
 * in garage/garage.test.mjs; here it is replaced, so what is checked is what
 * this layer sends it and what it says back — to the mechanic and to the model.
 */

type Call = { op: string; args: Record<string, unknown> }
const calls: Call[] = []
let reply: (op: string, args: Record<string, unknown>) => unknown = () => ({})

class GarageCallError extends Error {
  info: { code: string; message: string; details?: unknown }
  constructor(info: { code: string; message: string; details?: unknown }) {
    super(info.message)
    this.info = info
  }
}

mock.module('./lib/garage/client', {
  namedExports: {
    GarageCallError,
    garage: async (op: string, args: Record<string, unknown> = {}) => {
      calls.push({ op, args })
      const out = reply(op, args)
      if (out instanceof GarageCallError) throw out
      return out
    },
    exportWorkbook: async () => ({ saved: false }),
    openReceipt: async () => true,
    receiptBlob: async () => new Blob(),
  },
})

const store = await import('./garageStore')
const { useGarage, propose, proposeFromModel, commit, matchReceipt, receiptAction, receiptBlocker, blankReview } = store

const ACTIVE = { active: { id: 'WB-0000000000', counts: {} }, workbooks: [] }
const PLAN = {
  planId: 'PL-1',
  kind: 'write',
  title: 'Add customer',
  warnings: [],
  duplicates: [],
  blocked: null,
  requiresAck: false,
  undoes: null,
  focus: { customerId: 'CUS-AAAAAAAAAA' },
  changes: [{ op: 'insert', type: 'customer', id: 'CUS-AAAAAAAAAA', label: 'James Wilson', rows: [{ field: 'phone', label: 'Phone', before: '', after: '07700 900123' }] }],
  expiresInMs: 1,
}

function reset() {
  calls.length = 0
  useGarage.setState({ status: ACTIVE as never, records: null, focus: {}, pending: null, choice: null, outcome: null, history: null, results: null, receipt: null })
}

test('"this vehicle" becomes the vehicle on screen; with none, nothing is sent', async () => {
  reset()
  reply = () => PLAN
  const none = await propose({ type: 'update_vehicle', vehicle: { current: true }, changes: { mileage: '87000' } }, 'voice')
  assert.equal(calls.length, 0)
  assert.match(none.spoken, /No vehicle is open/)

  useGarage.setState({ focus: { vehicleId: 'VEH-BBBBBBBBBB', customerId: 'CUS-AAAAAAAAAA' } })
  await propose({ type: 'update_vehicle', vehicle: { current: true }, changes: { mileage: '87000' } }, 'voice')
  const preview = calls.find((c) => c.op === 'preview')!
  assert.deepEqual((preview.args.action as { vehicle: unknown }).vehicle, { id: 'VEH-BBBBBBBBBB' })
  assert.equal(preview.args.source, 'voice')
})

test('the model is told what is on screen, never the record', async () => {
  reset()
  reply = (op) => (op === 'preview' ? PLAN : {})
  const said = await proposeFromModel({ action: 'add_customer', values: { name: 'James Wilson', phone: '07700 900123' } })
  assert.match(said, /Preview shown/)
  assert.match(said, /Nothing has been saved/)
  assert.ok(!said.includes('James') && !said.includes('07700'), said)
  assert.ok(useGarage.getState().pending, 'the preview waits for the mechanic')

  // A history read: counts only.
  reset()
  reply = () => ({
    kind: 'read',
    title: 'Customer history',
    history: { customer: { id: 'CUS-AAAAAAAAAA', name: 'James Wilson' }, vehicles: [{}], purchases: [{}, {}], activity: [], spent: 0 },
    focus: { customerId: 'CUS-AAAAAAAAAA' },
  })
  const h = await proposeFromModel({ action: 'show_history', customer: { name: 'James Wilson' } })
  assert.equal(h, 'The customer\'s history is on screen: 1 vehicle and 2 purchases.')

  // An ambiguous match: the candidates go to the screen, not to the model.
  reset()
  reply = () =>
    new GarageCallError({
      code: 'ambiguous',
      message: 'More than one customer matches "James Wilson".',
      details: { role: 'customer', candidates: [{ id: 'CUS-1', label: 'James Wilson', detail: 'LS1 4AB' }, { id: 'CUS-2', label: 'James Wilson', detail: 'M1 1AA' }] },
    })
  const amb = await proposeFromModel({ action: 'show_history', customer: { name: 'James Wilson' } })
  assert.ok(!amb.includes('LS1') && !amb.includes('James'), amb)
  assert.equal(useGarage.getState().choice?.candidates.length, 2)
})

test('model fields are picked by name: anything else in the request is dropped', async () => {
  reset()
  reply = () => PLAN
  await proposeFromModel({ action: 'add_customer', values: { name: 'Ann Able', role: 'admin', __proto__: { x: 1 }, script: '<img onerror>' } })
  const action = calls.find((c) => c.op === 'preview')!.args.action as { customer: Record<string, unknown> }
  assert.deepEqual(action.customer, { name: 'Ann Able' })
  assert.match(await proposeFromModel({ action: 'drop_everything' }), /missing what it needs/)
})

test('a plan needing acknowledgement is not committed until it is ticked', async () => {
  reset()
  reply = (op) => (op === 'preview' ? { ...PLAN, requiresAck: true } : op === 'commit' ? { ok: true, opId: 'OP-1', title: 'Add customer', changes: [], focus: null, backup: 'b', reversible: true } : ACTIVE)
  await propose({ type: 'add_customer', customer: { name: 'Ann Able' } }, 'chat')
  await commit()
  assert.ok(!calls.some((c) => c.op === 'commit'))
  useGarage.getState().acknowledge(true)
  await commit()
  assert.deepEqual(calls.find((c) => c.op === 'commit')!.args, { planId: 'PL-1', acknowledged: true })
  assert.equal(useGarage.getState().outcome?.kind, 'ok')
})

test('a receipt is matched to a customer only when it identifies exactly one', () => {
  const records = {
    customers: [
      { id: 'CUS-1', name: 'James Wilson', status: 'Active' },
      { id: 'CUS-2', name: 'Sarah Jones', status: 'Active' },
      { id: 'CUS-3', name: 'Sarah Jones', status: 'Active' },
    ],
    vehicles: [
      { id: 'VEH-1', customerId: 'CUS-1', registration: 'AB18 XYZ', status: 'Active' },
      { id: 'VEH-2', customerId: '', registration: 'CD19 ABC', status: 'Active' },
    ],
  } as never
  const form = (o: object) => ({ ...blankReview('r.pdf').form, ...o })
  assert.deepEqual(
    [matchReceipt(form({ registration: 'ab18xyz' }), records).customerId, matchReceipt(form({ registration: 'ab18xyz' }), records).vehicleId],
    ['CUS-1', 'VEH-1'],
  )
  assert.equal(matchReceipt(form({ registration: 'CD19ABC' }), records).customerId, '', 'vehicle has no owner')
  assert.equal(matchReceipt(form({ customerRef: 'Sarah Jones' }), records).customerId, '', 'two Sarah Joneses')
  assert.equal(matchReceipt(form({ customerRef: 'james wilson' }), records).customerId, 'CUS-1')
  assert.equal(matchReceipt(form({}), records).customerId, '')
})

test('a receipt cannot be previewed until uncertain values are checked', () => {
  const r = {
    ...blankReview('r.pdf'),
    phase: 'review' as const,
    staged: { uploadId: 'UP-1', sha256: 'x', kind: 'pdf' as const, duplicateOf: null },
    customerId: 'CUS-1',
    form: { ...blankReview('r.pdf').form, purchaseDate: '12/03/2025', total: '70.18', items: [] },
    status: { total: 'uncertain' as const },
  }
  assert.match(receiptBlocker(r)!, /checked the values marked uncertain/)
  assert.equal(receiptBlocker({ ...r, checked: true }), null)
  assert.match(receiptBlocker({ ...r, customerId: '' })!, /Choose the customer/)
  const a = receiptAction({ ...r, checked: true }) as { receipt: unknown; customer: unknown; purchase: Record<string, unknown> }
  assert.deepEqual(a.receipt, { uploadId: 'UP-1' })
  assert.deepEqual(a.customer, { id: 'CUS-1' })
  assert.equal(a.purchase.total, '70.18')
})

test('a customer named for a receipt is resolved by the host, never left as the one chosen before', async () => {
  reset()
  const review = {
    ...blankReview('r.pdf'),
    phase: 'review' as const,
    staged: { uploadId: 'UP-1', sha256: 'x', kind: 'pdf' as const, duplicateOf: null },
    customerId: 'CUS-ALICE00000',
    form: { ...blankReview('r.pdf').form, purchaseDate: '12/03/2025', total: '70.18', items: [] },
    status: {},
  }
  useGarage.setState({ receipt: review })
  reply = () =>
    new GarageCallError({
      code: 'ambiguous',
      message: 'More than one customer matches "James".',
      details: { role: 'customer', candidates: [{ id: 'CUS-1', label: 'James Wilson' }, { id: 'CUS-2', label: 'James Hart' }] },
    })
  const told = await store.previewReceipt({ name: 'James' })
  const sent = calls.find((c) => c.op === 'preview')!.args.action as { customer: unknown }
  assert.deepEqual(sent.customer, { name: 'James' })
  assert.equal(useGarage.getState().choice?.candidates.length, 2)
  assert.equal(useGarage.getState().pending, null)
  assert.match(told.model, /Nothing was saved/)

  // Not found: refused, and the earlier choice is not used instead.
  calls.length = 0
  reply = () => new GarageCallError({ code: 'not_found', message: 'No customer matches "Zed".' })
  await store.previewReceipt({ name: 'Zed' })
  assert.equal(calls.filter((c) => c.op === 'preview').length, 1)
  assert.equal(useGarage.getState().pending, null)
})

test('"confirm" by voice while the preview is hidden brings it back and saves nothing', async () => {
  reset()
  reply = (op) => (op === 'preview' ? PLAN : op === 'commit' ? { ok: true, opId: 'OP-1', title: 'Add customer', changes: [], focus: null, backup: 'b', reversible: true } : ACTIVE)
  await propose({ type: 'add_customer', customer: { name: 'Ann Able' } }, 'voice')
  // The mechanic moved to another area: the workspace is put away, the preview kept.
  useGarage.getState().hide()
  const said = await store.runCommand({ kind: 'confirm' } as never, 'voice', () => {})
  assert.ok(!calls.some((c) => c.op === 'commit'), 'nothing committed')
  assert.equal(useGarage.getState().open, true)
  assert.ok(useGarage.getState().pending, 'the preview is still waiting')
  assert.match(said, /back on screen/)
  // On screen now: the same "confirm" saves it.
  await store.runCommand({ kind: 'confirm' } as never, 'voice', () => {})
  assert.ok(calls.some((c) => c.op === 'commit'))
})
