import { create } from 'zustand'
import { garage, GarageCallError } from './lib/garage/client'
import type { GarageCommand, GarageTab, PlateCheck } from './lib/garage/commands'
import { spellPlate } from './lib/garage/plate'
import type {
  Action,
  Candidate,
  CommitResult,
  CustomerRef,
  Focus,
  History,
  Plan,
  Purchase,
  ReadResult,
  Records,
  SearchHit,
  Source,
  Staged,
  Status,
  VehicleRef,
} from './lib/garage/types'
import type { Extraction, Field } from './lib/garage/receipt'

/**
 * Garage Records on screen, and the one place requests become previews.
 *
 * However a request starts — typed, spoken, a button, a receipt, or the model
 * proposing one through the bridge — it comes through propose(): "this
 * customer" is resolved to the record on screen, the host builds a plan, and
 * a write waits here as `pending` until the mechanic confirms it. Nothing in
 * this file writes a workbook; commit() hands the host back the plan's id and
 * reports exactly what it said happened.
 *
 * What goes back to the model (Told.model) is a sentence about what is on
 * screen — never a record, a name or a number. What JARVIS says aloud
 * (Told.spoken) carries no record details either, because with a cloud voice
 * configured the spoken text is sent to it.
 */

export type Tab = GarageTab | 'receipt'

export type Outcome = { kind: 'ok' | 'error' | 'info'; text: string; opId?: string; reversible?: boolean }

export type Pending = { plan: Plan; action: Action; source: Source; acknowledged: boolean; busy: boolean }

export type Choice = { role: 'customer' | 'vehicle'; candidates: Candidate[]; action: Action; source: Source; message: string }

type FieldState = 'confirmed' | 'uncertain' | 'missing' | 'edited'

export type ReceiptForm = {
  merchant: string
  receiptNumber: string
  /** DD/MM/YYYY as typed */
  purchaseDate: string
  subtotal: string
  vat: string
  total: string
  registration: string
  customerRef: string
  notes: string
  items: { description: string; quantity: string; unitPrice: string; lineTotal: string; status: FieldState }[]
}

export type ReceiptReview = {
  phase: 'reading' | 'review' | 'error'
  fileName: string
  progress: string
  error: string | null
  staged: Staged | null
  extraction: Extraction | null
  text: string
  form: ReceiptForm
  status: Partial<Record<keyof Omit<ReceiptForm, 'items'>, FieldState>>
  customerId: string
  vehicleId: string
  /** How the customer/vehicle were picked, for the mechanic to see. */
  match: string
  checked: boolean
}

type GarageState = {
  open: boolean
  tab: Tab
  status: Status | null
  records: Records | null
  loading: boolean
  loadError: string | null
  focus: Focus
  history: History | null
  results: { title: string; hits?: SearchHit[]; purchases?: Purchase[] } | null
  pending: Pending | null
  choice: Choice | null
  outcome: Outcome | null
  receipt: ReceiptReview | null

  show: (tab?: Tab) => void
  hide: () => void
  setTab: (tab: Tab) => void
  refresh: () => Promise<void>
  setFocus: (focus: Focus) => void
  openCustomer: (id: string) => Promise<void>
  closeDetail: () => void
  setOutcome: (o: Outcome | null) => void
  acknowledge: (v: boolean) => void
  cancel: () => void
  setReceipt: (fn: (r: ReceiptReview) => ReceiptReview) => void
  clearReceipt: () => void
  clearResults: () => void
}

