/**
 * From a validated action to exactly what would change — decided by code.
 *
 * The planner is pure: it is given the records as they are and returns a
 * plan, and it never touches a file. A plan says, field by field, what each
 * record would become; which existing records look like duplicates and how
 * sure that is; anything worth a second look (a mileage going down, a total
 * that does not add up); and whether the plan is blocked outright. The store
 * shows it, waits for the mechanic to confirm, and only then applies it.
 *
 * Two rules run through all of it:
 *   - References are resolved, never guessed. "James" matching one "James
 *     Wilson" is a candidate, not an answer: anything but one exact match is
 *     handed back to the mechanic to choose.
 *   - Nothing is deleted. Reversing an addition marks the record Voided; the
 *     row, and the history of it, stay.
 */

import { createHash } from 'node:crypto'
import { SHEETS, columnFor, recordLabel } from './schema.mjs'
import { ACTION_TITLES } from './actions.mjs'
import * as v from './validate.mjs'

export class GarageError extends Error {
  /**
   * @param {'invalid'|'ambiguous'|'not_found'|'nothing'|'duplicate'|'blocked'|'locked'|'changed'|'expired'|'readonly'|'unsupported'|'exists'|'no_workbook'|'io'} code
   */
  constructor(code, message, details = undefined) {
    super(message)
    this.name = 'GarageError'
    this.code = code
    this.details = details
  }
}

const active = (r) => r.status !== 'Voided' && !r._noId

/**
 * The forms two values are compared in. Applied to both sides, always: a
 * workbook typed by hand keeps "ALICE@EXAMPLE.COM" or "wf0x xxgc dx12 3456"
 * as written, and that must still collide with what JARVIS would write.
 */
const emailKey = (s) => v.cleanText(s).toLowerCase()
const vinKey = (s) => v.cleanText(s).toUpperCase().replace(/\s/g, '')
/** A customer field in the form two spellings of the same detail agree in. */
const sameKey = (field, s) =>
  field === 'phone' ? v.phoneKey(s) : field === 'email' ? emailKey(s) : field === 'postcode' ? v.regKey(s) : field === 'name' ? v.nameKey(s) : v.cleanText(s).toLowerCase()

/**
 * What a record says, as a short digest: everything but the row it is on.
 * Journalled after each write so a reversal can tell that the record is
 * exactly as that operation left it — not merely at the same Version, which
 * someone editing the sheet in Excel would not think to bump.
 */
export function recordDigest(rec) {
  const fields = Object.keys(rec).filter((k) => !k.startsWith('_')).sort()
  return createHash('sha256').update(JSON.stringify(fields.map((k) => [k, rec[k] ?? null]))).digest('hex').slice(0, 32)
}

/**
 * Other active records that `fields` would collide with exactly. The same
 * rules for every write that sets these fields, a reversal included.
 */
function clashes(type, data, selfId, fields) {
  const out = []
  const others = data[type].filter((r) => active(r) && r.id !== selfId)
  if (type === 'customer') {
    for (const c of others) {
      if (fields.phone && v.phoneKey(fields.phone) && v.phoneKey(c.phone) === v.phoneKey(fields.phone)) {
        out.push({ strength: 'exact', type, id: c.id, label: c.name, reason: 'already has this phone number' })
      } else if (fields.email && emailKey(c.email) === emailKey(fields.email)) {
        out.push({ strength: 'exact', type, id: c.id, label: c.name, reason: 'already has this email address' })
      }
    }
  }
  if (type === 'vehicle') {
    for (const x of others) {
      if (fields.registration && v.regKey(x.registration) === v.regKey(fields.registration)) {
        out.push({ strength: 'exact', type, id: x.id, label: recordLabel('vehicle', x), reason: 'already has this registration' })
      } else if (fields.vin && vinKey(x.vin) === vinKey(fields.vin)) {
        out.push({ strength: 'exact', type, id: x.id, label: recordLabel('vehicle', x), reason: 'already has this VIN' })
      }
    }
  }
  return out
}

/* ------------------------------------------------------------- formatting */

/** A field value as shown in a preview. */
export function show(type, key, value) {
  if (value === null || value === undefined || value === '') return ''
  const kind = columnFor(type, key)?.kind
  if (kind === 'money') return v.formatPounds(value)
  if (key === 'mileage') return `${Number(value).toLocaleString('en-GB')} miles`
  if (kind === 'date') {
    const [y, m, d] = String(value).split('-')
    return d ? `${d}/${m}/${y}` : String(value)
  }
  return String(value)
}

const headerOf = (type, key) => columnFor(type, key)?.header ?? key

/* ------------------------------------------------------------- resolution */

function candidate(type, r, data) {
  if (type === 'customer') {
    const cars = data.vehicle.filter((x) => x.customerId === r.id && active(x)).map((x) => x.registration || [x.make, x.model].filter(Boolean).join(' '))
    return { id: r.id, label: r.name, detail: [r.postcode, r.phone ? `phone ${v.mask(r.phone)}` : '', cars.slice(0, 2).join(', ')].filter(Boolean).join(' · ') }
  }
  const owner = data.customer.find((c) => c.id === r.customerId)
  return { id: r.id, label: recordLabel('vehicle', r), detail: owner ? `owner ${owner.name}` : 'no owner linked' }
}

