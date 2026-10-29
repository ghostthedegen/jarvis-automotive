import assert from 'node:assert/strict'
import test from 'node:test'
import { matchGarageCommand as match, plateFrom } from './commands'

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

const both = (customer: Record<string, string>, vehicle: Record<string, string | number>) => ({
  kind: 'action',
  action: { type: 'add_customer_vehicle', customer, vehicle },
})

test('a customer and their registration in one sentence', () => {
  assert.deepEqual(
    match('Jarvis, add James Wilson, phone 07700 900123, number plate GK53 UJL.'),
    both({ name: 'James Wilson', phone: '07700 900123' }, { registration: 'GK53 UJL' }),
  )
  const james = { name: 'James Wilson' }
  for (const said of [
    'add James Wilson, his plate is GK53 UJL',
    'add James Wilson, registration GK53 UJL',
    'add James Wilson reg GK53 UJL',
    'add James Wilson, his car is GK53 UJL',
    "add James Wilson, his car's reg is GK53 UJL",
    'add James Wilson and his number plate is GK53 UJL',
    'add a new customer called James Wilson with registration GK53 UJL',
    "add James Wilson's number plate GK53 UJL",
  ]) {
    assert.deepEqual(match(said), both(james, { registration: 'GK53 UJL' }), said)
  }
  assert.deepEqual(match('add Sarah Jones, she drives GK53 UJL'), both({ name: 'Sarah Jones' }, { registration: 'GK53 UJL' }))
  assert.deepEqual(
    match('new customer Sarah Jones, email sarah@example.com, she drives a Ford Focus, reg GK53 UJL'),
    both({ name: 'Sarah Jones', email: 'sarah@example.com' }, { make: 'Ford', model: 'Focus', registration: 'GK53 UJL' }),
  )
  assert.deepEqual(
    match('add Sarah Jones, she drives a 2018 Ford Focus GK53UJL'),
    both({ name: 'Sarah Jones' }, { year: 2018, make: 'Ford', model: 'Focus', registration: 'GK53UJL' }),
  )
})

test('voice transcripts: no punctuation, lower case, plates run together or spelled out', () => {
  const want = both({ name: 'James Wilson', phone: '07700 900123' }, { registration: 'GK53UJL' })
  assert.deepEqual(match('jarvis add james wilson phone 07700 900123 number plate gk53ujl'), want)
  assert.deepEqual(match('jarvis add james wilson his phone number is 07700 900123 and his reg is g k 5 3 u j l'), want)
  assert.deepEqual(
    match('add james wilson phone 07700 900123 plate GK53-UJL'),
    both({ name: 'James Wilson', phone: '07700 900123' }, { registration: 'GK53 UJL' }),
  )
})

test('a car is not mistaken for a customer, and unclear sentences are left alone', () => {
  // "Ford Focus" is a car; the existing vehicle patterns are untouched.
  assert.equal(match('add a Ford Focus reg AB12 CDE'), null)
  assert.equal(match('add Ford Focus, reg AB12 CDE'), null)
  assert.deepEqual(match('add a Ford Focus registration AB12 CDE to this customer'), {
    kind: 'action',
    action: { type: 'add_vehicle', customer: { current: true }, vehicle: { registration: 'AB12 CDE', make: 'Ford', model: 'Focus' } },
  })
  for (const said of [
    'add James Wilson, his car is a Golf',
    'add James Wilson, his car is red',
    'add James Wilson, he drives me mad',
    'add James Wilson, plate is unknown',
    'add James Van Dyke',
    // A make and model is not a registration, however short.
    'add James Wilson, his car is BMW 320',
    'add James Wilson, she drives a BMW 320',
    'add James Wilson, his car is Audi A3',
    'add James Wilson, his car is VW 7',
  ]) {
    assert.equal(match(said), null, said)
  }
  // After "plate" or "reg", a cherished or foreign plate is still taken as written.
  assert.deepEqual(match('add James Wilson, number plate BMW 320'), both({ name: 'James Wilson' }, { registration: 'BMW 320' }))
  assert.deepEqual(match('add James Wilson, his car is A123 BCD'), both({ name: 'James Wilson' }, { registration: 'A123 BCD' }))
  assert.deepEqual(match('add customer James Van Dyke, plate GK53 UJL'), both({ name: 'James Van Dyke' }, { registration: 'GK53 UJL' }))
})

test('plates as speech-to-text writes them', () => {
  assert.equal(plateFrom('GK53 UJL'), 'GK53 UJL')
  assert.equal(plateFrom('gk53ujl'), 'GK53UJL')
  assert.equal(plateFrom('G K 5 3 U J L'), 'GK53UJL')
  assert.equal(plateFrom('is AB12 CDE'), 'AB12 CDE')
  for (const not of ['Golf', 'a Golf 7', 'unknown', '12345678901', 'Focus ST']) assert.equal(plateFrom(not), null, not)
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