export const useGarage = create<GarageState>((set, get) => ({
  open: false,
  tab: 'customers',
  status: null,
  records: null,
  loading: false,
  loadError: null,
  focus: {},
  history: null,
  results: null,
  pending: null,
  choice: null,
  outcome: null,
  receipt: null,

  show: (tab) => {
    set((s) => ({ open: true, tab: tab ?? s.tab }))
    void get().refresh()
  },
  hide: () => set({ open: false }),
  setTab: (tab) => set({ tab }),
  refresh: async () => {
    set({ loading: true })
    try {
      const status = await garage<Status>('status')
      const records = status.active ? await garage<Records>('records') : null
      set({ status, records, loading: false, loadError: status.error ?? null })
      const h = get().history
      if (h && records) {
        const again = await garage<History>('history', { customerId: h.customer.id }).catch(() => null)
        set({ history: again })
      }
    } catch (err) {
      set({ loading: false, loadError: messageOf(err) })
    }
  },
  setFocus: (focus) => set({ focus }),
  openCustomer: async (id) => {
    try {
      const history = await garage<History>('history', { customerId: id })
      set({ history, focus: { customerId: id }, results: null })
    } catch (err) {
      set({ outcome: { kind: 'error', text: messageOf(err) } })
    }
  },
  closeDetail: () => set({ history: null }),
  setOutcome: (outcome) => set({ outcome }),
  acknowledge: (v) => set((s) => (s.pending ? { pending: { ...s.pending, acknowledged: v } } : {})),
  cancel: () => {
    const p = get().pending
    if (p) void garage('cancel', { planId: p.plan.planId }).catch(() => {})
    set({ pending: null, choice: null, outcome: p ? { kind: 'info', text: 'Cancelled. Nothing was changed.' } : get().outcome })
  },
  setReceipt: (fn) => set((s) => (s.receipt ? { receipt: fn(s.receipt) } : {})),
  clearReceipt: () => set({ receipt: null }),
  clearResults: () => set({ results: null }),
}))

export function messageOf(err: unknown): string {
  if (err instanceof GarageCallError) return err.message
  return (err as Error)?.message ?? 'Something went wrong.'
}

/* ------------------------------------------------------------------ focus */

class NoFocus extends Error {}

/** Swaps "this customer" / "this vehicle" for the record on screen. */
function withFocus(action: Action, focus: Focus): Action {
  const cust = (ref?: CustomerRef): CustomerRef | undefined => {
    if (!ref?.current) return ref
    if (focus.customerId) return { id: focus.customerId }
    if (focus.vehicleId) throw new NoFocus('The vehicle on screen is not linked to a customer. Say which customer.')
    throw new NoFocus('No customer is open on screen. Say which customer, by name or registration.')
  }
  const veh = (ref?: VehicleRef): VehicleRef | undefined => {
    if (!ref?.current) return ref
    if (focus.vehicleId) return { id: focus.vehicleId }
    throw new NoFocus('No vehicle is open on screen. Say which vehicle, by registration.')
  }
  const a = structuredClone(action) as Action & { customer?: CustomerRef; vehicle?: VehicleRef | Record<string, unknown> }
  if ('customer' in a && a.customer) a.customer = cust(a.customer)
  if (a.type === 'update_vehicle' || a.type === 'link_vehicle' || a.type === 'add_purchase' || a.type === 'search_purchases') {
    if (a.vehicle) a.vehicle = veh(a.vehicle as VehicleRef)
  }
  return a as Action
}

/* --------------------------------------------------------------- proposing */

/** What happened, in two forms: a line JARVIS may say, and one the model may read. */
export type Told = { spoken: string; model: string }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** The registration a write would save, if it saves one. */
function registrationOf(a: Action): string {
  if (a.type !== 'add_vehicle' && a.type !== 'add_customer_vehicle') return ''
  const reg = (a.vehicle as { registration?: unknown } | undefined)?.registration
  return typeof reg === 'string' ? reg : ''
}

/**
 * Turns an action into a preview (writes) or a result on screen (reads).
 *
 * @param check - how a registration in it was read (commands.ts). A doubtful
 *   one — corrected to fit the UK format, or spoken and not a standard plate —
 *   cannot be saved until the mechanic ticks that they have checked it.
 * @param readBack - the voice is on this machine, so the plate may be spelled
 *   out loud. With a cloud voice it is only shown.
 */