function ambiguous(role, list, data, said) {
  return new GarageError('ambiguous', `More than one ${role} matches ${said}. Choose the right one.`, {
    role,
    candidates: list.slice(0, 8).map((r) => candidate(role, r, data)),
  })
}

/** One customer, or a GarageError explaining why not. */
export function resolveCustomer(ref, data) {
  const all = data.customer.filter(active)
  if (ref.id) {
    const id = ref.id.toUpperCase()
    const hit = data.customer.find((c) => c.id === id)
    if (!hit) throw new GarageError('not_found', `There is no customer ${id}.`)
    if (!active(hit)) throw new GarageError('not_found', `Customer ${id} has been voided.`)
    return hit
  }
  let pool = all
  const said = []
  if (ref.registration) {
    const key = v.regKey(ref.registration)
    const owners = new Set(data.vehicle.filter((x) => active(x) && v.regKey(x.registration) === key).map((x) => x.customerId))
    pool = pool.filter((c) => owners.has(c.id))
    said.push(`registration ${ref.registration.toUpperCase()}`)
  }
  if (ref.phone) {
    const key = v.phoneKey(ref.phone)
    pool = pool.filter((c) => key && v.phoneKey(c.phone) === key)
    said.push('that phone number')
  }
  if (ref.email) {
    const key = emailKey(ref.email)
    pool = pool.filter((c) => key && emailKey(c.email) === key)
    said.push('that email')
  }
  if (ref.name) {
    const key = v.nameKey(ref.name)
    const exact = pool.filter((c) => v.nameKey(c.name) === key)
    said.push(`"${v.cleanText(ref.name)}"`)
    if (exact.length === 1) return exact[0]
    if (exact.length > 1) throw ambiguous('customer', exact, data, said.join(' and '))
    // Partial: every word they said appears in the name. Never taken as an
    // answer on its own, however few there are.
    const words = key.split(' ').filter(Boolean)
    const partial = pool.filter((c) => {
      const name = v.nameKey(c.name).split(' ')
      return words.every((w) => name.some((n) => n.startsWith(w)))
    })
    if (partial.length) throw ambiguous('customer', partial, data, said.join(' and '))
    throw new GarageError('not_found', `No customer matches ${said.join(' and ')}.`)
  }
  if (pool.length === 1) return pool[0]
  if (!pool.length) throw new GarageError('not_found', `No customer matches ${said.join(' and ')}.`)
  throw ambiguous('customer', pool, data, said.join(' and '))
}

/** One vehicle, or a GarageError. `owner` narrows the search to their vehicles. */
export function resolveVehicle(ref, data, owner = null) {
  if (ref.id) {
    const id = ref.id.toUpperCase()
    const hit = data.vehicle.find((x) => x.id === id)
    if (!hit) throw new GarageError('not_found', `There is no vehicle ${id}.`)
    if (!active(hit)) throw new GarageError('not_found', `Vehicle ${id} has been voided.`)
    return hit
  }
  let pool = data.vehicle.filter(active)
  const said = []
  const customer = owner ?? (ref.customer ? resolveCustomer(ref.customer, data) : null)
  if (customer) {
    pool = pool.filter((x) => x.customerId === customer.id)
    said.push(`${customer.name}'s vehicles`)
  }
  if (ref.registration) {
    const key = v.regKey(ref.registration)
    pool = pool.filter((x) => v.regKey(x.registration) === key)
    said.unshift(ref.registration.toUpperCase())
  }
  if (ref.vin) {
    const key = vinKey(ref.vin)
    pool = pool.filter((x) => key && vinKey(x.vin) === key)
    said.unshift('that VIN')
  }
  const lower = (s) => v.nameKey(s)
  if (ref.make) pool = pool.filter((x) => lower(x.make) === lower(ref.make))
  if (ref.model) pool = pool.filter((x) => lower(x.model).startsWith(lower(ref.model)))
  if (ref.year) pool = pool.filter((x) => String(x.year) === String(ref.year))
  const described = [ref.year, ref.make, ref.model].filter(Boolean).join(' ')
  if (described) said.unshift(`"${described}"`)
  const text = said.join(' in ') || 'that description'
  if (pool.length === 1) return pool[0]
  if (!pool.length) throw new GarageError('not_found', `No vehicle matches ${text}.`)
  throw ambiguous('vehicle', pool, data, text)
}

/* --------------------------------------------------------------- searching */

