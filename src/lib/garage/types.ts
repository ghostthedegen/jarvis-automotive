/**
 * What the record host (garage/) hands back, as the interface sees it. The
 * host is the authority on every one of these; this file only describes them.
 * Money is integer pence, dates are YYYY-MM-DD, timestamps are ISO UTC.
 */

export type RecordType = 'customer' | 'vehicle' | 'purchase'

type Audit = { status: 'Active' | 'Voided' | string; crmId: string; createdAt: string; updatedAt: string; version: number | null }

export type Customer = Audit & {
  id: string
  name: string
  phone: string
  email: string
  address: string
  postcode: string
  notes: string
}

export type Vehicle = Audit & {
  id: string
  customerId: string
  registration: string
  make: string
  model: string
  year: number | null
  vin: string
  mileage: number | null
  mileageDate: string
  notes: string
}

export type Purchase = Audit & {
  id: string
  customerId: string
  vehicleId: string
  purchaseDate: string
  merchant: string
  receiptNumber: string
  items: string
  subtotal: number | null
  vat: number | null
  total: number | null
  receiptRef: string
  source: string
  notes: string
}

export type ActivityEntry = {
  id: string
  at: string
  opId: string
  operation: string
  recordType: string
  recordId: string
  summary: string
  changes: string
  source: string
}

export type WorkbookSummary = {
  id: string
  name: string
  createdAt: string
  importedFrom: string | null
  writable: boolean
  blockers: string[]
  problems: string[]
  warnings: string[]
  issues: { sheet: string; row: number; message: string }[]
  issueCount: number
  counts: Record<RecordType | 'activity', number>
}

export type Status = {
  active: WorkbookSummary | null
  workbooks: { id: string; name: string; createdAt: string; importedFrom: string | null }[]
  error?: string
}

export type Operation = { opId: string; at: string; title: string; undoes: string | null; undone: boolean; labels: string[] }

export type Records = {
  workbook: WorkbookSummary
  customers: Customer[]
  vehicles: Vehicle[]
  purchases: Purchase[]
  activity: ActivityEntry[]
  operations: Operation[]
  /** Journal lines that could not be read and were skipped. */
  journalDamaged?: number
}

export type Duplicate = { strength: 'exact' | 'likely'; type: RecordType; id: string; label: string; reason: string }

export type ChangeRow = { field: string; label: string; before: string; after: string }

export type Change = { op: 'insert' | 'update'; type: RecordType; id: string; label: string; rows: ChangeRow[] }

export type Focus = { customerId?: string; vehicleId?: string }

export type Plan = {
  planId: string
  kind: 'write'
  title: string
  warnings: string[]
  duplicates: Duplicate[]
  blocked: string | null
  requiresAck: boolean
  undoes: string | null
  focus: Focus | null
  changes: Change[]
  expiresInMs: number
}

export type SearchHit = { type: RecordType; id: string; label: string; why: string }

export type History = { customer: Customer; vehicles: Vehicle[]; purchases: Purchase[]; activity: ActivityEntry[]; spent: number }

export type ReadResult = {
  kind: 'read'
  title: string
  results?: SearchHit[]
  purchases?: Purchase[]
  history?: History
  focus?: Focus
}

export type Candidate = { id: string; label: string; detail: string }

export type GarageErrorInfo = {
  code: string
  message: string
  details?: { role?: 'customer' | 'vehicle'; candidates?: Candidate[]; field?: string }
}

export type CommitResult = {
  ok: true
  opId: string
  title: string
  /** What was saved, in a sentence, when the host has one (combined adds). */
  summary: string | null
  changes: { op: string; type: RecordType; id: string; label: string }[]
  focus: Focus | null
  backup: string
  reversible: boolean
}

export type Staged = { uploadId: string; sha256: string; kind: 'pdf' | 'jpeg' | 'png' | 'webp'; duplicateOf: { id: string; label: string } | null }

/** The structured actions (garage/actions.mjs). Loose here: the host parses them strictly. */
export type CustomerRef = { id?: string; name?: string; phone?: string; email?: string; registration?: string; current?: boolean }
export type VehicleRef = { id?: string; registration?: string; vin?: string; make?: string; model?: string; year?: string | number; customer?: CustomerRef; current?: boolean }

export type Action =
  | { type: 'add_customer'; customer: { name: string; phone?: string; email?: string; address?: string; postcode?: string; notes?: string } }
  | { type: 'find_customer'; query: string }
  | { type: 'update_customer'; customer: CustomerRef; changes: Record<string, string> }
  | { type: 'add_vehicle'; customer?: CustomerRef; vehicle: Record<string, string | number> }
  | {
      type: 'add_customer_vehicle'
      /** `id` only once the mechanic has chosen an existing customer. */
      customer: { id?: string; name?: string; phone?: string; email?: string; address?: string; postcode?: string; notes?: string }
      vehicle: Record<string, string | number>
    }
  | { type: 'find_vehicle'; query: string }
  | { type: 'update_vehicle'; vehicle: VehicleRef; changes: Record<string, string | number> }
  | { type: 'link_vehicle'; vehicle: VehicleRef; customer: CustomerRef }
  | {
      type: 'add_purchase'
      customer: CustomerRef
      vehicle?: VehicleRef
      purchase: {
        merchant?: string
        receiptNumber?: string
        purchaseDate?: string
        items?: { description: string; quantity?: number; unitPrice?: string; lineTotal?: string }[]
        subtotal?: string
        vat?: string
        total?: string
        notes?: string
      }
      receipt?: { uploadId: string }
    }
  | { type: 'search_purchases'; customer?: CustomerRef; vehicle?: VehicleRef; query?: string; from?: string; to?: string }
  | { type: 'show_history'; customer: CustomerRef }
  | { type: 'undo'; opId: string }

export type Source = 'chat' | 'voice' | 'ui' | 'receipt' | 'ai'
