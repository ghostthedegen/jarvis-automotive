import type { Action, CustomerRef, VehicleRef } from './types'

/**
 * Garage requests recognised on this computer, before anything is sent to the
 * model.
 *
 * The common things a mechanic says — "add a new customer called James
 * Wilson", "update this vehicle's mileage to 87,000" — follow a handful of
 * shapes, and recognising them here means the customer's name and number
 * never leave the machine at all. Anything that does not fit is left for the
 * model, which can only propose the same structured actions (bridge/garage.mjs).
 *
 * Deliberately narrow. Each pattern must match the WHOLE utterance, so a
 * question that merely mentions a customer ("what did James Wilson's car come
 * in for?") is never mistaken for a command. The output is a proposal like any
 * other: the host validates it and the mechanic confirms it on screen.
 */

export type GarageTab = 'customers' | 'vehicles' | 'purchases' | 'activity'

export type GarageCommand =
  | { kind: 'action'; action: Action }
  | { kind: 'confirm' }
  | { kind: 'cancel' }
  | { kind: 'open'; tab?: GarageTab }
  | { kind: 'upload_receipt' }
  | { kind: 'add_uploaded_receipt'; customer?: CustomerRef }
  | { kind: 'undo_last' }

/** Lowercased, spoken punctuation gone, but the original casing kept for values. */
function tidy(said: string): string {
  return said
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:hey |ok |okay )?jarvis[, ]+/i, '')
    .replace(/^(?:please|can you|could you|would you)[, ]+/i, '')
    .replace(/[,\s]+please$/i, '')
    .replace(/[.!?]+$/, '')
    .trim()
}