/** Records matching free text: names, plates, phone digits, email, receipt numbers. */
export function search(data, text, { types = ['customer', 'vehicle', 'purchase'], limit = 50 } = {}) {
  const q = v.cleanText(text).toLowerCase()
  if (!q) return []
  const name = v.nameKey(q)
  const words = name.split(' ').filter(Boolean)
  const reg = v.regKey(q)
  const digits = q.replace(/\D/g, '')
  const out = []
  const push = (type, r, why) => out.push({ type, id: r.id, label: recordLabel(type, r), why })
  if (types.includes('customer')) {
    for (const c of data.customer.filter(active)) {
      const n = v.nameKey(c.name).split(' ')
      if (q.toUpperCase() === c.id) push('customer', c, 'id')
      else if (words.length && words.every((w) => n.some((x) => x.startsWith(w)))) push('customer', c, 'name')
      else if (digits.length >= 6 && v.phoneKey(c.phone).includes(v.phoneKey(digits))) push('customer', c, 'phone')
      else if (q.includes('@') && c.email === q) push('customer', c, 'email')
      else if (c.postcode && c.postcode.replace(/\s/g, '').toLowerCase() === q.replace(/\s/g, '')) push('customer', c, 'postcode')
    }
  }
  if (types.includes('vehicle')) {
    for (const x of data.vehicle.filter(active)) {
      const desc = v.nameKey([x.year, x.make, x.model].join(' '))
      if (q.toUpperCase() === x.id) push('vehicle', x, 'id')
      else if (reg.length >= 2 && v.regKey(x.registration) === reg) push('vehicle', x, 'registration')
      else if (reg.length >= 4 && v.regKey(x.registration).includes(reg)) push('vehicle', x, 'registration')
      else if (x.vin && q.toUpperCase() === x.vin) push('vehicle', x, 'VIN')
      else if (words.length && words.every((w) => desc.split(' ').some((d) => d.startsWith(w)))) push('vehicle', x, 'description')
    }
  }
  if (types.includes('purchase')) {
    for (const p of data.purchase.filter(active)) {
      if (q.toUpperCase() === p.id) push('purchase', p, 'id')
      else if (p.receiptNumber && p.receiptNumber.toLowerCase() === q) push('purchase', p, 'receipt number')
      else if (words.length && v.nameKey(`${p.merchant} ${p.items}`).includes(name)) push('purchase', p, 'merchant or item')
    }
  }
  return out.slice(0, limit)
}

/** A customer with everything linked to them. */
export function historyOf(data, customer) {
  const vehicles = data.vehicle.filter((x) => active(x) && x.customerId === customer.id)
  const purchases = data.purchase
    .filter((p) => active(p) && p.customerId === customer.id)
    .sort((a, b) => (b.purchaseDate || '').localeCompare(a.purchaseDate || ''))
  const ids = new Set([customer.id, ...vehicles.map((x) => x.id), ...purchases.map((p) => p.id)])
  const activity = data.activity.filter((a) => ids.has(a.recordId)).sort((a, b) => b.at.localeCompare(a.at))
  const spent = purchases.reduce((n, p) => n + (p.total ?? 0), 0)
  return { customer, vehicles, purchases, activity, spent }
}

/* ---------------------------------------------------------------- planning */

const CUSTOMER_FIELDS = ['name', 'phone', 'email', 'address', 'postcode', 'notes']
const VEHICLE_FIELDS = ['registration', 'make', 'model', 'year', 'vin', 'mileage', 'notes']

function cleanCustomer(input, { partial }) {
  const out = {}
  const has = (k) => input[k] !== undefined && (!partial || input[k] !== '')
  if (has('name') || !partial) out.name = v.personName('name', input.name)
  if (has('phone')) out.phone = v.phone('phone', input.phone)
  if (has('email')) out.email = v.email('email', input.email)
  if (has('address')) out.address = v.safeText('address', input.address, { max: 300 })
  if (has('postcode')) out.postcode = v.postcode('postcode', input.postcode)
  if (has('notes')) out.notes = v.safeText('notes', input.notes, { max: 1000 })
  return out
}

function cleanVehicle(input) {
  const out = {}
  const has = (k) => input[k] !== undefined && input[k] !== ''
  if (has('registration')) out.registration = v.registration('registration', input.registration)
  if (has('make')) out.make = titleCase(v.safeText('make', input.make, { max: 40 }))
  if (has('model')) out.model = v.safeText('model', input.model, { max: 60 })
  if (has('year')) out.year = v.modelYear('year', input.year)
  if (has('vin')) out.vin = v.vin('vin', input.vin)
  if (has('mileage')) out.mileage = v.mileage('mileage', input.mileage)
  if (has('notes')) out.notes = v.safeText('notes', input.notes, { max: 1000 })
  return out
}

/** Active vehicles a new one with `fields` would duplicate. `owner` is who it is for, if anyone yet. */
function vehicleDuplicates(fields, data, owner) {
  const out = []
  for (const x of data.vehicle.filter(active)) {
    const who = data.customer.find((c) => c.id === x.customerId)?.name
    if (fields.registration && v.regKey(x.registration) === v.regKey(fields.registration)) {
      out.push({ strength: 'exact', type: 'vehicle', id: x.id, label: recordLabel('vehicle', x), reason: who ? `same registration, owned by ${who}` : 'same registration' })
    } else if (fields.vin && vinKey(x.vin) === fields.vin) {
      out.push({ strength: 'exact', type: 'vehicle', id: x.id, label: recordLabel('vehicle', x), reason: 'same VIN' })
    } else if (
      owner && x.customerId === owner.id && !fields.registration && !x.registration &&
      v.nameKey(x.make) === v.nameKey(fields.make) && v.nameKey(x.model) === v.nameKey(fields.model)
    ) {
      out.push({ strength: 'likely', type: 'vehicle', id: x.id, label: recordLabel('vehicle', x), reason: `${owner.name} already has one with no registration` })
    }
  }
  return out
}

/**
 * Who a combined customer-and-vehicle add is for: `existing`, a customer
 * already on file, or null for a new one (with `sameName`, any customers who
 * merely share the name).
 *
 * Only a phone number or email that is already on file identifies someone
 * without asking, and then only when the name agrees. A name on its own never
 * does: "James Wilson" with no number, when a James Wilson exists, is handed
 * back for the mechanic to choose — the car is never filed against the wrong
 * person, and a second James Wilson is never created by accident.
 */