export async function propose(action: Action, source: Source, check?: PlateCheck, readBack = false): Promise<Told> {
  const g = useGarage.getState()
  useGarage.setState({ open: true, choice: null, outcome: null })
  let resolved: Action
  try {
    resolved = withFocus(action, g.focus)
  } catch (err) {
    const text = (err as Error).message
    useGarage.setState({ outcome: { kind: 'error', text } })
    return { spoken: text, model: `Not done: ${text}` }
  }
  try {
    if (!g.status?.active) await g.refresh()
    let out = await garage<Plan | ReadResult>('preview', { action: resolved, source })
    if (out.kind === 'read') return showRead(out, resolved)
    if (check?.doubtful) {
      const why = check.corrections.length
        ? `changed ${check.corrections.join(', ')} to fit a UK registration`
        : 'not a standard UK registration'
      out = {
        ...out,
        requiresAck: true,
        warnings: [`Check the registration ${check.plate}: it was ${check.spoken ? 'spoken' : 'heard'} and ${why}. If it is wrong, say "No, it's" and the right one, or cancel.`, ...out.warnings],
      }
    }
    if (g.pending) void garage('cancel', { planId: g.pending.plan.planId }).catch(() => {})
    useGarage.setState({ pending: { plan: out, action: resolved, source, acknowledged: false, busy: false }, tab: tabFor(resolved, g.tab) })
    const n = out.changes.length
    if (out.blocked) {
      return {
        spoken: `I can't make that change, sir. The reason is on screen.`,
        model: `Preview shown, but the change is blocked (${out.duplicates.length ? 'a duplicate record exists' : 'it cannot be made safely'}). Nothing was saved. Tell the mechanic the reason is on screen.`,
      }
    }
    const extra = out.requiresAck ? ' It needs a second look first.' : ''
    // A spoken plate is the likeliest thing in the sentence to be misheard, so
    // it is said back, a character at a time, before anything is saved.
    const reg = registrationOf(resolved)
    const plate = reg && (source === 'voice' || check) ? (readBack ? ` I have the registration as ${spellPlate(reg)}.` : ' Check the registration on screen.') : ''
    return {
      spoken: `The change is on screen, sir.${plate} Confirm it to save.${extra}`,
      model: `Preview shown on the Garage Records screen: ${out.title}, ${plural(n, 'record')}${out.requiresAck ? ', with warnings to check' : ''}. Waiting for the mechanic to confirm on screen. Nothing has been saved yet.`,
    }
  } catch (err) {
    return failed(err, resolved, source)
  }
}

function tabFor(a: Action, current: Tab): Tab {
  if (a.type.includes('vehicle')) return 'vehicles'
  if (a.type.includes('purchase')) return current === 'receipt' ? 'receipt' : 'purchases'
  if (a.type === 'undo') return 'activity'
  return 'customers'
}

async function showRead(out: ReadResult, action: Action): Promise<Told> {
  const set = useGarage.setState
  if (out.history) {
    set({ history: out.history, focus: out.focus ?? {}, results: null, tab: 'customers' })
    const h = out.history
    return {
      // No name: with a cloud voice configured, what is spoken leaves the machine.
      spoken: `The customer's history is on screen, sir: ${plural(h.vehicles.length, 'vehicle')} and ${plural(h.purchases.length, 'purchase')}.`,
      model: `The customer's history is on screen: ${plural(h.vehicles.length, 'vehicle')} and ${plural(h.purchases.length, 'purchase')}.`,
    }
  }
  if (out.purchases) {
    set({ results: { title: 'Purchases', purchases: out.purchases }, tab: 'purchases', ...(out.focus ? { focus: out.focus } : {}) })
    if (out.focus?.customerId) await useGarage.getState().openCustomer(out.focus.customerId)
    set({ tab: 'purchases' })
    return {
      spoken: out.purchases.length ? `${plural(out.purchases.length, 'purchase')} on screen, sir.` : 'No purchases found, sir.',
      model: `${plural(out.purchases.length, 'purchase')} shown on screen.`,
    }
  }
  const hits = out.results ?? []
  const tab: Tab = action.type === 'find_vehicle' ? 'vehicles' : 'customers'
  set({ results: { title: action.type === 'find_vehicle' ? 'Matching vehicles' : 'Matching customers', hits }, tab, history: null })
  // One exact hit becomes the record on screen, so "this customer" means it.
  if (hits.length === 1) {
    if (hits[0].type === 'customer') await useGarage.getState().openCustomer(hits[0].id)
    else useGarage.setState({ focus: { vehicleId: hits[0].id, customerId: useGarage.getState().records?.vehicles.find((v) => v.id === hits[0].id)?.customerId || undefined } })
  }
  return {
    spoken: hits.length ? `${plural(hits.length, 'match')} on screen, sir.` : 'Nothing matches, sir.',
    model: `${plural(hits.length, 'matching record')} shown on screen.`,
  }
}

