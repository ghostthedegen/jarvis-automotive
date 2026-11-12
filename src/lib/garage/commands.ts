import type { Action, CustomerRef, VehicleRef } from './types'
import { isPlateMiss, isUkPlate, readPlate, type PlateRead } from './plate'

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

/** A registration that came from spoken words, or was corrected to fit the UK format: read back before saving. */
export type PlateCheck = Pick<PlateRead, 'plate' | 'spoken' | 'corrections'> & {
  /** Not safe to save on a plain "confirm": corrected, or spoken and not a standard UK plate. */
  doubtful: boolean
}

export type GarageCommand =
  | { kind: 'action'; action: Action; check?: PlateCheck }
  /** A registration was said but could not be read safely: ask again, guess nothing. */
  | { kind: 'clarify'; text: string }
  /** "No, it's GK53 UJM" while a preview waits: the same change with this registration. */
  | { kind: 'correct_plate'; registration: string; check?: PlateCheck }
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
  const reg = new RegExp(String.raw`(?:^|,?\s+)(?:with\s+)?(?:(?:the|a|its)\s+)?${PLATE_WORD}(?:\s+is)?\s+(.+)$`, 'i').exec(t)
  if (reg) {
    const plate = plateFrom(reg[1])
    // "number plate" said, but what followed is no plate: not a make called "Number".
    if (!plate) return null
    out.registration = plate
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
  if (!out.registration && /^[A-Z]{2}\d{2}\s?[A-Z]{3}$/i.test(t)) return { ...out, registration: plateFrom(t) ?? t.toUpperCase() }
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
  const compact = t.replace(new RegExp(String.raw`^(?:vehicle|car|van|${PLATE_WORD})\s+`, 'i'), '')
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
    // "fono", "phono": how the on-device recogniser has written "phone".
    ['phone', /(?:(?:phone|fono|phono)(?: number)?|mobile(?: number)?|number|tel(?:ephone)?)\s*(?:is\s+|of\s+)?(\+?[\d ()-]{7,20})/i],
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
  // A UK number said on its own, with no "phone" before it. Only a whole one,
  // leading 0 or +44 included: a number missing its 0 is not completed here.
  const bare = !out.phone && /(?:^|[\s,])((?:\+44\s?|0)\d(?:[ -]?\d){8,9})(?=[\s,]|$)/.exec(t)
  if (bare) {
    out.phone = bare[1].trim()
    t = (t.slice(0, bare.index) + t.slice(bare.index + bare[0].length)).trim()
  }
  // Only joining words may be left over; anything else means we misread it.
  if (t.replace(/\b(?:with|and|a|an|the|his|her|their)\b|[,;]/gi, '').trim()) return null
  return out
}

/** "James Wilson, phone 07700 900123" → the name, and any contact details said after it. */
function nameAndDetails(body: string): { name: string; extra: Record<string, string> } | null {
  const split = /^(.+?)(?:,|\s+with\s+|\s+(?=(?:(?:his|her|their)\s+)?(?:phone|mobile|email|post ?code|number|tel)\b))(.*)$/i.exec(body)
  const ref = customerRef((split ? split[1] : body).trim())
  if (!ref?.name) return null
  const extra = split ? details(split[2]) : {}
  // Speech-to-text often writes names in lower case; typed capitals are kept as written.
  const name = ref.name === ref.name.toLowerCase() ? ref.name.replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : ref.name
  return extra ? { name, extra } : null
}

/**
 * A registration as typed or as speech-to-text wrote it: "GK53 UJL",
 * "gk53ujl", "GK53-UJL", "G K 5 3 U J L", or spoken, "G K fifty three U J L"
 * (plate.ts). UK plates come back spaced the DVLA way; any other plate keeps
 * its two groups as written, or is joined up. Null for anything that is not
 * plainly a plate, and for one that could be read more than one way.
 */
export function plateFrom(text: string, { keyed = true } = {}): string | null {
  const r = plateRead(text, { keyed })
  return r && !isPlateMiss(r) ? r.plate : null
}