function customerFor(input, given, data) {
  if (input.id) return { existing: resolveCustomer({ id: input.id }, data), sameName: [] }
  const all = data.customer.filter(active)
  const byContact = all.filter(
    (c) => (given.phone && v.phoneKey(c.phone) === v.phoneKey(given.phone)) || (given.email && emailKey(c.email) === given.email),
  )
  if (byContact.length > 1) throw ambiguous('customer', byContact, data, 'that phone number or email')
  if (byContact.length === 1) {
    const c = byContact[0]
    if (v.nameKey(c.name) === v.nameKey(given.name)) return { existing: c, sameName: [] }
    throw new GarageError(
      'ambiguous',
      `That contact detail is already on file for ${c.name}, not ${given.name}. Choose ${c.name} if it is the same person; otherwise check the number or email.`,
      { role: 'customer', candidates: [candidate('customer', c, data)] },
    )
  }
  const sameName = all.filter((c) => v.nameKey(c.name) === v.nameKey(given.name))
  if (sameName.length && !given.phone && !given.email) {
    throw new GarageError(
      'ambiguous',
      `${sameName.length === 1 ? 'A customer' : `${sameName.length} customers`} called "${given.name}" ${sameName.length === 1 ? 'is' : 'are'} already on file. Choose one to add the vehicle to, or give a phone number to add a new customer.`,
      { role: 'customer', candidates: sameName.slice(0, 8).map((c) => candidate('customer', c, data)) },
    )
  }
  return { existing: null, sameName }
}

/** "ford" -> "Ford", but "BMW" and "McLaren" are left as written. */
function titleCase(s) {
  if (!s || s !== s.toLowerCase()) return s
  return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase())
}

function invalid(err) {
  if (err instanceof v.FieldError) return new GarageError('invalid', err.message, { field: err.field })
  return err
}

/** Preview rows for an insert: every field that has a value. */
function insertRows(type, record) {
  return SHEETS[type].columns
    .filter((c) => !c.system && c.key !== 'id' && record[c.key] !== '' && record[c.key] !== null && record[c.key] !== undefined)
    .map((c) => ({ field: c.key, label: c.header, before: '', after: show(type, c.key, record[c.key]) }))
}

function updateRows(type, before, fields) {
  return Object.keys(fields)
    .filter((k) => !columnFor(type, k)?.system || k === 'customerId' || k === 'status')
    .map((k) => ({ field: k, label: headerOf(type, k), before: show(type, k, before[k]), after: show(type, k, fields[k]) }))
}

/**
 * @param {any} action - already parsed by parseAction
 * @param {{ customer: any[], vehicle: any[], purchase: any[], activity: any[] }} data
 * @param {{ now: Date, newId: (prefix: string) => string, journal?: any[], staged?: (id: string) => any }} ctx
 */
export function plan(action, data, ctx) {
  try {
    return planInner(action, data, ctx)
  } catch (err) {
    throw invalid(err)
  }
}