const CURRENT_CUSTOMER = /^(?:this|the|that|current) customer(?:'s)?$|^(?:his|her|their|them|him)$/i
const CURRENT_VEHICLE = /^(?:this|the|that|current) (?:vehicle|car|van)(?:'s)?$|^it(?:s|'s)?$/i

function customerRef(text: string): CustomerRef | null {
  const t = text.trim().replace(/'s$|s'$/i, '').replace(/\brecords?$/i, '').trim()
  if (!t) return null
  if (CURRENT_CUSTOMER.test(t) || CURRENT_CUSTOMER.test(`${t}'s`)) return { current: true }
  const name = t.replace(/^(?:customer|mr\.?|mrs\.?|ms\.?|miss|dr\.?)\s+/i, '').trim()
  if (!/^[\p{L}][\p{L}' .-]{0,79}$/u.test(name) || name.split(' ').length > 5) return null
  // A name does not start with an article or a pronoun: "the reservoir", "my van".
  if (/^(?:the|a|an|my|our|your|this|that|it)\b/i.test(name)) return null
  return { name }
}

/** "2018 Ford Focus", "a Ford Focus reg AB12 CDE", "AB12CDE". */
export function vehicleFrom(text: string): Record<string, string | number> | null {
  let t = text.trim().replace(/^(?:a|an|the)\s+/i, '')
  const out: Record<string, string | number> = {}
  const reg = /(?:,?\s*(?:with\s+)?(?:registration|reg(?:istration)?\s*(?:number|no\.?)?|plate)\s+)([A-Z0-9]{1,4}\s?[A-Z0-9]{1,4})\s*$/i.exec(t)
  if (reg) {
    out.registration = reg[1].toUpperCase()
    t = t.slice(0, reg.index).trim()
  }
  const vin = /,?\s*(?:with\s+)?vin\s+([A-HJ-NPR-Z0-9]{17})\s*$/i.exec(t)
  if (vin) {
    out.vin = vin[1].toUpperCase()
    t = t.slice(0, vin.index).trim()
  }
  const year = /^((?:19|20)\d{2})\s+/.exec(t)
  if (year) {
    out.year = Number(year[1])
    t = t.slice(year[0].length)
  }
  t = t.replace(/\s+(?:vehicle|car|van)$/i, '').trim()
  if (!t && Object.keys(out).length) return out
  // A bare plate on its own.
  if (!out.registration && /^[A-Z]{2}\d{2}\s?[A-Z]{3}$/i.test(t)) return { ...out, registration: t.toUpperCase() }
  if (!/^[\p{L}\d][\p{L}\d .-]{0,59}$/u.test(t)) return null
  const words = t.split(' ')
  if (words.length > 5) return null
  out.make = words[0]
  if (words.length > 1) out.model = words.slice(1).join(' ')
  return out
}

function vehicleRef(text: string): VehicleRef | null {
  const t = text.trim().replace(/'s$/i, '')
  if (CURRENT_VEHICLE.test(t) || CURRENT_VEHICLE.test(`${t}'s`)) return { current: true }
  const compact = t.replace(/^(?:vehicle|car|van|registration|reg)\s+/i, '')
  if (/^[A-Z0-9]{2,4}\s?[A-Z0-9]{1,4}$/i.test(compact) && /\d/.test(compact) && /[a-z]/i.test(compact)) {
    return { registration: compact.toUpperCase() }
  }
  const v = vehicleFrom(compact)
  if (!v) return null
  return v as VehicleRef
}

/** Contact details said after the name: "with phone 07700 900123 and email a@b.com". */
function details(rest: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  let t = rest.trim()
  const parts = [
    ['phone', /(?:phone(?: number)?|mobile(?: number)?|number|tel(?:ephone)?)\s*(?:is\s+|of\s+)?(\+?[\d ()-]{7,20})/i],
    ['email', /(?:email(?: address)?)\s*(?:is\s+|of\s+)?([^\s,]+@[^\s,]+)/i],
    ['postcode', /(?:post ?code)\s*(?:is\s+|of\s+)?([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})/i],
  ] as const
  for (const [key, re] of parts) {
    const m = re.exec(t)
    if (m) {
      out[key] = m[1].trim()
      t = (t.slice(0, m.index) + t.slice(m.index + m[0].length)).trim()
    }
  }
  // Only joining words may be left over; anything else means we misread it.
  if (t.replace(/\b(?:with|and|a|an|the)\b|[,;]/gi, '').trim()) return null
  return out
}

const FIELD: Record<string, string> = {
  phone: 'phone',
  'phone number': 'phone',
  mobile: 'phone',
  'mobile number': 'phone',
  number: 'phone',
  email: 'email',
  'email address': 'email',
  postcode: 'postcode',
  'post code': 'postcode',
  address: 'address',
  name: 'name',
  notes: 'notes',
  note: 'notes',
}

const VEHICLE_FIELD: Record<string, string> = {
  mileage: 'mileage',
  miles: 'mileage',
  odometer: 'mileage',
  'odometer reading': 'mileage',
  registration: 'registration',
  reg: 'registration',
  'registration number': 'registration',
  vin: 'vin',
  colour: 'notes',
  notes: 'notes',
  year: 'year',
  make: 'make',
  model: 'model',
}

/**
 * The garage command in `said`, or null when it is not one.
 * @param pending - a preview is waiting for confirmation, so "confirm" and
 *   "cancel" mean something
 */
export function matchGarageCommand(said: string, { pending = false } = {}): GarageCommand | null {
  const t = tidy(said)
  if (!t || t.length > 300) return null
  let m: RegExpExecArray | null

  if (pending) {
    if (/^(?:yes[, ]*)?(?:confirm|confirmed|save it|save that|save the changes?|go ahead and save(?: it)?)(?: (?:it|that|the changes?|changes|the change))?$/i.test(t)) {
      return { kind: 'confirm' }
    }
    if (/^(?:no[, ]*)?(?:cancel|discard|don't save|do not save|scrap)(?: (?:it|that|the changes?|the change))?$/i.test(t)) return { kind: 'cancel' }
  }

  if (/^(?:open|show|go to)(?: me)?(?: the)? (?:garage records|customer records|records)$/i.test(t)) return { kind: 'open' }
  if ((m = /^(?:open|show|list)(?: me)?(?: all)?(?: the)? (customers|vehicles|purchases|activity(?: history| log)?)$/i.exec(t))) {
    const w = m[1].toLowerCase()
    return { kind: 'open', tab: w.startsWith('activity') ? 'activity' : (w as GarageTab) }
  }
  if (/^upload (?:a |the )?(?:new )?(?:purchase )?receipt$/i.test(t)) return { kind: 'upload_receipt' }
  if ((m = /^(?:add|attach|file|save|record) (?:this|the|that)(?: uploaded)?(?: purchase)? receipt(?: (?:to|against|for|on) (.+?))?$/i.exec(t))) {
    const to = m[1]?.replace(/\s+(?:records?|account|file)$/i, '').trim()
    if (!to) return { kind: 'add_uploaded_receipt' }
    const ref = customerRef(to)
    return ref ? { kind: 'add_uploaded_receipt', customer: ref } : null
  }
  if (/^(?:undo|reverse)(?: (?:that|it|the last change|my last change|the last operation))?$/i.test(t)) return { kind: 'undo_last' }

  // add a new customer called James Wilson [with phone …]
  if ((m = /^(?:add|create|new)(?: a)?(?: new)? customer(?: record)?(?: (?:called|named|for))?\s+(.+)$/i.exec(t))) {
    const body = m[1]
    const split = /^(.+?)(?:,|\s+with\s+|\s+(?=(?:phone|mobile|email|post ?code|number|tel)\b))(.*)$/i.exec(body)
    const name = (split ? split[1] : body).trim()
    const ref = customerRef(name)
    if (!ref?.name) return null
    const extra = split ? details(split[2]) : {}
    if (!extra) return null
    return { kind: 'action', action: { type: 'add_customer', customer: { name: ref.name, ...extra } } }
  }

  // find customer James Wilson / look up customer 07700…
  if ((m = /^(?:find|search for|look up|lookup|search)(?: the| a)? customers?(?: (?:called|named))?\s+(.+)$/i.exec(t))) {
    return { kind: 'action', action: { type: 'find_customer', query: m[1] } }
  }
  if ((m = /^(?:find|search for|look up|lookup)(?: the| a)? (?:vehicle|car|van)s?(?: with registration| reg)?\s+(.+)$/i.exec(t))) {
    return { kind: 'action', action: { type: 'find_vehicle', query: m[1] } }
  }

  // show me all purchases belonging to this customer / show James Wilson's history
  if (
    (m = /^(?:show|list|get|display)(?: me)?(?: all)?(?: the)? (purchases|purchase history|history|records|vehicles and purchases|vehicles)(?: (?:belonging to|for|of|made by|from))?\s+(.+)$/i.exec(t))
  ) {
    const ref = customerRef(m[2])
    if (!ref) return null
    const what = m[1].toLowerCase()
    return what.startsWith('purchase')
      ? { kind: 'action', action: { type: 'search_purchases', customer: ref } }
      : { kind: 'action', action: { type: 'show_history', customer: ref } }
  }
  if ((m = /^(?:show|list|get|display)(?: me)? (.+?)(?:'s|s') (purchases|purchase history|history|records|vehicles)$/i.exec(t))) {
    const ref = customerRef(m[1])
    if (!ref) return null
    return m[2].toLowerCase().startsWith('purchase')
      ? { kind: 'action', action: { type: 'search_purchases', customer: ref } }
      : { kind: 'action', action: { type: 'show_history', customer: ref } }
  }

  // add a 2018 Ford Focus to James Wilson's vehicles
  if ((m = /^add (?:a |an |the )?(?:new )?((?:vehicle|car|van) )?(.+?) (?:to|for) (.+?)((?:'s|s')? (?:vehicles|cars|record|records|account))?$/i.exec(t))) {
    const vehicle = vehicleFrom(m[2])
    const customer = customerRef(m[3])
    if (!vehicle || !customer) return null
    // "add coolant to the reservoir" has the same shape. Only take it when
    // something says it is a vehicle: the word itself, a model year, a plate,
    // or "…'s vehicles" at the end.
    if (!m[1] && !m[4] && !vehicle.year && !vehicle.registration && !vehicle.vin) return null
    return { kind: 'action', action: { type: 'add_vehicle', customer, vehicle } }
  }
  if ((m = /^add (?:a |an )?(?:new )?(?:vehicle|car|van)\s+(.+)$/i.exec(t))) {
    const vehicle = vehicleFrom(m[1])
    return vehicle ? { kind: 'action', action: { type: 'add_vehicle', vehicle } } : null
  }

  // link AB12 CDE to James Wilson
  if ((m = /^(?:link|assign|move) (?:the )?(?:vehicle |car |van )?(.+?) to (.+?)(?:'s)?(?: (?:account|record|records))?$/i.exec(t))) {
    const vehicle = vehicleRef(m[1])
    const customer = customerRef(m[2])
    if (!vehicle || !customer) return null
    return { kind: 'action', action: { type: 'link_vehicle', vehicle, customer } }
  }

  // update this vehicle's mileage to 87,000 / set the mileage on AB12 CDE to 87000
  if (
    (m = /^(?:update|set|change|record|put)(?: the)? (?:(.+?)(?:'s|s') )?(mileage|odometer(?: reading)?|miles|registration|reg|vin|make|model|year)(?: (?:on|of|for) (.+?))? (?:to|as|at) (.+)$/i.exec(t))
  ) {
    const field = VEHICLE_FIELD[m[2].toLowerCase()]
    const who = m[1] ?? m[3]
    const vehicle = who ? vehicleRef(who) : { current: true }
    if (!vehicle || !field) return null
    const value = field === 'mileage' ? m[4].replace(/\s*(?:miles?|mi)$/i, '') : m[4]
    return { kind: 'action', action: { type: 'update_vehicle', vehicle, changes: { [field]: value } } }
  }

  // update James Wilson's phone number to … / change this customer's email to …
  if ((m = /^(?:update|set|change)(?: the)? (.+?)(?:'s|s') (phone number|phone|mobile number|mobile|number|email address|email|post code|postcode|address|name|notes?) to (.+)$/i.exec(t))) {
    const customer = customerRef(m[1])
    const field = FIELD[m[2].toLowerCase()]
    if (!customer || !field) return null
    return { kind: 'action', action: { type: 'update_customer', customer, changes: { [field]: m[3] } } }
  }

  // search purchases for brake pads
  if ((m = /^(?:search|find|look up)(?: the)? purchases? (?:for|of|containing|with)\s+(.+)$/i.exec(t))) {
    return { kind: 'action', action: { type: 'search_purchases', query: m[1] } }
  }
  return null
}
