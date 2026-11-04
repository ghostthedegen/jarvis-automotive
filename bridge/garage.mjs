import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'

/**
 * Garage records, as far as the bridge is concerned. Two separate things:
 *
 * 1. `garage_action`, the model's only way in. It turns what the mechanic
 *    asked for into ONE structured action and hands it to the interface,
 *    which re-parses it strictly, resolves "this customer" and names against
 *    the workbook, and puts a preview on screen. The model cannot write, cannot
 *    confirm, and is never sent the records: the result it gets back says what
 *    is on screen in a sentence with no customer details in it. Most requests
 *    never reach it at all — the interface recognises the common phrasings
 *    itself (src/lib/garage/commands.ts) and sends nothing to the model.
 *
 * 2. The /garage HTTP route, for the browser build. The desktop app keeps its
 *    workbooks on the Windows side and talks to them over IPC; in Chrome
 *    there is no such side, so the bridge hosts the same store
 *    (garage/host.mjs) under ~/.jarvis/garage.
 */

const loose = (schema, note) => schema.optional().catch(undefined).describe(note)
const text = (note) => loose(z.union([z.string(), z.number()]).transform(String), note)

const customerRef = z
  .object({
    current: loose(z.boolean(), 'true for "this customer" / "the customer" — the one on screen. Use instead of a name when they say that.'),
    name: text('The name exactly as the mechanic said it.'),
    phone: text('Only if they gave it.'),
    email: text('Only if they gave it.'),
    registration: text('A registration of one of their vehicles, if that is how they identified them.'),
  })
  .describe('Who the customer is, as the mechanic identified them. Never guess.')

const vehicleRef = z
  .object({
    current: loose(z.boolean(), 'true for "this vehicle" / "the car" — the one on screen.'),
    registration: text('Registration as said, e.g. "AB12 CDE".'),
    make: text('e.g. "Ford"'),
    model: text('e.g. "Focus"'),
    year: text('Model year, e.g. "2018"'),
  })
  .describe('Which vehicle, as the mechanic identified it.')

const fields = {
  name: text('Customer name.'),
  phone: text('Phone number, digits exactly as said.'),
  email: text('Email address.'),
  address: text('Street address.'),
  postcode: text('Postcode.'),
  notes: text('A note to record.'),
  registration: text('Vehicle registration.'),
  make: text('Vehicle make.'),
  model: text('Vehicle model.'),
  year: text('Vehicle model year.'),
  vin: text('17-character VIN.'),
  mileage: text('Odometer reading in miles, e.g. "87000".'),
  merchant: text('Where the purchase was made.'),
  receiptNumber: text('Receipt or invoice number.'),
  purchaseDate: text('Purchase date as said, e.g. "12/03/2025".'),
  total: text('Total amount paid, e.g. "59.98".'),
  vat: text('VAT amount.'),
  subtotal: text('Amount before VAT.'),
}

const schema = {
  action: z
    .enum([
      'add_customer',
      'find_customer',
      'update_customer',
      'add_vehicle',
      'add_customer_vehicle',
      'find_vehicle',
      'update_vehicle',
      'link_vehicle',
      'add_purchase',
      'search_purchases',
      'show_history',
      'add_uploaded_receipt',
    ])
    .describe('What the mechanic wants done.'),
  customer: loose(customerRef, 'The customer the action is about or for.'),
  vehicle: loose(vehicleRef, 'The vehicle the action is about.'),
  values: loose(z.object(fields).partial(), 'The new or changed values, ONLY the ones the mechanic actually said.'),
  query: text('For find_* and search_purchases: what to search for.'),
}

const DESCRIPTION = `Propose a change to, or a lookup in, the garage's customer records (the Excel workbook of customers, vehicles and purchases).

Use it whenever the mechanic asks to add, find, update or show a customer, a vehicle, a purchase or a receipt — once per request. It does NOT save anything: it puts a preview on the Garage Records screen and the mechanic confirms it there. It returns a sentence saying what is now on screen.

Rules:
- Put in only what the mechanic said. Never invent or complete a phone number, registration, date, amount or name; leave the field out instead.
- "this customer", "this vehicle", "the car" → current: true, not a name.
- A customer named together with a registration they drive ("add James Wilson, his plate is AB12 CDE") → action add_customer_vehicle, with customer {name, phone, email as said} and vehicle {registration, and make/model/year only if said}. One preview covers both; whether the customer is new or already on file is decided on screen, not by you.
- "add this uploaded receipt" → action add_uploaded_receipt; the receipt's contents are never given to you and you must not ask for them.
- Never say a change has been saved, added or updated. Say it is on screen to confirm.
- Never read customer details aloud or repeat them back from memory; they are on screen.
- Never mention this tool.`

