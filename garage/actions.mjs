/**
 * The structured actions garage records understand, and nothing else.
 *
 * However a request arrives — typed, spoken, read off a receipt, or
 * interpreted by the model — it becomes one of these objects before anything
 * happens, and it is parsed here, strictly, by the process that owns the
 * workbook. The model can only ever PROPOSE one of these; it has no way to
 * write, and no way to say anything the schema does not have a field for.
 *
 * References are deliberately loose — "the customer called James Wilson", "the
 * vehicle AB12 CDE" — because resolving them to a record is the planner's job,
 * done against the workbook, never guessed by whoever wrote the request.
 */

import { z } from 'zod'

const str = (max) => z.string().trim().max(max)
const opt = (max) => str(max).optional()
const loose = z.union([z.string().trim().max(40), z.number()]).optional()

export const customerRef = z
  .object({
    id: opt(20),
    name: opt(120),
    phone: opt(40),
    email: opt(254),
    registration: opt(12),
  })
  .refine((r) => Object.values(r).some((v) => v), 'A customer reference needs an id, name, phone, email or registration.')

export const vehicleRef = z
  .object({
    id: opt(20),
    registration: opt(12),
    vin: opt(20),
    make: opt(40),
    model: opt(40),
    year: loose,
    customer: customerRef.optional(),
  })
  .refine((r) => r.id || r.registration || r.vin || r.make || r.model, 'A vehicle reference needs an id, registration, VIN or description.')

const customerFields = z.object({
  name: opt(120),
  phone: opt(40),
  email: opt(254),
  address: opt(300),
  postcode: opt(12),
  notes: opt(1000),
})

const vehicleFields = z.object({
  registration: opt(12),
  make: opt(40),
  model: opt(60),
  year: loose,
  vin: opt(20),
  mileage: loose,
  notes: opt(1000),
})

const item = z.object({
  description: str(200),
  quantity: z.union([z.number(), z.string().max(12)]).optional(),
  unitPrice: loose,
  lineTotal: loose,
})

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add_customer'), customer: customerFields.extend({ name: str(120) }) }),
  z.object({ type: z.literal('find_customer'), query: str(120).min(1) }),
  z.object({ type: z.literal('update_customer'), customer: customerRef, changes: customerFields }),
  z.object({ type: z.literal('add_vehicle'), customer: customerRef.optional(), vehicle: vehicleFields }),
  /**
   * "Add James Wilson, phone …, number plate GK53 UJL": the customer is found
   * or created and the vehicle added to them, in one preview and one save.
   * `customer.id` is set only when the mechanic has chosen an existing record.
   */
  z.object({
    type: z.literal('add_customer_vehicle'),
    customer: customerFields.extend({ id: opt(20) }).refine((c) => c.id || c.name, 'The customer needs a name.'),
    vehicle: vehicleFields,
  }),
  z.object({ type: z.literal('find_vehicle'), query: str(60).min(1) }),
  z.object({ type: z.literal('update_vehicle'), vehicle: vehicleRef, changes: vehicleFields }),
  z.object({ type: z.literal('link_vehicle'), vehicle: vehicleRef, customer: customerRef }),
  z.object({
    type: z.literal('add_purchase'),
    customer: customerRef,
    vehicle: vehicleRef.optional(),
    purchase: z.object({
      merchant: opt(120),
      receiptNumber: opt(60),
      purchaseDate: loose,
      items: z.array(item).max(100).optional(),
      subtotal: loose,
      vat: loose,
      total: loose,
      notes: opt(1000),
    }),
    /** A receipt staged with stageReceipt(); the file itself never travels in an action. */
    receipt: z.object({ uploadId: str(40) }).optional(),
  }),
  z.object({
    type: z.literal('search_purchases'),
    customer: customerRef.optional(),
    vehicle: vehicleRef.optional(),
    query: opt(120),
    from: loose,
    to: loose,
  }),
  z.object({ type: z.literal('show_history'), customer: customerRef }),
  z.object({ type: z.literal('undo'), opId: str(20) }),
])

export const WRITE_ACTIONS = new Set(['add_customer', 'update_customer', 'add_vehicle', 'add_customer_vehicle', 'update_vehicle', 'link_vehicle', 'add_purchase', 'undo'])

export const ACTION_TITLES = {
  add_customer: 'Add customer',
  find_customer: 'Find customer',
  update_customer: 'Update customer',
  add_vehicle: 'Add vehicle',
  add_customer_vehicle: 'Add customer and vehicle',
  find_vehicle: 'Find vehicle',
  update_vehicle: 'Update vehicle',
  link_vehicle: 'Link vehicle to customer',
  add_purchase: 'Add purchase',
  search_purchases: 'Search purchases',
  show_history: 'Customer history',
  undo: 'Reverse operation',
}

/** Parses untrusted input into an action, or says in one line why not. */
export function parseAction(input) {
  const r = actionSchema.safeParse(input)
  if (r.success) return { ok: true, action: r.data }
  const first = r.error.issues[0]
  const where = first?.path?.length ? `${first.path.join('.')}: ` : ''
  return { ok: false, error: `That request could not be understood (${where}${first?.message ?? 'invalid'}).` }
}