function planInner(action, data, ctx) {
  const stamp = ctx.now.toISOString()
  const base = { title: ACTION_TITLES[action.type], warnings: [], duplicates: [], blocked: null, requiresAck: false }
  const fresh = (type, fields) => ({
    id: ctx.newId(SHEETS[type].prefix),
    ...fields,
    status: 'Active',
    crmId: '',
    createdAt: stamp,
    updatedAt: stamp,
    version: 1,
  })
  const bump = (rec, fields) => ({ ...fields, updatedAt: stamp, version: (Number(rec.version) || 1) + 1 })
  const update = (type, rec, fields) => ({
    op: 'update',
    type,
    id: rec.id,
    row: rec._row,
    fields: bump(rec, fields),
    before: Object.fromEntries(Object.keys(bump(rec, fields)).map((k) => [k, rec[k]])),
    label: recordLabel(type, { ...rec, ...fields }),
    rows: updateRows(type, rec, fields),
  })
  const mustEdit = (type, rec) => {
    if (rec._duplicateId) throw new GarageError('blocked', `${SHEETS[type].sheet} has more than one row with the ID ${rec.id}. Fix that in the workbook first.`)
  }

  switch (action.type) {
    /* ------------------------------------------------------------ reads */
    case 'find_customer': {
      const results = search(data, action.query, { types: ['customer'] })
      return { kind: 'read', ...base, results }
    }
    case 'find_vehicle': {
      const results = search(data, action.query, { types: ['vehicle'] })
      return { kind: 'read', ...base, results }
    }
    case 'show_history': {
      const customer = resolveCustomer(action.customer, data)
      return { kind: 'read', ...base, history: historyOf(data, customer), focus: { customerId: customer.id } }
    }
    case 'search_purchases': {
      let list = data.purchase.filter(active)
      let customer = null
      if (action.customer) {
        customer = resolveCustomer(action.customer, data)
        list = list.filter((p) => p.customerId === customer.id)
      }
      if (action.vehicle) {
        const veh = resolveVehicle(action.vehicle, data, customer)
        list = list.filter((p) => p.vehicleId === veh.id)
      }
      if (action.query) {
        const q = v.nameKey(action.query)
        list = list.filter((p) => v.nameKey(`${p.merchant} ${p.items} ${p.receiptNumber}`).includes(q))
      }
      const from = action.from ? v.calendarDate('from', action.from, { notFuture: false }) : ''
      const to = action.to ? v.calendarDate('to', action.to, { notFuture: false }) : ''
      if (from) list = list.filter((p) => p.purchaseDate >= from)
      if (to) list = list.filter((p) => p.purchaseDate && p.purchaseDate <= to)
      list.sort((a, b) => (b.purchaseDate || '').localeCompare(a.purchaseDate || ''))
      return { kind: 'read', ...base, purchases: list, focus: customer ? { customerId: customer.id } : undefined }
    }

    /* ----------------------------------------------------------- writes */
    case 'add_customer': {
      const fields = cleanCustomer(action.customer, { partial: false })
      const out = { kind: 'write', ...base }
      for (const c of data.customer.filter(active)) {
        if (fields.phone && v.phoneKey(c.phone) === v.phoneKey(fields.phone)) {
          out.duplicates.push({ strength: 'exact', type: 'customer', id: c.id, label: c.name, reason: 'same phone number' })
        } else if (fields.email && emailKey(c.email) === fields.email) {
          out.duplicates.push({ strength: 'exact', type: 'customer', id: c.id, label: c.name, reason: 'same email address' })
        } else if (v.nameKey(c.name) === v.nameKey(fields.name)) {
          out.duplicates.push({ strength: 'likely', type: 'customer', id: c.id, label: c.name, reason: 'same name' })
        }
      }
      if (out.duplicates.some((d) => d.strength === 'exact')) {
        out.blocked = 'This customer already exists. Update the existing record instead of adding another.'
      } else if (out.duplicates.length) out.requiresAck = true
      const rec = fresh('customer', { ...Object.fromEntries(CUSTOMER_FIELDS.map((k) => [k, ''])), ...fields })
      out.changes = [{ op: 'insert', type: 'customer', id: rec.id, record: rec, label: rec.name, rows: insertRows('customer', rec) }]
      out.focus = { customerId: rec.id }
      return out
    }

    case 'update_customer': {
      const rec = resolveCustomer(action.customer, data)
      mustEdit('customer', rec)
      const fields = cleanCustomer(action.changes, { partial: true })
      const changed = Object.fromEntries(Object.entries(fields).filter(([k, val]) => (rec[k] ?? '') !== val))
      if (!Object.keys(changed).length) throw new GarageError('nothing', `${rec.name}'s record already says that.`)
      const out = { kind: 'write', ...base }
      out.duplicates.push(...clashes('customer', data, rec.id, changed))
      if (out.duplicates.length) out.blocked = 'Another customer already has that contact detail.'
      out.changes = [update('customer', rec, changed)]
      out.focus = { customerId: rec.id }
      return out
    }

    case 'add_vehicle': {
      const owner = action.customer ? resolveCustomer(action.customer, data) : null
      const fields = cleanVehicle(action.vehicle)
      if (!fields.registration && !fields.vin && !fields.make && !fields.model) {
        throw new GarageError('invalid', 'A vehicle needs at least a registration, VIN, make or model.')
      }
      const out = { kind: 'write', ...base }
      out.duplicates.push(...vehicleDuplicates(fields, data, owner))
      if (out.duplicates.some((d) => d.strength === 'exact')) {
        out.blocked = 'This vehicle is already recorded. Link or update the existing record instead.'
      } else if (out.duplicates.length) out.requiresAck = true
      if (!fields.registration) out.warnings.push('No registration given. Add it when you have it, so receipts can be matched to this vehicle.')
      if (!owner) out.warnings.push('Not linked to a customer yet.')
      const rec = fresh('vehicle', {
        ...Object.fromEntries(VEHICLE_FIELDS.map((k) => [k, k === 'year' || k === 'mileage' ? null : ''])),
        ...fields,
        customerId: owner?.id ?? '',
        mileageDate: fields.mileage !== undefined && fields.mileage !== null ? stamp.slice(0, 10) : '',
      })
      const rows = insertRows('vehicle', rec)
      if (owner) rows.unshift({ field: 'customerId', label: 'Owner', before: '', after: `${owner.name} (${owner.id})` })
      out.changes = [{ op: 'insert', type: 'vehicle', id: rec.id, record: rec, label: recordLabel('vehicle', rec), rows: rows.filter((r) => r.field !== 'customerId' || owner) }]
      out.focus = { customerId: owner?.id, vehicleId: rec.id }
      return out
    }

    case 'add_customer_vehicle': {
      const vehicle = cleanVehicle(action.vehicle)
      if (!vehicle.registration && !vehicle.vin && !vehicle.make && !vehicle.model) {
        throw new GarageError('invalid', 'A vehicle needs at least a registration, VIN, make or model.')
      }
      // After a choice the id says who; what was said is still checked against them.
      const given = cleanCustomer(action.customer, { partial: Boolean(action.customer.id) })
      const { existing, sameName } = customerFor(action.customer, given, data)
      const out = { kind: 'write', ...base, changes: [] }

      let owner = existing
      if (existing) {
        mustEdit('customer', existing)
        out.title = 'Add vehicle to existing customer'
        // The customer's record is not edited here. Anything said about them
        // that differs from it is pointed out, not quietly dropped.
        const differs = Object.keys(given).filter((k) => given[k] && sameKey(k, given[k]) !== sameKey(k, existing[k]))
        if (differs.length) {
          out.warnings.push(
            `${existing.name}'s ${differs.map((k) => headerOf('customer', k).toLowerCase()).join(' and ')} on file ${differs.length === 1 ? 'is' : 'are'} different from what you said, and will not be changed. Update the customer separately if it has changed.`,
          )
          out.requiresAck = true
        }
      } else {
        for (const c of sameName) {
          out.duplicates.push({ strength: 'likely', type: 'customer', id: c.id, label: c.name, reason: 'same name, different contact details' })
        }
        if (sameName.length) {
          out.warnings.push(`A customer called ${sameName[0].name} is already on file with different contact details. Confirming adds a second customer. If it is the same person, cancel and add the vehicle to their record instead.`)
          out.requiresAck = true
        }
        owner = fresh('customer', { ...Object.fromEntries(CUSTOMER_FIELDS.map((k) => [k, ''])), ...given })
        out.changes.push({ op: 'insert', type: 'customer', id: owner.id, record: owner, label: owner.name, rows: insertRows('customer', owner) })
      }

      const clash = vehicleDuplicates(vehicle, data, existing)
      out.duplicates.push(...clash)
      const exact = clash.find((d) => d.strength === 'exact')
      if (exact) {
        const theirs = existing && data.vehicle.find((x) => x.id === exact.id)?.customerId === existing.id
        out.blocked = theirs
          ? `${exact.label} is already on ${existing.name}'s record. Nothing needs adding.`
          : `${exact.label} is already recorded (${exact.reason}). Nothing was linked. If the vehicle has changed hands, link it to the new owner instead.`
      } else if (clash.length) out.requiresAck = true
      if (!vehicle.registration) out.warnings.push('No registration given. Add it when you have it, so receipts can be matched to this vehicle.')

      const rec = fresh('vehicle', {
        ...Object.fromEntries(VEHICLE_FIELDS.map((k) => [k, k === 'year' || k === 'mileage' ? null : ''])),
        ...vehicle,
        customerId: owner.id,
        mileageDate: vehicle.mileage !== undefined && vehicle.mileage !== null ? stamp.slice(0, 10) : '',
      })
      const label = recordLabel('vehicle', rec)
      out.changes.push({
        op: 'insert',
        type: 'vehicle',
        id: rec.id,
        record: rec,
        label,
        rows: [
          { field: 'customerId', label: 'Owner', before: '', after: existing ? `${owner.name} (${owner.id}, already on file)` : `${owner.name} (new customer above)` },
          ...insertRows('vehicle', rec).filter((r) => r.field !== 'customerId'),
        ],
      })
      out.summary = existing
        ? `${label} added and linked to existing customer ${owner.name}.`
        : `New customer ${owner.name} added, with ${label} linked to them.`
      out.focus = { customerId: owner.id, vehicleId: rec.id }
      return out
    }

    case 'update_vehicle': {
      const rec = resolveVehicle(action.vehicle, data)
      mustEdit('vehicle', rec)
      const fields = cleanVehicle(action.changes)
      const changed = Object.fromEntries(Object.entries(fields).filter(([k, val]) => (rec[k] ?? '') !== val))
      if (!Object.keys(changed).length) throw new GarageError('nothing', `${recordLabel('vehicle', rec)} already says that.`)
      const out = { kind: 'write', ...base }
      if (changed.mileage !== undefined) {
        changed.mileageDate = stamp.slice(0, 10)
        if (rec.mileage !== null && changed.mileage < rec.mileage) {
          out.warnings.push(`The new mileage is lower than the ${show('vehicle', 'mileage', rec.mileage)} already recorded. Check the odometer reading.`)
          out.requiresAck = true
        }
      }
      const clash = clashes('vehicle', data, rec.id, changed)
      if (clash.length) {
        out.duplicates.push(...clash)
        out.blocked = `Another vehicle ${clash[0].reason.replace(/^already /, '')}.`
      }
      out.changes = [update('vehicle', rec, changed)]
      out.focus = { customerId: rec.customerId || undefined, vehicleId: rec.id }
      return out
    }

    case 'link_vehicle': {
      const owner = resolveCustomer(action.customer, data)
      const rec = resolveVehicle(action.vehicle, data)
      mustEdit('vehicle', rec)
      if (rec.customerId === owner.id) throw new GarageError('nothing', `${recordLabel('vehicle', rec)} is already linked to ${owner.name}.`)
      const out = { kind: 'write', ...base }
      const previous = data.customer.find((c) => c.id === rec.customerId)
      if (previous) {
        out.warnings.push(`This vehicle is currently linked to ${previous.name}. Confirming moves it to ${owner.name}; past purchases stay with whoever made them.`)
        out.requiresAck = true
      }
      const change = update('vehicle', rec, { customerId: owner.id })
      change.rows = [{ field: 'customerId', label: 'Owner', before: previous ? `${previous.name} (${previous.id})` : '', after: `${owner.name} (${owner.id})` }]
      out.changes = [change]
      out.focus = { customerId: owner.id, vehicleId: rec.id }
      return out
    }

    case 'add_purchase': {
      const owner = resolveCustomer(action.customer, data)
      const veh = action.vehicle ? resolveVehicle(action.vehicle, data) : null
      const p = action.purchase
      const out = { kind: 'write', ...base }
      if (veh && veh.customerId && veh.customerId !== owner.id) {
        throw new GarageError('blocked', `${recordLabel('vehicle', veh)} belongs to another customer. Link it to ${owner.name} first, or choose the right vehicle.`)
      }
      if (veh && !veh.customerId) out.warnings.push('That vehicle is not linked to this customer yet.')
      const items = (p.items ?? []).map((it, i) => {
        const description = v.safeText(`item ${i + 1}`, it.description, { max: 200, required: true })
        const qty = it.quantity === undefined || it.quantity === '' ? null : Number(it.quantity)
        if (qty !== null && (!Number.isFinite(qty) || qty <= 0 || qty > 10_000)) throw new v.FieldError('items', `Item ${i + 1} has an impossible quantity.`)
        return {
          description,
          quantity: qty,
          unitPrice: v.pence(`item ${i + 1} price`, it.unitPrice),
          lineTotal: v.pence(`item ${i + 1} total`, it.lineTotal),
        }
      })
      const fields = {
        purchaseDate: v.calendarDate('purchaseDate', p.purchaseDate, { required: true }),
        merchant: v.safeText('merchant', p.merchant, { max: 120 }),
        receiptNumber: v.safeText('receiptNumber', p.receiptNumber, { max: 60 }),
        subtotal: v.pence('subtotal', p.subtotal),
        vat: v.pence('vat', p.vat),
        total: v.pence('total', p.total, { required: true }),
        notes: v.safeText('notes', p.notes, { max: 1000 }),
        items: v.safeText('items', itemsSummary(items), { max: 2000 }),
      }
      if (fields.subtotal !== null && fields.vat !== null && Math.abs(fields.subtotal + fields.vat - fields.total) > 1) {
        out.warnings.push(`Subtotal ${v.formatPounds(fields.subtotal)} plus VAT ${v.formatPounds(fields.vat)} does not equal the total ${v.formatPounds(fields.total)}.`)
        out.requiresAck = true
      }
      const lines = items.map((it) => it.lineTotal ?? (it.unitPrice !== null && it.quantity ? it.unitPrice * it.quantity : null))
      if (lines.length && lines.every((x) => x !== null)) {
        const sum = lines.reduce((a, b) => a + b, 0)
        if (Math.abs(sum - fields.total) > 1 && (fields.subtotal === null || Math.abs(sum - fields.subtotal) > 1)) {
          out.warnings.push(`The items add up to ${v.formatPounds(sum)}, which matches neither the subtotal nor the total.`)
          out.requiresAck = true
        }
      }

      let receipt = null
      if (action.receipt) {
        receipt = ctx.staged?.(action.receipt.uploadId) ?? null
        if (!receipt) throw new GarageError('expired', 'The uploaded receipt is no longer available. Upload it again.')
        const ref = receiptRef(receipt.sha256)
        const known = data.purchase.find((x) => active(x) && x.receiptRef && x.receiptRef.startsWith(ref))
        if (known) {
          out.duplicates.push({
            strength: 'exact',
            type: 'purchase',
            id: known.id,
            label: recordLabel('purchase', known),
            reason: 'this exact receipt file has already been added',
          })
        }
      }
      for (const x of data.purchase.filter(active)) {
        if (fields.receiptNumber && x.receiptNumber && v.nameKey(x.receiptNumber) === v.nameKey(fields.receiptNumber) && v.nameKey(x.merchant) === v.nameKey(fields.merchant)) {
          out.duplicates.push({ strength: 'exact', type: 'purchase', id: x.id, label: recordLabel('purchase', x), reason: 'same merchant and receipt number' })
        } else if (x.purchaseDate === fields.purchaseDate && x.total === fields.total && (!fields.merchant || !x.merchant || v.nameKey(x.merchant) === v.nameKey(fields.merchant))) {
          out.duplicates.push({ strength: 'likely', type: 'purchase', id: x.id, label: recordLabel('purchase', x), reason: 'same date and total' })
        }
      }
      if (out.duplicates.some((d) => d.strength === 'exact')) out.blocked = 'This receipt appears to have been added already.'
      else if (out.duplicates.length) out.requiresAck = true

      const rec = fresh('purchase', {
        customerId: owner.id,
        vehicleId: veh?.id ?? '',
        ...fields,
        receiptRef: receipt ? `${receiptRef(receipt.sha256)}${receipt.ext}` : '',
        source: receipt ? 'receipt' : 'manual',
      })
      const rows = [
        { field: 'customerId', label: 'Customer', before: '', after: `${owner.name} (${owner.id})` },
        ...(veh ? [{ field: 'vehicleId', label: 'Vehicle', before: '', after: recordLabel('vehicle', veh) }] : []),
        ...insertRows('purchase', rec),
      ]
      if (receipt) rows.push({ field: 'receiptRef', label: 'Receipt file', before: '', after: receipt.name || 'attached' })
      out.changes = [{ op: 'insert', type: 'purchase', id: rec.id, record: rec, label: recordLabel('purchase', rec), rows, receipt: receipt ? action.receipt.uploadId : undefined }]
      out.structuredItems = items
      out.focus = { customerId: owner.id, vehicleId: veh?.id }
      return out
    }

    case 'undo':
      return planUndo(action.opId.toUpperCase(), data, ctx, base)
  }
  throw new GarageError('invalid', 'That is not something garage records can do.')
}