function failed(err: unknown, action: Action, source: Source): Told {
  const info = err instanceof GarageCallError ? err.info : { code: 'io', message: messageOf(err) }
  if (info.code === 'ambiguous' && info.details?.candidates?.length) {
    useGarage.setState({
      choice: { role: info.details.role ?? 'customer', candidates: info.details.candidates, action, source, message: info.message },
    })
    const one = info.details.candidates.length === 1
    return {
      spoken: one ? 'Is this the right one, sir? Choose it on screen.' : `More than one ${info.details.role ?? 'record'} matches, sir. Choose on screen.`,
      model: `Not done: the ${info.details.role ?? 'record'} was not identified exactly. The mechanic is choosing between ${plural(info.details.candidates.length, 'candidate')} on screen. Nothing was saved.`,
    }
  }
  useGarage.setState({ outcome: { kind: 'error', text: info.message } })
  const spoken =
    info.code === 'no_workbook'
      ? 'There is no garage workbook yet, sir. Create one or import one on screen.'
      : info.code === 'not_found'
        ? `I couldn't find that record, sir.`
        : info.code === 'nothing'
          ? 'The record already says that, sir.'
          : info.code === 'offline'
            ? 'Garage records are offline, sir.'
            : 'That request could not be done, sir. The reason is on screen.'
  return { spoken, model: `Not done (${info.code}). The reason is on screen. Nothing was saved.` }
}

/** The mechanic picked one of the candidates: run the same action on that record. */
export async function choose(id: string): Promise<Told> {
  const c = useGarage.getState().choice
  if (!c) return { spoken: '', model: '' }
  const a = structuredClone(c.action) as Action & Record<string, unknown>
  const pick = { id }
  if (c.role === 'customer') {
    // A combined add keeps what was said, so the host can still flag details that differ from the chosen record.
    if (a.type === 'add_customer_vehicle') a.customer = { ...(a.customer as object), ...pick }
    else if ('customer' in a) a.customer = pick
  } else if (a.type === 'add_vehicle') {
    // add_vehicle has no vehicle reference; a vehicle choice never comes from it.
  } else if ('vehicle' in a) a.vehicle = pick
  useGarage.setState({ choice: null })
  return propose(a as Action, c.source)
}

/** Applies the pending plan. Reports exactly what the host says happened. */
export async function commit(): Promise<Told> {
  const s = useGarage.getState()
  const p = s.pending
  if (!p) return { spoken: 'There is nothing waiting to be confirmed, sir.', model: '' }
  if (p.plan.blocked) return { spoken: 'That change is blocked, sir.', model: '' }
  if (p.plan.requiresAck && !p.acknowledged) {
    useGarage.setState({ outcome: { kind: 'error', text: 'Tick the box to say you have checked the warnings, then confirm.' } })
    return { spoken: 'Please check the warnings on screen and tick the box first, sir.', model: '' }
  }
  useGarage.setState({ pending: { ...p, busy: true } })
  try {
    const r = await garage<CommitResult>('commit', { planId: p.plan.planId, acknowledged: p.acknowledged })
    const labels = r.changes.map((c) => c.label).join(', ')
    const what = r.summary ? r.summary.replace(/\.$/, '') : `${r.title}${labels ? ` — ${labels}` : ''}`
    useGarage.setState({
      pending: null,
      outcome: {
        kind: 'ok',
        text: `Saved: ${what}. Backup taken first.${r.reversible ? '' : ' (This one cannot be reversed automatically.)'}`,
        opId: r.opId,
        reversible: r.reversible,
      },
      focus: r.focus ?? useGarage.getState().focus,
    })
    if (p.source === 'receipt') useGarage.setState({ receipt: null })
    await useGarage.getState().refresh()
    if (r.focus?.customerId) await useGarage.getState().openCustomer(r.focus.customerId)
    return { spoken: 'Saved, sir.', model: '' }
  } catch (err) {
    const text = messageOf(err)
    // A preview the workbook has moved on from is gone; anything else can be retried.
    const keep = err instanceof GarageCallError && !['expired', 'changed'].includes(err.info.code)
    useGarage.setState({ pending: keep ? { ...p, busy: false } : null, outcome: { kind: 'error', text: `Not saved: ${text}` } })
    return { spoken: 'It was not saved, sir. The reason is on screen.', model: '' }
  }
}