/** plateFrom, with how it was read: for the read-back, and for asking again. */
function plateRead(text: string, { keyed = true } = {}) {
  const parts = text
    .trim()
    .replace(/^(?:is|was)\s+/i, '')
    .replace(/[.!?]+$/, '')
    .split(/[\s-]+/)
    .filter(Boolean)
  if (!parts.length || parts.length > 12) return null
  // "a Golf 7", "the reservoir": an article in front of a word is not a letter.
  if (parts.length > 1 && (/^(?:an|the|it)$/i.test(parts[0]) || (/^a$/i.test(parts[0]) && /^[a-z]{4,}$/i.test(parts[1])))) return null
  const r = readPlate(parts.join(' '), { keyed })
  if (!r || isPlateMiss(r)) return r
  // A plate that is not UK-shaped, written as two groups, is kept as written.
  if (!r.spoken && !/\s/.test(r.plate) && parts.length === 2 && parts.every((p) => /^[A-Z0-9]{1,4}$/i.test(p))) {
    return { ...r, plate: `${parts[0]} ${parts[1]}`.toUpperCase() }
  }
  return r
}

/** What the caller should read back, when anything about the plate is worth checking. */
function checkOf(text: string): PlateCheck | undefined {
  const r = plateRead(text)
  if (!r || isPlateMiss(r) || (!r.spoken && !r.corrections.length)) return undefined
  const doubtful = r.corrections.length > 0 || !isUkPlate(r.plate)
  return { plate: r.plate, spoken: r.spoken, corrections: r.corrections, doubtful }
}

const PLATE_WORD = String.raw`(?:(?:(?:number|licen[cs]e)\s+)?plate|numberplate|registration(?:\s+(?:number|plate))?|reg(?:\s+(?:number|no\.?|plate))?)`

/** Current, prefix and suffix style UK plates: the only ones taken without a "plate"/"reg" keyword. */
const UK_PLATE = /^(?:[A-Z]{2}\d{2}[A-Z]{3}|[A-Z]\d{1,3}[A-Z]{3}|[A-Z]{3}\d{1,3}[A-Z])$/

/**
 * "GK53 UJL", "a Ford Focus, reg GK53 UJL", "a 2018 Ford Focus GK53UJL". Always
 * with a registration. `keyed`: it followed "plate"/"reg"/"registration", so
 * any plate shape is taken; after "his car is" or "she drives" only a UK one
 * is, or "BMW 320" would become a registration.
 */
function carWithPlate(text: string, keyed: boolean): { car: Record<string, string | number>; plateText: string } | null {
  const t = text.trim().replace(/^(?:is|was)\s+/i, '')
  const plate = plateFrom(t, { keyed })
  if (plate && (keyed || (UK_PLATE.test(plate.replace(/\s/g, '')) && !MAKES.test(t)))) return { car: { registration: plate }, plateText: t }
  const inner = new RegExp(String.raw`^(.+?)(?:,\s*|\s+)(?:with\s+)?(?:(?:the|its)\s+)?${PLATE_WORD}(?:\s+is)?\s+(.+)$`, 'i').exec(t)
  // Without a keyword, only a current-style plate at the very end is taken.
  const bare = inner ? null : /^(.+?)[,\s]+([A-Z]{2}\d{2}\s?[A-Z]{3})$/i.exec(t)
  const m = inner ?? bare
  const reg = m && plateFrom(m[2])
  const car = m && vehicleFrom(m[1].replace(/,$/, ''))
  if (!reg || !car || car.registration) return null
  return { car: { ...car, registration: reg }, plateText: m[2] }
}

/** Where the car is said: ", number plate …", " and his reg is …", ", she drives …". */
const CAR_CLAUSE = new RegExp(
  String.raw`(?:,\s*|\s+)(?:(?:and|with)\s+)?(?:` +
    String.raw`(?:(?:his|her|their|the)\s+)?(?:${PLATE_WORD}|car(?:'s)?(?:\s+(?:reg(?:istration)?|plate))?|van|vehicle)(?:\s+(?:is|number))?` +
    String.raw`|(?:he|she|they)\s+(?:drives?|has|have|owns?|runs?)` +
    String.raw`)\s+`,
  'gi',
)