export const receiptRef = (sha256) => `RCPT-${sha256.slice(0, 24)}`

export function itemsSummary(items) {
  return items
    .map((it) => {
      const qty = it.quantity && it.quantity !== 1 ? `${it.quantity} × ` : ''
      const price = it.lineTotal ?? it.unitPrice
      return `${qty}${it.description}${price !== null && price !== undefined ? ` (${v.formatPounds(price)})` : ''}`
    })
    .join('; ')
}

/**
 * Reversing a confirmed operation, as a plan of its own. An addition becomes a
 * Voided record; an edit puts back what was there. Refused if anything has
 * changed the record since — reversing over someone's later edit would lose it.
 */
function planUndo(opId, data, ctx, base) {
  const journal = ctx.journal ?? []
  const at = journal.findIndex((e) => e.opId === opId)
  const entry = journal[at]
  if (!entry) throw new GarageError('not_found', `There is no record of operation ${opId} in this workbook.`)
  if (entry.undoes) throw new GarageError('blocked', 'That operation was itself a reversal. Make the change again instead.')
  if (entry.action === 'restore') throw new GarageError('blocked', 'A restore is reversed by restoring the backup taken just before it, under Backups.')
  if (journal.some((e) => e.undoes === opId)) throw new GarageError('blocked', 'That operation has already been reversed.')
  // A restore put the workbook back to some earlier moment; what was done
  // before it belongs to a history the workbook has left.
  if (journal.slice(at + 1).some((e) => e.action === 'restore')) {
    throw new GarageError('blocked', 'A backup has been restored since that operation, so it can no longer be reversed from here.')
  }
  const out = { kind: 'write', ...base, undoes: opId, changes: [] }
  const stamp = ctx.now.toISOString()
  // Records added together (a customer and their vehicle) are voided together,
  // so one does not count as depending on the other.
  const voidedTogether = new Set(entry.changes.filter((c) => c.op === 'insert').map((c) => c.id))
  for (const ch of entry.changes) {
    const matches = data[ch.type].filter((r) => r.id === ch.id)
    const rec = matches[0]
    if (!rec) throw new GarageError('blocked', `${ch.id} is no longer in the workbook, so this cannot be reversed.`)
    if (matches.length > 1 || rec._duplicateId) {
      throw new GarageError('blocked', `${SHEETS[ch.type].sheet} has more than one row with the ID ${ch.id}. Fix that in the workbook first.`)
    }
    const expectVersion = ch.op === 'insert' ? 1 : ch.after.version
    const changedSince = ch.digest ? recordDigest(rec) !== ch.digest : Number(rec.version) !== Number(expectVersion)
    if (changedSince) {
      throw new GarageError('blocked', `${recordLabel(ch.type, rec)} has changed since then, so reversing would overwrite later work.`)
    }
    const fields =
      ch.op === 'insert'
        ? { status: 'Voided' }
        : Object.fromEntries(Object.keys(ch.after).filter((k) => k !== 'version' && k !== 'updatedAt').map((k) => [k, ch.before[k] ?? '']))

    // Putting something back is a write like any other: it must not create
    // a duplicate that a fresh edit would be refused for, nor leave records
    // pointing at one that is no longer there.
    if (ch.op === 'insert') {
      const vehicles = ch.type === 'customer' ? data.vehicle.filter((x) => active(x) && x.customerId === rec.id && !voidedTogether.has(x.id)) : []
      const purchases = data.purchase.filter((x) => active(x) && (ch.type === 'customer' ? x.customerId === rec.id : ch.type === 'vehicle' && x.vehicleId === rec.id))
      if (vehicles.length || purchases.length) {
        const what = [vehicles.length && plural(vehicles.length, 'vehicle'), purchases.length && plural(purchases.length, 'purchase')].filter(Boolean).join(' and ')
        throw new GarageError('blocked', `${recordLabel(ch.type, rec)} has ${what} recorded against it since. Reverse or move those first.`)
      }
    } else {
      const clash = clashes(ch.type, data, rec.id, fields)
      if (clash.length) {
        out.duplicates.push(...clash)
        out.blocked = `Reversing would give ${recordLabel(ch.type, rec)} a detail another record now has (${clash[0].label} ${clash[0].reason}).`
      }
      if (fields.customerId && !data.customer.some((c) => active(c) && c.id === fields.customerId)) {
        out.blocked = `Reversing would link ${recordLabel(ch.type, rec)} to a customer who is no longer in the workbook.`
      }
    }
    const next = { ...fields, updatedAt: stamp, version: Number(rec.version) + 1 }
    out.changes.push({
      op: 'update',
      type: ch.type,
      id: rec.id,
      row: rec._row,
      fields: next,
      before: Object.fromEntries(Object.keys(next).map((k) => [k, rec[k]])),
      label: recordLabel(ch.type, rec),
      rows:
        ch.op === 'insert'
          ? [{ field: 'status', label: 'Status', before: rec.status || 'Active', after: 'Voided (kept, hidden from searches)' }]
          : updateRows(ch.type, rec, fields),
    })
  }
  return out
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