/** Reverse a confirmed operation: a preview like any other change. */
export function undo(opId: string, source: Source = 'ui'): Promise<Told> {
  return propose({ type: 'undo', opId }, source)
}

/* ---------------------------------------------------------------- commands */

/**
 * A command recognised on this computer (commands.ts). Returns what JARVIS
 * says; nothing here is sent to the model.
 */
export async function runCommand(cmd: GarageCommand, source: Source, uploadReceipt: () => void, { readBack = false } = {}): Promise<string> {
  const g = useGarage.getState()
  switch (cmd.kind) {
    case 'clarify':
      // Nothing is previewed: a plate that could not be read is not guessed at.
      useGarage.setState({ outcome: { kind: 'info', text: cmd.text } })
      return cmd.text
    case 'correct_plate': {
      const p = g.pending
      if (!p || (p.action.type !== 'add_vehicle' && p.action.type !== 'add_customer_vehicle')) {
        return 'There is no registration waiting to be confirmed, sir.'
      }
      // The same change, with the plate as now said; the old preview is cancelled by propose.
      const action = { ...p.action, vehicle: { ...p.action.vehicle, registration: cmd.registration } } as Action
      return (await propose(action, p.source, cmd.check, readBack)).spoken
    }
    case 'confirm':
      // A change is only confirmed by voice while its preview is on screen.
      // Moved away to another area (Home, Library, Settings) or with Garage
      // Records closed, the preview comes back first and nothing is written.
      if (g.pending && !g.open) {
        g.show()
        return 'The change is back on screen, sir. Check it, then say confirm.'
      }
      return (await commit()).spoken
    case 'cancel':
      g.cancel()
      return 'Cancelled, sir. Nothing was changed.'
    case 'open':
      g.show(cmd.tab)
      return 'Garage records, sir.'
    case 'upload_receipt':
      g.show('receipt')
      uploadReceipt()
      return 'Choose the receipt, sir.'
    case 'undo_last': {
      await g.refresh()
      const last = useGarage.getState().records?.operations.find((o) => !o.undone && !o.undoes && o.title !== 'Restore backup')
      if (!last) return 'There is nothing to reverse, sir.'
      return (await undo(last.opId, source)).spoken
    }
    case 'add_uploaded_receipt':
      return previewReceipt(cmd.customer).then((t) => t.spoken)
    case 'action':
      return (await propose(cmd.action, source, cmd.check, readBack)).spoken
  }
}

/* ---------------------------------------------------------- model requests */

type ModelRequest = {
  action?: string
  customer?: CustomerRef & Record<string, unknown>
  vehicle?: VehicleRef & Record<string, unknown>
  values?: Record<string, unknown>
  query?: unknown
}

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined)
const pickFields = (o: Record<string, unknown> | undefined, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, str(o?.[k])]).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>

const CUSTOMER_KEYS = ['name', 'phone', 'email', 'address', 'postcode', 'notes']
const VEHICLE_KEYS = ['registration', 'make', 'model', 'year', 'vin', 'mileage', 'notes']
const PURCHASE_KEYS = ['merchant', 'receiptNumber', 'purchaseDate', 'total', 'vat', 'subtotal', 'notes']