/**
 * @param {(kind: string, args: object, timeoutMs?: number) => Promise<any>} ask
 * @param {() => string | null} currentTurn
 */
export function garageServer(ask, currentTurn) {
  return createSdkMcpServer({
    name: 'jarvis_garage',
    version: '1.0.0',
    instructions: 'Garage customer, vehicle and purchase records. Use `garage_action`; the mechanic confirms on screen.',
    alwaysLoad: true,
    tools: [
      tool('garage_action', DESCRIPTION, schema, async (args) => {
        try {
          const reply = await ask('garage', { request: args, turn: currentTurn() }, 20_000)
          if (reply?.error || typeof reply?.summary !== 'string') throw new Error(reply?.error || 'no answer')
          return { content: [{ type: 'text', text: reply.summary }] }
        } catch (err) {
          // The message is ours (the interface's), never record content.
          console.warn('[jarvis] garage_action:', err?.message ?? err)
          return {
            isError: true,
            content: [{ type: 'text', text: 'Garage records did not respond. Nothing was changed. Say so in one sentence.' }],
          }
        }
      }),
    ],
  })
}

/* ---------------------------------------------------------- HTTP for Chrome */

const MAX_BODY = 32 * 1024 * 1024

let hostPromise = null
function garageHost() {
  hostPromise ??= import('../garage/host.mjs').then(({ createGarageHost }) =>
    createGarageHost({
      root: process.env.JARVIS_GARAGE_DIR || path.join(homedir(), '.jarvis', 'garage'),
      log: (level, msg) => (level === 'error' ? console.error : console.log)(`[jarvis] ${msg}`),
    }),
  )
  return hostPromise
}

/** Byte fields travel as base64 inside JSON, marked so they are not confused with text. */
function encode(value) {
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString('base64') }
  if (Array.isArray(value)) return value.map(encode)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, encode(x)]))
  return value
}

function decode(value) {
  if (value && typeof value === 'object' && typeof value.$bytes === 'string' && Object.keys(value).length === 1) {
    return new Uint8Array(Buffer.from(value.$bytes, 'base64'))
  }
  if (Array.isArray(value)) return value.map(decode)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, decode(x)]))
  return value
}

/** Requests from this computer only: 127.0.0.0/8, ::1 and their v4-mapped forms. */
export function fromLoopback(address) {
  const a = String(address ?? '').replace(/^::ffff:/i, '')
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)
}

/**
 * POST /garage { op, args }. Only from this computer, and only from a page
 * whose Origin the bridge already trusts: a request with no Origin — which an
 * <img> load or a local script would be — is refused here, unlike the picture
 * endpoints, because this one reads and writes customer records.
 *
 * The Origin check stops other web pages, not other programs: anything off
 * this machine can send any Origin it likes, and the bridge listens on every
 * interface unless JARVIS_BRIDGE_HOST says otherwise. So the peer address is
 * checked first, whatever the bind address. A program already on this
 * computer could read the workbook files directly; this does not pretend to
 * stop it.
 */
export async function handleGarageHttp(req, res, cors, originAllowed) {
  const origin = req.headers.origin
  if (!fromLoopback(req.socket?.remoteAddress) || !origin || !originAllowed(origin)) {
    res.writeHead(403, cors)
    return res.end('forbidden')
  }
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    res.writeHead(415, cors)
    return res.end('json only')
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('too large')
    }
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    res.writeHead(400, cors)
    return res.end('bad json')
  }
  const host = await garageHost()
  const out = await host.call(body?.op, decode(body?.args ?? {}))
  res.writeHead(200, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' })
  return res.end(JSON.stringify(encode(out)))
}

export { encode as encodeGarage, decode as decodeGarage }
