import assert from 'node:assert/strict'
import test from 'node:test'
import { matchGarageCommand as match } from './commands'

test('the five commands from the brief', () => {
  assert.deepEqual(match('Add a new customer called James Wilson.'), {
    kind: 'action',
    action: { type: 'add_customer', customer: { name: 'James Wilson' } },
  })
  assert.deepEqual(match("Add a 2018 Ford Focus to James Wilson's vehicles."), {
    kind: 'action',
    action: { type: 'add_vehicle', customer: { name: 'James Wilson' }, vehicle: { year: 2018, make: 'Ford', model: 'Focus' } },
  })
  assert.deepEqual(match("Update this vehicle's mileage to 87,000."), {
    kind: 'action',
    action: { type: 'update_vehicle', vehicle: { current: true }, changes: { mileage: '87,000' } },
  })
  assert.deepEqual(match('Show me all purchases belonging to this customer.'), {
    kind: 'action',
    action: { type: 'search_purchases', customer: { current: true } },
  })
  assert.deepEqual(match("Add this uploaded purchase receipt to the customer's records."), {
    kind: 'add_uploaded_receipt',
    customer: { current: true },
  })
})

test('contact details after the name are picked up, and nothing else is', () => {
  assert.deepEqual(match('Jarvis, add customer Sarah Jones with phone 07700 900456 and email sarah@example.com'), {
    kind: 'action',
    action: { type: 'add_customer', customer: { name: 'Sarah Jones', phone: '07700 900456', email: 'sarah@example.com' } },
  })
  // A trailing clause we cannot read means the whole thing is not ours.
  assert.equal(match('add customer Sarah Jones with a big red truck'), null)
})

test('other phrasings', () => {
  assert.deepEqual(match('set the mileage on AB12 CDE to 92k'), {
    kind: 'action',
    action: { type: 'update_vehicle', vehicle: { registration: 'AB12 CDE' }, changes: { mileage: '92k' } },
  })
  assert.deepEqual(match("change James Wilson's phone number to 07700 900999"), {
    kind: 'action',
    action: { type: 'update_customer', customer: { name: 'James Wilson' }, changes: { phone: '07700 900999' } },
  })
  assert.deepEqual(match('link AB12CDE to James Wilson'), {
    kind: 'action',
    action: { type: 'link_vehicle', vehicle: { registration: 'AB12CDE' }, customer: { name: 'James Wilson' } },
  })
  assert.deepEqual(match('add a Ford Focus registration AB12 CDE to this customer'), {
    kind: 'action',
    action: { type: 'add_vehicle', customer: { current: true }, vehicle: { registration: 'AB12 CDE', make: 'Ford', model: 'Focus' } },
  })
  assert.deepEqual(match("show James Wilson's history"), { kind: 'action', action: { type: 'show_history', customer: { name: 'James Wilson' } } })
  assert.deepEqual(match('find customer James'), { kind: 'action', action: { type: 'find_customer', query: 'James' } })
  assert.deepEqual(match('show vehicles'), { kind: 'open', tab: 'vehicles' })
  assert.deepEqual(match('upload a receipt'), { kind: 'upload_receipt' })
  assert.deepEqual(match('undo that'), { kind: 'undo_last' })
})

test('confirm and cancel only mean something while a preview is waiting', () => {
  assert.equal(match('confirm'), null)
  assert.deepEqual(match('Yes, confirm.', { pending: true }), { kind: 'confirm' })
  assert.deepEqual(match('cancel that', { pending: true }), { kind: 'cancel' })
})

test('questions and diagnostics are left for JARVIS', () => {
  for (const said of [
    'What does P0299 mean?',
    "What did James Wilson's car come in for last time?",
    'Explain fault code P0420',
    'open eBay',
    'add more detail',
    'Should I add a new customer?',
    'add coolant to the reservoir',
  ]) {
    assert.equal(match(said), null, said)
  }
})