function refOf<T extends CustomerRef | VehicleRef>(r: Record<string, unknown> | undefined, keys: string[]): T | undefined {
  if (!r || typeof r !== 'object') return undefined
  if (r.current === true) return { current: true } as T
  const out = pickFields(r, keys)
  return Object.keys(out).length ? (out as unknown as T) : undefined
}

/**
 * A proposal from the model (bridge/garage.mjs). Untrusted: every field is
 * picked out by name, typed, and then parsed strictly again by the host.
 */
export async function proposeFromModel(raw: unknown): Promise<string> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as ModelRequest
  const values = r.values && typeof r.values === 'object' ? r.values : {}
  const customer = refOf<CustomerRef>(r.customer, ['name', 'phone', 'email', 'registration'])
  const vehicle = refOf<VehicleRef>(r.vehicle, ['registration', 'make', 'model', 'year'])
  const query = str(r.query)
  let action: Action | null = null
  switch (r.action) {
    case 'add_customer': {
      const fields = { ...pickFields(r.customer, CUSTOMER_KEYS), ...pickFields(values, CUSTOMER_KEYS) }
      if (fields.name) action = { type: 'add_customer', customer: { ...fields, name: fields.name } }
      break
    }
    case 'find_customer':
      if (query || customer?.name) action = { type: 'find_customer', query: query ?? customer!.name! }
      break
    case 'update_customer':
      if (customer) action = { type: 'update_customer', customer, changes: pickFields(values, CUSTOMER_KEYS) }
      break
    case 'add_vehicle':
      action = { type: 'add_vehicle', ...(customer ? { customer } : {}), vehicle: { ...pickFields(r.vehicle, VEHICLE_KEYS), ...pickFields(values, VEHICLE_KEYS) } }
      break
    case 'add_customer_vehicle': {
      // Both records have notes; loose `values` notes belong to neither for certain.
      const shared = (keys: string[]) => keys.filter((k) => k !== 'notes')
      const fields = { ...pickFields(r.customer, CUSTOMER_KEYS), ...pickFields(values, shared(CUSTOMER_KEYS)) }
      const car = { ...pickFields(r.vehicle, VEHICLE_KEYS), ...pickFields(values, shared(VEHICLE_KEYS)) }
      if (fields.name && car.registration) action = { type: 'add_customer_vehicle', customer: fields, vehicle: car }
      break
    }
    case 'find_vehicle':
      if (query || vehicle?.registration) action = { type: 'find_vehicle', query: query ?? vehicle!.registration! }
      break
    case 'update_vehicle':
      if (vehicle) action = { type: 'update_vehicle', vehicle, changes: pickFields(values, VEHICLE_KEYS) }
      break
    case 'link_vehicle':
      if (vehicle && customer) action = { type: 'link_vehicle', vehicle, customer }
      break
    case 'add_purchase':
      if (customer) action = { type: 'add_purchase', customer, ...(vehicle ? { vehicle } : {}), purchase: pickFields(values, PURCHASE_KEYS) }
      break
    case 'search_purchases':
      action = { type: 'search_purchases', ...(customer ? { customer } : {}), ...(vehicle ? { vehicle } : {}), ...(query ? { query } : {}) }
      break
    case 'show_history':
      if (customer) action = { type: 'show_history', customer }
      break
    case 'add_uploaded_receipt':
      return (await previewReceipt(customer)).model
  }
  if (!action) return 'Not done: the request was missing what it needs (for example, which customer). Ask the mechanic for it. Nothing was saved.'
  return (await propose(action, 'ai')).model
}

/* ----------------------------------------------------------------- receipts */