/** What is left in front of a plate keyword when nobody was named. */
const NOT_A_NAME = /^(?:(?:a|an|the|new|this|that)\s+)*(?:number|licen[cs]e|vehicle|car|van|reg|registration|plate|customer)?$/i

/** The clause itself said "plate", "reg" or "registration". */
const PLATE_KEYED = new RegExp(String.raw`\b${PLATE_WORD}\b`, 'i')

/** First words that make "add a Ford Focus reg …" a car, not a customer called Ford Focus. */
const MAKES =
  /^(?:ford|vauxhall|volkswagen|vw|bmw|audi|mercedes(?:-benz)?|merc|toyota|nissan|honda|peugeot|renault|citroen|citroën|fiat|kia|hyundai|skoda|seat|mini|mazda|volvo|land|range|jaguar|tesla|suzuki|mitsubishi|lexus|porsche|dacia|subaru|jeep|alfa|smart|transit|golf|polo|corsa|astra|focus|fiesta)\b/i

/**
 * "Add James Wilson, phone 07700 900123, number plate GK53 UJL": a customer
 * and the car they drive, as one request. Needs a name the parser is sure of
 * and a registration; anything less is left for the other patterns.
 */
function customerWithCar(t: string): GarageCommand | null {
  // "At James Wilson, phone …": "add" as the on-device recogniser has heard it.
  // Only ever with a name and a plate after it, and still only a preview.
  const m = /^(?:add|at|ad|create|register|save|new)(?: a)?(?: new)?( customer(?: record)?)?(?: (?:called|named|for))?\s+(.+)$/i.exec(t)
  if (!m) return null
  const said = m[1] !== undefined
  const body = m[2]
  // Latest first, so the longest name wins: "James Van Dyke, plate …" is not
  // "James", who drives a "Dyke".
  for (const c of [...body.matchAll(CAR_CLAUSE)].reverse()) {
    const head = body.slice(0, c.index).trim()
    // "add number plate …", "add a vehicle with registration …": no person in it.
    if (NOT_A_NAME.test(head)) continue
    const found = carWithPlate(body.slice(c.index + c[0].length), PLATE_KEYED.test(c[0]))
    const who = found && nameAndDetails(head)
    if (!found || !who) continue
    // "add a Ford Focus reg AB12 CDE" names a car, not a person, unless they said "customer".
    if (!said && MAKES.test(who.name)) return null
    const check = checkOf(found.plateText)
    return {
      kind: 'action',
      action: { type: 'add_customer_vehicle', customer: { name: who.name, ...who.extra }, vehicle: found.car },
      ...(check ? { check } : {}),
    }
  }
  return null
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
  return matchTidy(t, pending) ?? unreadablePlate(t)
}