const fromField = (f?: Field<string>) => f?.value ?? ''
const fromMoney = (f?: Field<number>) => (f ? (f.value / 100).toFixed(2) : '')
const penceText = (p: number | null) => (p === null ? '' : (p / 100).toFixed(2))
const ukDate = (iso: string) => (iso ? iso.split('-').reverse().join('/') : '')
const stateOf = (f?: { status: 'confirmed' | 'uncertain' }): FieldState => (f ? f.status : 'missing')

export function blankReview(fileName: string): ReceiptReview {
  return {
    phase: 'reading',
    fileName,
    progress: 'Reading…',
    error: null,
    staged: null,
    extraction: null,
    text: '',
    form: { merchant: '', receiptNumber: '', purchaseDate: '', subtotal: '', vat: '', total: '', registration: '', customerRef: '', notes: '', items: [] },
    status: {},
    customerId: '',
    vehicleId: '',
    match: '',
    checked: false,
  }
}

/** Fills the review form from what was extracted, and matches the customer and vehicle where it can be sure. */
export function reviewFrom(base: ReceiptReview, extraction: Extraction, text: string, records: Records | null): ReceiptReview {
  const x = extraction
  const review: ReceiptReview = {
    ...base,
    phase: 'review',
    extraction: x,
    text,
    form: {
      merchant: fromField(x.merchant),
      receiptNumber: fromField(x.receiptNumber),
      purchaseDate: ukDate(fromField(x.purchaseDate)),
      subtotal: fromMoney(x.subtotal),
      vat: fromMoney(x.vat),
      total: fromMoney(x.total),
      registration: fromField(x.registration),
      customerRef: fromField(x.customerRef),
      notes: '',
      items: x.items.map((i) => ({
        description: i.description,
        quantity: i.quantity === null ? '' : String(i.quantity),
        unitPrice: penceText(i.unitPrice),
        lineTotal: penceText(i.lineTotal),
        status: i.status,
      })),
    },
    status: {
      merchant: stateOf(x.merchant),
      receiptNumber: stateOf(x.receiptNumber),
      purchaseDate: stateOf(x.purchaseDate),
      subtotal: stateOf(x.subtotal),
      vat: stateOf(x.vat),
      total: stateOf(x.total),
      registration: stateOf(x.registration),
      customerRef: stateOf(x.customerRef),
    },
  }
  return { ...review, ...matchReceipt(review.form, records) }
}

const regKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
const nameKey = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()

/**
 * The customer and vehicle, only when the receipt identifies exactly one.
 * Otherwise both stay empty and the mechanic chooses.
 */
export function matchReceipt(form: ReceiptForm, records: Records | null): Pick<ReceiptReview, 'customerId' | 'vehicleId' | 'match'> {
  if (!records) return { customerId: '', vehicleId: '', match: '' }
  const vehicles = records.vehicles.filter((v) => v.status !== 'Voided')
  const customers = records.customers.filter((c) => c.status !== 'Voided')
  if (form.registration) {
    const hits = vehicles.filter((v) => v.registration && regKey(v.registration) === regKey(form.registration))
    if (hits.length === 1 && hits[0].customerId) {
      return { customerId: hits[0].customerId, vehicleId: hits[0].id, match: `Matched by the registration on the receipt (${hits[0].registration}).` }
    }
    if (hits.length === 1) return { customerId: '', vehicleId: hits[0].id, match: 'The vehicle was matched by registration, but it has no customer linked. Choose the customer.' }
  }
  if (form.customerRef) {
    const hits = customers.filter((c) => nameKey(c.name) === nameKey(form.customerRef) || c.id === form.customerRef.toUpperCase())
    if (hits.length === 1) return { customerId: hits[0].id, vehicleId: '', match: 'Customer matched by the name on the receipt. Choose the vehicle if it was for one.' }
    if (hits.length > 1) return { customerId: '', vehicleId: '', match: 'More than one customer has that name. Choose the right one.' }
  }
  return { customerId: '', vehicleId: '', match: 'The receipt does not identify the customer. Choose them below.' }
}

/** The purchase action the review form describes. */
export function receiptAction(r: ReceiptReview): Action {
  const f = r.form
  const items = f.items
    .filter((i) => i.description.trim())
    .map((i) => ({
      description: i.description,
      ...(i.quantity ? { quantity: Number(i.quantity) } : {}),
      ...(i.unitPrice ? { unitPrice: i.unitPrice } : {}),
      ...(i.lineTotal ? { lineTotal: i.lineTotal } : {}),
    }))
  return {
    type: 'add_purchase',
    customer: { id: r.customerId },
    ...(r.vehicleId ? { vehicle: { id: r.vehicleId } } : {}),
    purchase: {
      ...(f.merchant ? { merchant: f.merchant } : {}),
      ...(f.receiptNumber ? { receiptNumber: f.receiptNumber } : {}),
      ...(f.purchaseDate ? { purchaseDate: f.purchaseDate } : {}),
      ...(items.length ? { items } : {}),
      ...(f.subtotal ? { subtotal: f.subtotal } : {}),
      ...(f.vat ? { vat: f.vat } : {}),
      ...(f.total ? { total: f.total } : {}),
      ...(f.notes ? { notes: f.notes } : {}),
    },
    ...(r.staged ? { receipt: { uploadId: r.staged.uploadId } } : {}),
  }
}

/** What still stops the receipt being previewed, or null. */
export function receiptBlocker(r: ReceiptReview): string | null {
  if (r.phase !== 'review') return 'The receipt is still being read.'
  if (!r.staged) return 'The receipt file was not stored. Upload it again.'
  if (!r.customerId) return 'Choose the customer this purchase belongs to.'
  if (!r.form.purchaseDate) return 'Enter the purchase date.'
  if (!r.form.total) return 'Enter the total.'
  const uncertain = Object.values(r.status).includes('uncertain') || r.form.items.some((i) => i.status === 'uncertain')
  if (uncertain && !r.checked) return 'Tick the box to say you have checked the values marked uncertain against the receipt.'
  return null
}

/**
 * "Add this uploaded receipt to the customer's records": the open review
 * becomes a purchase preview. A customer named in the command is resolved by
 * the record host like any other reference — one exact match, or the
 * mechanic chooses, or it is not found — and never falls back to whoever was
 * chosen in the review before. Without one, the review's choice stands.
 */
export async function previewReceipt(customer?: CustomerRef): Promise<Told> {
  const g = useGarage.getState()
  const r = g.receipt
  if (!r) {
    g.show('receipt')
    return { spoken: 'Upload the receipt first, sir.', model: 'Not done: no receipt has been uploaded. Ask the mechanic to upload it on the Garage Records screen.' }
  }
  let named: CustomerRef | null = null
  if (customer?.current) {
    const id = g.focus.customerId
    if (!id) {
      useGarage.setState({ tab: 'receipt', open: true, outcome: { kind: 'error', text: 'No customer is open. Choose the customer for this receipt.' } })
      return { spoken: 'No customer is open, sir. Choose one for the receipt on screen.', model: 'Not done: no customer is open on screen. Nothing was saved.' }
    }
    if (id !== r.customerId) g.setReceipt((x) => ({ ...x, customerId: id, vehicleId: x.vehicleId && g.records?.vehicles.find((v) => v.id === x.vehicleId)?.customerId === id ? x.vehicleId : '', match: 'Customer chosen by your command.' }))
  } else if (customer && (customer.id || customer.name || customer.phone || customer.email || customer.registration)) {
    named = { ...customer }
  }
  useGarage.setState({ tab: 'receipt', open: true })
  const now = useGarage.getState().receipt!
  // With a customer named, "choose the customer" is answered by the name.
  const blocker = receiptBlocker(named ? { ...now, customerId: now.customerId || 'named' } : now)
  if (blocker) {
    useGarage.setState({ outcome: { kind: 'error', text: blocker } })
    return { spoken: `${blocker.replace(/\.$/, '')}, sir.`, model: `Not done yet: ${blocker} The mechanic does this on screen.` }
  }
  const action = receiptAction(now)
  return propose(named ? ({ ...action, customer: named } as Action) : action, 'receipt')
}

export { penceText, ukDate }