function matchTidy(t: string, pending: boolean): GarageCommand | null {
  let m: RegExpExecArray | null

  if (pending) {
    if (/^(?:yes[, ]*)?(?:confirm|confirmed|save it|save that|save the changes?|go ahead and save(?: it)?)(?: (?:it|that|the changes?|changes|the change))?$/i.test(t)) {
      return { kind: 'confirm' }
    }
    if (/^(?:no[, ]*)?(?:cancel|discard|don't save|do not save|scrap)(?: (?:it|that|the changes?|the change))?$/i.test(t)) return { kind: 'cancel' }
    // "No, it's GK53 UJM" / "change the registration to GK53 UJM": the plate
    // in the preview was misheard. The same change is shown again with this one.
    const fix = new RegExp(
      String.raw`^(?:no[, ]+)?(?:(?:it'?s|it is|that'?s|that should be|it should be)\s+|(?:change|correct|make)\s+(?:the\s+)?${PLATE_WORD}\s+(?:to|into)\s+|(?:the\s+)?${PLATE_WORD}\s+(?:is|should be)\s+)(.+)$`,
      'i',
    ).exec(t)
    if (fix) {
      const r = plateRead(fix[1])
      if (isPlateMiss(r)) return unclear(r.heard)
      if (r) {
        const check = checkOf(fix[1])
        return { kind: 'correct_plate', registration: r.plate, ...(check ? { check } : {}) }
      }
    }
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

  // add James Wilson, phone 07700 900123, number plate GK53 UJL
  const both = customerWithCar(t)
  if (both) return both

  // add number plate GK53 UJL / add a vehicle with registration GK53 UJL
  if ((m = new RegExp(String.raw`^(?:add|at|save|record)(?: (?:a|an|the))?(?: new)?(?: (?:vehicle|car|van)(?: with)?(?: (?:a|the))?)? ${PLATE_WORD}(?: (?:of|is))?\s+(.+)$`, 'i').exec(t))) {
    const reg = plateFrom(m[1])
    if (reg) return withCheck({ type: 'add_vehicle', vehicle: { registration: reg } }, m[1])
  }

  // his number plate is GK53 UJL / James Wilson's car registration is GK53 UJL
  if ((m = new RegExp(String.raw`^(?:(?:and|so|also)\s+)?(.+?)\s+(?:(?:car|van|vehicle)(?:'s)?\s+)?${PLATE_WORD}(?:\s+(?:is|will be|should be))?\s+(.+)$`, 'i').exec(t))) {
    const owner = m[1].trim()
    const reg = plateFrom(m[2])
    const possessive = /^(?:his|her|their)$/i.test(owner) || /(?:'s|s')$/i.test(owner)
    if (reg && possessive && !QUESTION.test(owner)) {
      const customer = customerRef(owner)
      if (customer) return withCheck({ type: 'add_vehicle', customer, vehicle: { registration: reg } }, m[2])
    }
  }

  // add a new customer called James Wilson [with phone …]
  if ((m = /^(?:add|create|new)(?: a)?(?: new)? customer(?: record)?(?: (?:called|named|for))?\s+(.+)$/i.exec(t))) {
    const who = nameAndDetails(m[1])
    return who ? { kind: 'action', action: { type: 'add_customer', customer: { name: who.name, ...who.extra } } } : null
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
  // …and "open James Wilson's vehicle", "pull up Sam Patel's record": the
  // customer's own record, with their vehicles and history, in Garage Records.
  if ((m = /^(?:show|list|get|display|open|pull up|bring up)(?: me)? (.+?)(?:'s|s') (purchases|purchase history|history|records?|vehicles?|cars?|vans?)$/i.exec(t))) {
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

/**
 * Asked to save a registration that could not be read safely. Said back,
 * rather than left for the model, which might guess at one.
 */
function unreadablePlate(t: string): GarageCommand | null {
  if (/^(?:add|at|save|record|register|new|create)\b|^(?:his|her|their)\b|(?:'s|s') /i.test(t) && !QUESTION.test(t)) {
    const all = [...t.matchAll(new RegExp(String.raw`\b${PLATE_WORD}(?:\s+(?:is|of))?\s+`, 'gi'))]
    const last = all.at(-1)
    if (last) {
      const tail = t.slice(last.index + last[0].length)
      const r = plateRead(tail)
      if (isPlateMiss(r)) return unclear(r.heard)
      if (!r && looksLikeAPlateAttempt(tail)) return unclear(tail)
    }
  }
  return null
}

/** Questions that mention a customer's plate are for JARVIS, not commands. */
const QUESTION = /^(?:what|which|who|whose|where|when|why|how|is|are|does|did|do|can|could|should|would|will|has|have|tell|show|find|look)\b/i

function withCheck(action: Action, plateText: string): GarageCommand {
  const check = checkOf(plateText)
  return { kind: 'action', action, ...(check ? { check } : {}) }
}

/** Digits, or letters said one at a time: someone was reading out a plate. */
function looksLikeAPlateAttempt(tail: string): boolean {
  const words = tail.trim().split(/[\s,.-]+/).filter(Boolean)
  return /\d|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/i.test(tail) ||
    words.filter((w) => w.length === 1).length >= 2
}

function unclear(heard: string): GarageCommand {
  return {
    kind: 'clarify',
    text: `I didn't catch that registration clearly, sir${heard ? ` — I heard "${heard.slice(0, 40)}"` : ''}. Please say it again, or type it.`,
  }
}
