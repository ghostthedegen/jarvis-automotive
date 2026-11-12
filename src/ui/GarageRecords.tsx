import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useDraft } from '../lib/drafts'
import { useStore } from '../store'
import { useScan } from '../scanStore'
import {
  blankReview,
  choose,
  commit,
  matchReceipt,
  messageOf,
  previewReceipt,
  propose,
  receiptBlocker,
  reviewFrom,
  undo,
  useGarage,
  type ReceiptForm,
  type ReceiptReview,
  type Tab,
} from '../garageStore'
import { exportWorkbook, garage, openReceipt } from '../lib/garage/client'
import { matchGarageCommand } from '../lib/garage/commands'
import type { Customer, Plan, Purchase, Records, Staged, Status, Vehicle } from '../lib/garage/types'
import { Icon } from './Shell'

/**
 * Garage Records: customers, their vehicles and what they bought, kept in an
 * Excel workbook on this computer.
 *
 * Sits where the diagnostics workspace sits, and never at the same time. The
 * mechanic mostly drives it by talking — "add a 2018 Ford Focus to James
 * Wilson's vehicles" — and this is where every such request lands as a
 * preview: exactly what will change, anything that looks like a duplicate,
 * and a Confirm button. Nothing is written until that is pressed (or "confirm"
 * is said while the preview is showing).
 *
 * Everything here is text rendered by React: record values, receipt text and
 * file names are never inserted as markup.
 */

const inputs: { workbook: HTMLInputElement | null; receipt: HTMLInputElement | null } = { workbook: null, receipt: null }

export const pickWorkbookFile = () => {
  useGarage.getState().show()
  inputs.workbook?.click()
}
export const pickReceiptFile = () => {
  useGarage.getState().show('receipt')
  inputs.receipt?.click()
}

// For the desktop self-test (desktop/lib/selftest.cjs), like __jarvisStt: the
// command parser and the receipt reader, run inside the real app.
;(window as unknown as Record<string, unknown>).__jarvisGarage = {
  match: matchGarageCommand,
  extract: async (blob: Blob) => (await import('../lib/garage/extract')).extractReceipt(blob),
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'customers', label: 'Customers' },
  { id: 'vehicles', label: 'Vehicles' },
  { id: 'purchases', label: 'Purchases' },
  { id: 'receipt', label: 'Upload Receipt' },
  { id: 'activity', label: 'Activity History' },
]

const money = (p: number | null | undefined) =>
  p === null || p === undefined ? '' : `£${(p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const day = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '')
const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}
const live = <T extends { status: string }>(list: T[]) => list.filter((r) => r.status !== 'Voided')

/* ------------------------------------------------------------- file flows */

async function importExcel(file: File) {
  const g = useGarage.getState()
  g.setOutcome({ kind: 'info', text: `Checking ${file.name}…` })
  if (!/\.xlsx$/i.test(file.name)) {
    g.setOutcome({ kind: 'error', text: 'Only Excel workbooks (.xlsx) can be imported. Save it as .xlsx in Excel first.' })
    return
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const st = await garage<Status>('importWorkbook', { name: file.name, bytes })
    const a = st.active!
    const parts = [`Imported a copy of ${file.name}: ${a.counts.customer} customers, ${a.counts.vehicle} vehicles, ${a.counts.purchase} purchases.`]
    if (!a.writable) parts.push(`It is read-only to JARVIS because it contains ${a.blockers.join(', ')}.`)
    if (a.issueCount) parts.push(`${a.issueCount} row${a.issueCount === 1 ? ' needs' : 's need'} attention — see below.`)
    parts.push('Your original file has not been changed.')
    useGarage.setState({ outcome: { kind: a.writable ? 'ok' : 'info', text: parts.join(' ') }, history: null, results: null, focus: {} })
    await g.refresh()
  } catch (err) {
    g.setOutcome({ kind: 'error', text: messageOf(err) })
  }
}

async function startReceipt(file: File) {
  const g = useGarage.getState()
  g.show('receipt')
  useGarage.setState({ receipt: blankReview(file.name), outcome: null })
  const set = (fn: (r: ReceiptReview) => ReceiptReview) => useGarage.getState().setReceipt(fn)
  try {
    const { extractReceipt, sniff, MAX_RECEIPT_BYTES } = await import('../lib/garage/extract')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.length > MAX_RECEIPT_BYTES) throw new Error('The receipt is larger than 15 MB.')
    if (!sniff(bytes)) throw new Error('Receipts must be a PDF, JPEG, PNG or WebP file.')
    // Stored (in memory, on the host) while it is read, so the file the
    // purchase is linked to is exactly the one that was read.
    const staged = garage<Staged>('stageReceipt', { name: file.name, bytes })
    const read = extractReceipt(new Blob([bytes as BlobPart]), (progress) => set((r) => ({ ...r, progress })))
    const [s, x] = await Promise.all([staged, read])
    if (!useGarage.getState().records) await useGarage.getState().refresh()
    set((r) => ({ ...reviewFrom(r, x.extraction, x.text, useGarage.getState().records), staged: s }))
  } catch (err) {
    set((r) => ({ ...r, phase: 'error', error: messageOf(err) }))
  }
}

/* ------------------------------------------------------------ small parts */

function Badge({ state }: { state?: string }) {
  if (!state) return null
  const text = { confirmed: 'Confirmed', uncertain: 'Uncertain', missing: 'Not found', edited: 'Edited' }[state] ?? state
  return <span className={`gr-badge gr-${state}`}>{text}</span>
}

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="sw-sec">
      <div className="sw-sec-head">
        <h3>{title}</h3>
        {right}
      </div>
      {children}
    </section>
  )
}

/* ---------------------------------------------------------------- preview */

function PreviewCard({ plan, acknowledged, busy }: { plan: Plan; acknowledged: boolean; busy: boolean }) {
  const ack = useGarage((s) => s.acknowledge)
  const cancel = useGarage((s) => s.cancel)
  const exact = plan.duplicates.filter((d) => d.strength === 'exact')
  const likely = plan.duplicates.filter((d) => d.strength === 'likely')
  return (
    <div className={`gr-preview ${plan.blocked ? 'gr-blocked' : ''}`} role="region" aria-label="Change preview">
      <div className="gr-preview-head">
        <strong>Preview · {plan.title}</strong>
        <span className="sw-dim">Nothing has been saved yet.</span>
      </div>
      {plan.changes.map((c) => (
        <div key={c.id} className="gr-change">
          <div className="gr-change-head">
            <span className="sw-tag">{c.op === 'insert' ? 'New' : 'Change'}</span> {c.label}
            <span className="sw-src">{c.id}</span>
          </div>
          <table className="sw-table gr-diff">
            <tbody>
              {c.rows.map((r) => (
                <tr key={r.field}>
                  <th scope="row">{r.label}</th>
                  {c.op === 'update' && <td className="gr-before">{r.before || <span className="sw-missing">blank</span>}</td>}
                  <td className="gr-after">{r.after || <span className="sw-missing">blank</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {exact.length > 0 && (
        <div className="sw-err gr-inline">
          <span>
            Already recorded:{' '}
            {exact.map((d) => `${d.label}${d.id ? ` (${d.id})` : ''} — ${d.reason}`).join('; ')}
          </span>
        </div>
      )}
      {likely.length > 0 && (
        <div className="sw-warn gr-inline">
          Possible duplicate: {likely.map((d) => `${d.label} (${d.id}) — ${d.reason}`).join('; ')}
        </div>
      )}
      {plan.warnings.length > 0 && (
        <div className="sw-warn gr-inline">
          <ul>
            {plan.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.blocked ? (
        <p className="sw-err gr-inline" role="alert">
          {plan.blocked}
        </p>
      ) : (
        plan.requiresAck && (
          <label className="gr-ack">
            <input type="checkbox" checked={acknowledged} onChange={(e) => ack(e.target.checked)} /> I have checked the warnings above and want to
            save this anyway.
          </label>
        )
      )}
      <div className="sw-acts">
        {!plan.blocked && (
          <button type="button" className="sw-btn sw-primary" disabled={busy || (plan.requiresAck && !acknowledged)} onClick={() => void commit()}>
            {busy ? 'Saving…' : 'Confirm and save'}
          </button>
        )}
        <button type="button" className="sw-btn" onClick={cancel} disabled={busy}>
          {plan.blocked ? 'Close' : 'Cancel'}
        </button>
        {!plan.blocked && <span className="sw-dim">Or say “confirm”.</span>}
      </div>
    </div>
  )
}

function ChoiceCard() {
  const choice = useGarage((s) => s.choice)
  if (!choice) return null
  return (
    <div className="gr-preview" role="region" aria-label="Choose a record">
      <div className="gr-preview-head">
        <strong>Which {choice.role}?</strong>
        <span className="sw-dim">{choice.message} JARVIS will not pick one for you.</span>
      </div>
      <ul className="sw-list">
        {choice.candidates.map((c) => (
          <li key={c.id}>
            <button type="button" className="sw-btn gr-pick" onClick={() => void choose(c.id)}>
              <strong>{c.label}</strong> <span className="sw-dim">{c.detail}</span> <span className="sw-src">{c.id}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="ax-link" onClick={() => useGarage.setState({ choice: null })}>
        None of these
      </button>
    </div>
  )
}

/* --------------------------------------------------------------- workbook */

function NoWorkbook({ status }: { status: Status | null }) {
  const [name, setName] = useState('Garage Records')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    try {
      await garage('createWorkbook', { name })
      useGarage.setState({ outcome: { kind: 'ok', text: `Created a new workbook, “${name}”, with Customers, Vehicles, Purchases and Activity Log sheets.` } })
      await useGarage.getState().refresh()
    } catch (err) {
      useGarage.getState().setOutcome({ kind: 'error', text: messageOf(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sw-drop">
      <Icon name="db" size={34} />
      <p>No garage workbook is open.</p>
      <div className="sw-form">
        <input className="sw-in" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Workbook name" />
        <button type="button" className="sw-btn sw-primary" onClick={() => void create()} disabled={busy}>
          New workbook
        </button>
        <button type="button" className="sw-btn" onClick={() => inputs.workbook?.click()}>
          Import Excel
        </button>
      </div>
      {!!status?.workbooks.length && (
        <div className="sw-form">
          {status.workbooks.map((w) => (
            <button key={w.id} type="button" className="ax-link" onClick={() => void garage('selectWorkbook', { id: w.id }).then(() => useGarage.getState().refresh())}>
              Open {w.name}
            </button>
          ))}
        </div>
      )}
      <span className="sw-dim">
        Workbooks are kept on this computer in JARVIS's own folder. Importing copies your file in; the original is never changed.
      </span>
      {status?.error && <span className="sw-err">{status.error}</span>}
    </div>
  )
}

function WorkbookNotes({ records }: { records: Records }) {
  const w = records.workbook
  if (w.writable && !w.issueCount && !w.warnings.length) return null
  return (
    <div className="sw-warn">
      {!w.writable && (
        <p className="gr-p">
          <strong>Read-only.</strong> This workbook contains {[...w.blockers, ...w.problems].join(', ')}, which would be lost if JARVIS saved it. You
          can view and search it; changes are refused. Remove those from a copy in Excel and import that to edit here.
        </p>
      )}
      {w.warnings.map((x) => (
        <p key={x} className="gr-p">
          {x}
        </p>
      ))}
      {w.issueCount > 0 && (
        <>
          <p className="gr-p">
            {w.issueCount} row{w.issueCount === 1 ? '' : 's'} could not be fully read and will not be changed by JARVIS:
          </p>
          <ul>
            {w.issues.slice(0, 8).map((i) => (
              <li key={`${i.sheet}${i.row}${i.message}`}>
                {i.sheet} row {i.row}: {i.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/* -------------------------------------------------------------- customers */

function CustomerDetail({ records }: { records: Records }) {
  const h = useGarage((s) => s.history)
  const close = useGarage((s) => s.closeDetail)
  if (!h) return null
  const c = h.customer
  return (
    <div className="gr-detail">
      <div className="sw-sec-head">
        <h3>
          {c.name} <span className="sw-src">{c.id}</span>
        </h3>
        <button type="button" className="ax-link" onClick={close}>
          Back to all customers
        </button>
      </div>
      <dl className="sw-kv">
        {(
          [
            ['Phone', c.phone],
            ['Email', c.email],
            ['Address', c.address],
            ['Postcode', c.postcode],
            ['Notes', c.notes],
            ['Total spent', money(h.spent)],
          ] as const
        ).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v || <span className="sw-missing">—</span>}</dd>
          </div>
        ))}
      </dl>
      <Section title={`Vehicles · ${h.vehicles.length}`}>
        <VehicleTable vehicles={h.vehicles} records={records} />
      </Section>
      <Section title={`Purchases · ${h.purchases.length}`}>
        <PurchaseTable purchases={h.purchases} records={records} />
      </Section>
    </div>
  )
}

/**
 * A new customer, with their vehicle if there is one: one preview and one
 * confirmation for both. The draft survives switching tabs or areas.
 */
function AddCustomer() {
  const [f, setF, clearF] = useDraft('garage.addCustomer', { name: '', phone: '', email: '', postcode: '', registration: '', make: '', model: '' })
  const [open, setOpen, clearOpen] = useDraft('garage.addCustomer.open', false)
  if (!open) {
    return (
      <button type="button" className="sw-btn" onClick={() => setOpen(true)}>
        Add customer
      </button>
    )
  }
  const field = (k: keyof typeof f, label: string, type = 'text') => (
    <input className="sw-in" type={type} placeholder={label} aria-label={label} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
  )
  const done = () => {
    clearF()
    clearOpen()
  }
  const withVehicle = !!(f.registration.trim() || f.make.trim() || f.model.trim())
  return (
    <form
      className="sw-form gr-add"
      onSubmit={(e) => {
        e.preventDefault()
        const pick = (keys: (keyof typeof f)[]) => Object.fromEntries(keys.map((k) => [k, f[k].trim()]).filter(([, v]) => v))
        const customer = pick(['name', 'phone', 'email', 'postcode']) as { name: string }
        const vehicle = pick(['registration', 'make', 'model'])
        // The preview is shown before anything is written; the draft is only
        // let go once it is.
        void propose(withVehicle ? { type: 'add_customer_vehicle', customer, vehicle } : { type: 'add_customer', customer }, 'ui').then(() => {
          if (useGarage.getState().pending) done()
        })
      }}
    >
      <fieldset className="gr-fields">
        <legend>Customer</legend>
        {field('name', 'Name')}
        {field('phone', 'Phone', 'tel')}
        {field('email', 'Email', 'email')}
        {field('postcode', 'Postcode')}
      </fieldset>
      <fieldset className="gr-fields">
        <legend>Vehicle (optional)</legend>
        {field('registration', 'Registration')}
        {field('make', 'Make')}
        {field('model', 'Model')}
      </fieldset>
      <div className="sw-acts">
        <button type="submit" className="sw-btn sw-primary" disabled={!f.name.trim()}>
          {withVehicle ? 'Preview customer and vehicle' : 'Preview'}
        </button>
        <button type="button" className="ax-link" onClick={done}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function Customers({ records, filter }: { records: Records; filter: string }) {
  const history = useGarage((s) => s.history)
  const results = useGarage((s) => s.results)
  const openCustomer = useGarage((s) => s.openCustomer)
  if (history) return <CustomerDetail records={records} />
  const hitIds = results?.hits ? new Set(results.hits.filter((h) => h.type === 'customer').map((h) => h.id)) : null
  const q = filter.trim().toLowerCase()
  const list = live(records.customers).filter(
    (c) => (!hitIds || hitIds.has(c.id)) && (!q || `${c.name} ${c.phone} ${c.email} ${c.postcode} ${c.id}`.toLowerCase().includes(q)),
  )
  const cars = (id: string) => live(records.vehicles).filter((v) => v.customerId === id)
  return (
    <Section
      title={hitIds ? `${results?.title} · ${list.length}` : `Customers · ${list.length}`}
      right={
        <span className="sw-acts">
          {hitIds && (
            <button type="button" className="ax-link" onClick={() => useGarage.getState().clearResults()}>
              Show all
            </button>
          )}
          <AddCustomer />
        </span>
      }
    >
      {list.length ? (
        <div className="sw-table-wrap">
          <table className="sw-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Vehicles</th>
              </tr>
            </thead>
            <tbody>
              {list.map((c: Customer) => (
                <tr key={c.id} className="gr-row" onClick={() => void openCustomer(c.id)}>
                  <td>
                    <button type="button" className="sw-case">
                      {c.name}
                    </button>
                    {c.postcode && <span className="sw-dim gr-sub"> · {c.postcode}</span>}
                  </td>
                  <td className="sw-num">{c.phone}</td>
                  <td>{cars(c.id).map((v) => v.registration || `${v.make} ${v.model}`).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sw-dim">{q || hitIds ? 'No customers match.' : 'No customers yet. Say “add a new customer called …”, or use Add customer.'}</p>
      )}
    </Section>
  )
}

/* --------------------------------------------------------------- vehicles */

function VehicleTable({ vehicles, records }: { vehicles: Vehicle[]; records: Records }) {
  const setFocus = useGarage((s) => s.setFocus)
  const focus = useGarage((s) => s.focus)
  if (!vehicles.length) return <p className="sw-dim">No vehicles.</p>
  const owner = (id: string) => records.customers.find((c) => c.id === id)?.name ?? ''
  return (
    <div className="sw-table-wrap">
      <table className="sw-table">
        <thead>
          <tr>
            <th>Registration</th>
            <th>Vehicle</th>
            <th>Mileage</th>
            <th>Owner</th>
            <th>VIN</th>
            <th>ID</th>
          </tr>
        </thead>
        <tbody>
          {vehicles.map((v) => (
            <tr
              key={v.id}
              className={`gr-row ${focus.vehicleId === v.id ? 'gr-on' : ''}`}
              onClick={() => setFocus({ vehicleId: v.id, customerId: v.customerId || undefined })}
              title="Select: “this vehicle” will mean this one"
            >
              <td className="sw-code">{v.registration || <span className="sw-missing">none</span>}</td>
              <td>{[v.year, v.make, v.model].filter(Boolean).join(' ')}</td>
              <td className="sw-num">
                {v.mileage !== null ? `${v.mileage.toLocaleString('en-GB')}` : ''}
                {v.mileageDate && <span className="sw-dim"> · {day(v.mileageDate)}</span>}
              </td>
              <td>{owner(v.customerId) || <span className="sw-missing">not linked</span>}</td>
              <td className="sw-src">{v.vin}</td>
              <td className="sw-src">{v.id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AddVehicle({ records }: { records: Records }) {
  const [f, setF, clearF] = useDraft('garage.addVehicle', { registration: '', make: '', model: '', year: '', mileage: '', customerId: '' })
  const [open, setOpen, clearOpen] = useDraft('garage.addVehicle.open', false)
  const done = () => {
    clearF()
    clearOpen()
  }
  if (!open) {
    return (
      <button type="button" className="sw-btn" onClick={() => setOpen(true)}>
        Add vehicle
      </button>
    )
  }
  const field = (k: keyof typeof f, label: string) => (
    <input className="sw-in" placeholder={label} aria-label={label} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
  )
  return (
    <form
      className="sw-form"
      onSubmit={(e) => {
        e.preventDefault()
        const { customerId, ...rest } = f
        const vehicle = Object.fromEntries(Object.entries(rest).filter(([, v]) => v.trim()))
        void propose({ type: 'add_vehicle', ...(customerId ? { customer: { id: customerId } } : {}), vehicle }, 'ui').then(() => {
          if (useGarage.getState().pending) done()
        })
      }}
    >
      {field('registration', 'Registration')}
      {field('make', 'Make')}
      {field('model', 'Model')}
      {field('year', 'Year')}
      {field('mileage', 'Mileage')}
      <select className="sw-in sw-sel" aria-label="Owner" value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })}>
        <option value="">No owner yet</option>
        {live(records.customers).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.id})
          </option>
        ))}
      </select>
      <button type="submit" className="sw-btn sw-primary">
        Preview
      </button>
      <button type="button" className="ax-link" onClick={done}>
        Cancel
      </button>
    </form>
  )
}

function Vehicles({ records, filter }: { records: Records; filter: string }) {
  const results = useGarage((s) => s.results)
  const hitIds = results?.hits ? new Set(results.hits.filter((h) => h.type === 'vehicle').map((h) => h.id)) : null
  const q = filter.trim().toLowerCase()
  const list = live(records.vehicles).filter(
    (v) =>
      (!hitIds || hitIds.has(v.id)) &&
      (!q || `${v.registration} ${v.registration.replace(/\s/g, '')} ${v.make} ${v.model} ${v.year ?? ''} ${v.vin} ${v.id}`.toLowerCase().includes(q)),
  )
  return (
    <Section
      title={hitIds ? `${results?.title} · ${list.length}` : `Vehicles · ${list.length}`}
      right={
        <span className="sw-acts">
          {hitIds && (
            <button type="button" className="ax-link" onClick={() => useGarage.getState().clearResults()}>
              Show all
            </button>
          )}
          <AddVehicle records={records} />
        </span>
      }
    >
      <VehicleTable vehicles={list} records={records} />
      <p className="sw-hint sw-dim">Click a vehicle to select it, then say “update this vehicle's mileage to …”.</p>
    </Section>
  )
}

/* -------------------------------------------------------------- purchases */

function PurchaseTable({ purchases, records }: { purchases: Purchase[]; records: Records }) {
  if (!purchases.length) return <p className="sw-dim">No purchases.</p>
  const name = (id: string) => records.customers.find((c) => c.id === id)?.name ?? ''
  const reg = (id: string) => records.vehicles.find((v) => v.id === id)?.registration ?? ''
  return (
    <div className="sw-table-wrap">
      <table className="sw-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Merchant</th>
            <th>Receipt no</th>
            <th>Items</th>
            <th>VAT</th>
            <th>Total</th>
            <th>Customer</th>
            <th>Vehicle</th>
            <th>Receipt</th>
          </tr>
        </thead>
        <tbody>
          {purchases.map((p) => (
            <tr key={p.id}>
              <td className="sw-num">{day(p.purchaseDate)}</td>
              <td>{p.merchant}</td>
              <td className="sw-num">{p.receiptNumber}</td>
              <td className="gr-items">{p.items}</td>
              <td className="sw-num">{money(p.vat)}</td>
              <td className="sw-num">{money(p.total)}</td>
              <td>{name(p.customerId)}</td>
              <td className="sw-code">{reg(p.vehicleId)}</td>
              <td>
                {p.receiptRef ? (
                  <button type="button" className="ax-link" onClick={() => void openReceipt(p.receiptRef)}>
                    Open
                  </button>
                ) : (
                  <span className="sw-dim">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Purchases({ records, filter }: { records: Records; filter: string }) {
  const results = useGarage((s) => s.results)
  const q = filter.trim().toLowerCase()
  const base = results?.purchases ?? live(records.purchases).sort((a, b) => (b.purchaseDate || '').localeCompare(a.purchaseDate || ''))
  const list = base.filter((p) => !q || `${p.merchant} ${p.receiptNumber} ${p.items} ${p.id}`.toLowerCase().includes(q))
  return (
    <Section
      title={results?.purchases ? `${results.title} · ${list.length}` : `Purchases · ${list.length}`}
      right={
        <span className="sw-acts">
          {results?.purchases && (
            <button type="button" className="ax-link" onClick={() => useGarage.getState().clearResults()}>
              Show all
            </button>
          )}
          <button type="button" className="sw-btn" onClick={() => inputs.receipt?.click()}>
            Upload receipt
          </button>
        </span>
      }
    >
      <PurchaseTable purchases={list} records={records} />
    </Section>
  )
}

/* ---------------------------------------------------------------- receipt */

const FIELDS: { key: keyof Omit<ReceiptForm, 'items' | 'notes'>; label: string; hint?: string }[] = [
  { key: 'merchant', label: 'Merchant' },
  { key: 'receiptNumber', label: 'Receipt / invoice no' },
  { key: 'purchaseDate', label: 'Purchase date', hint: 'DD/MM/YYYY' },
  { key: 'subtotal', label: 'Subtotal (£)' },
  { key: 'vat', label: 'VAT (£)' },
  { key: 'total', label: 'Total (£)' },
  { key: 'registration', label: 'Vehicle registration' },
  { key: 'customerRef', label: 'Customer reference' },
]

function ReceiptPanel({ records }: { records: Records }) {
  const r = useGarage((s) => s.receipt)
  const set = useGarage((s) => s.setReceipt)
  const [showText, setShowText] = useState(false)
  if (!r) {
    return (
      <div className="sw-drop">
        <Icon name="report" size={34} />
        <p>Upload a purchase receipt: a PDF, or a photo (JPEG, PNG, WebP).</p>
        <button type="button" className="sw-btn sw-primary" onClick={() => inputs.receipt?.click()}>
          Upload receipt
        </button>
        <span className="sw-dim">
          The receipt is read on this computer — its text is never sent to JARVIS's AI. You check every value before anything is saved.
        </span>
      </div>
    )
  }
  if (r.phase === 'reading') return <p className="sw-busy" role="status">{r.fileName}: {r.progress}</p>
  if (r.phase === 'error') {
    return (
      <p className="sw-err" role="alert">
        {r.fileName}: {r.error}
        <button type="button" className="ax-link" onClick={() => useGarage.getState().clearReceipt()}>
          Dismiss
        </button>
      </p>
    )
  }
  const x = r.extraction!
  const edit = (key: keyof ReceiptForm, value: string) =>
    set((p) => {
      const form = { ...p.form, [key]: value }
      const next = { ...p, form, status: { ...p.status, [key]: 'edited' as const } }
      return key === 'registration' || key === 'customerRef' ? { ...next, ...matchReceipt(form, records) } : next
    })
  const customers = live(records.customers)
  const vehicles = live(records.vehicles).filter((v) => !r.customerId || v.customerId === r.customerId || !v.customerId)
  const blocker = receiptBlocker(r)
  const uncertain = Object.values(r.status).includes('uncertain') || r.form.items.some((i) => i.status === 'uncertain')
  return (
    <div>
      <Section
        title={`Receipt · ${r.fileName}`}
        right={
          <span className="sw-acts">
            <span className="sw-tag">{x.source === 'pdf-text' ? 'Read from PDF text' : 'Read by text recognition'}</span>
            <button type="button" className="ax-link" onClick={() => useGarage.getState().clearReceipt()}>
              Discard
            </button>
          </span>
        }
      >
        {r.staged?.duplicateOf && (
          <p className="sw-err gr-inline" role="alert">
            This exact file has already been added: {r.staged.duplicateOf.label} ({r.staged.duplicateOf.id}).
          </p>
        )}
        {(x.missing.length > 0 || x.notes.length > 0) && (
          <div className="sw-warn">
            {x.missing.length > 0 && <p className="gr-p">Not found on the receipt: {x.missing.join(', ')}. Nothing has been filled in for these.</p>}
            {x.notes.map((n) => (
              <p key={n} className="gr-p">
                {n}
              </p>
            ))}
          </div>
        )}
        <div className="gr-fields">
          {FIELDS.map((f) => (
            <label key={f.key} className="gr-field">
              <span>
                {f.label} <Badge state={r.status[f.key]} />
              </span>
              <input className={`sw-in gr-in-${r.status[f.key] ?? 'missing'}`} value={r.form[f.key]} placeholder={f.hint} onChange={(e) => edit(f.key, e.target.value)} />
            </label>
          ))}
        </div>
      </Section>

      <Section title={`Items · ${r.form.items.length}`}>
        {r.form.items.length ? (
          <div className="sw-table-wrap">
            <table className="sw-table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Qty</th>
                  <th>Unit £</th>
                  <th>Line £</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {r.form.items.map((it, i) => {
                  const upd = (k: 'description' | 'quantity' | 'unitPrice' | 'lineTotal', v: string) =>
                    set((p) => ({ ...p, form: { ...p.form, items: p.form.items.map((x2, j) => (j === i ? { ...x2, [k]: v, status: 'edited' } : x2)) } }))
                  return (
                    <tr key={i}>
                      <td>
                        <input className="sw-in gr-wide" value={it.description} onChange={(e) => upd('description', e.target.value)} aria-label="Description" />
                      </td>
                      <td>
                        <input className="sw-in gr-narrow" value={it.quantity} onChange={(e) => upd('quantity', e.target.value)} aria-label="Quantity" />
                      </td>
                      <td>
                        <input className="sw-in gr-narrow" value={it.unitPrice} onChange={(e) => upd('unitPrice', e.target.value)} aria-label="Unit price" />
                      </td>
                      <td>
                        <input className="sw-in gr-narrow" value={it.lineTotal} onChange={(e) => upd('lineTotal', e.target.value)} aria-label="Line total" />
                      </td>
                      <td>
                        <Badge state={it.status} />{' '}
                        <button
                          type="button"
                          className="ax-link sw-danger"
                          onClick={() => set((p) => ({ ...p, form: { ...p.form, items: p.form.items.filter((_, j) => j !== i) } }))}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="sw-dim">No item lines were recognised. The purchase can still be saved with its total.</p>
        )}
      </Section>

      <Section title="Customer and vehicle">
        <p className="sw-dim gr-p">{r.match}</p>
        <div className="sw-form">
          <select
            className="sw-in sw-sel"
            aria-label="Customer"
            value={r.customerId}
            onChange={(e) => set((p) => ({ ...p, customerId: e.target.value, vehicleId: '', match: 'Customer chosen by you.' }))}
          >
            <option value="">Choose customer…</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.postcode || c.id}
              </option>
            ))}
          </select>
          <select className="sw-in sw-sel" aria-label="Vehicle" value={r.vehicleId} onChange={(e) => set((p) => ({ ...p, vehicleId: e.target.value }))}>
            <option value="">No vehicle</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {v.registration || 'no reg'} · {[v.year, v.make, v.model].filter(Boolean).join(' ')}
              </option>
            ))}
          </select>
        </div>
      </Section>

      {uncertain && (
        <label className="gr-ack">
          <input type="checkbox" checked={r.checked} onChange={(e) => set((p) => ({ ...p, checked: e.target.checked }))} /> I have checked the values
          marked Uncertain against the receipt.
        </label>
      )}
      <div className="sw-acts">
        <button type="button" className="sw-btn sw-primary" disabled={!!blocker} onClick={() => void previewReceipt()} title={blocker ?? undefined}>
          Preview purchase
        </button>
        {blocker && <span className="sw-dim">{blocker}</span>}
        <button type="button" className="ax-link" onClick={() => setShowText(!showText)}>
          {showText ? 'Hide' : 'Show'} the text read from the receipt
        </button>
      </div>
      {showText && <pre className="gr-text">{r.text || '(no text)'}</pre>}
    </div>
  )
}

/* --------------------------------------------------------------- activity */

function Activity({ records }: { records: Records }) {
  const [backups, setBackups] = useState<{ name: string; opId: string | null }[] | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const loadBackups = () => void garage<{ backups: { name: string; opId: string | null }[] }>('backups').then((b) => setBackups(b.backups))
  const restore = async (name: string) => {
    try {
      const done = await garage<{ journaled: boolean }>('restoreBackup', { name, confirm: true })
      const text = 'Backup restored. The workbook as it was just before is itself kept as a backup.'
      useGarage.setState({
        outcome: done.journaled
          ? { kind: 'ok', text }
          : { kind: 'ok', text: `${text} The restore could not be added to the operations list, so earlier operations may still show Reverse; reversing them is checked against the workbook and refused if it no longer matches.` },
      })
      setRestoring(null)
      loadBackups()
      await useGarage.getState().refresh()
    } catch (err) {
      useGarage.getState().setOutcome({ kind: 'error', text: `Not restored: ${messageOf(err)}` })
    }
  }
  return (
    <>
      <Section title={`Confirmed operations · ${records.operations.length}`}>
        {records.operations.length ? (
          <ul className="sw-list">
            {records.operations.map((o) => (
              <li key={o.opId} className="gr-op">
                <span>
                  <strong>{o.title}</strong> {o.labels.join(', ')} <span className="sw-dim">· {when(o.at)}</span> <span className="sw-src">{o.opId}</span>
                  {o.undone && <span className="sw-tag">Reversed</span>}
                  {o.undoes && <span className="sw-tag">Reverses {o.undoes}</span>}
                </span>
                {!o.undone && !o.undoes && o.title !== 'Restore backup' && (
                  <button type="button" className="sw-btn" onClick={() => void undo(o.opId)} title="Preview reversing this operation">
                    Reverse…
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="sw-dim">Nothing has been changed through JARVIS yet.</p>
        )}
        {Boolean(records.journalDamaged) && (
          <p className="sw-dim">
            {records.journalDamaged === 1 ? 'One line' : `${records.journalDamaged} lines`} of the operations journal could not be read and
            {records.journalDamaged === 1 ? ' is' : ' are'} not shown; those operations cannot be reversed from here. Backups are unaffected.
          </p>
        )}
      </Section>
      <Section title={`Activity Log sheet · ${records.activity.length}`}>
        {records.activity.length ? (
          <div className="sw-table-wrap">
            <table className="sw-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Operation</th>
                  <th>Record</th>
                  <th>Changes</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {records.activity.slice(0, 200).map((a) => (
                  <tr key={a.id}>
                    <td className="sw-num">{when(a.at)}</td>
                    <td>{a.operation}</td>
                    <td>
                      {a.summary} <span className="sw-src">{a.recordId}</span>
                    </td>
                    <td className="gr-items">{a.changes}</td>
                    <td>{a.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="sw-dim">The Activity Log sheet is empty.</p>
        )}
      </Section>
      <Section
        title="Backups"
        right={
          <button type="button" className="ax-link" onClick={loadBackups}>
            {backups ? 'Refresh' : 'Show backups'}
          </button>
        }
      >
        {backups &&
          (backups.length ? (
            <ul className="sw-list">
              {backups.slice(0, 30).map((b) => (
                <li key={b.name} className="gr-op">
                  <span className="sw-src">{b.name.replace(/_OP-.*$/, '')}</span> <span className="sw-dim">taken before {b.opId}</span>
                  {restoring === b.name ? (
                    <span className="sw-acts">
                      <span className="sw-warn gr-inline">Replace the current workbook with this backup? The current one is backed up first.</span>
                      <button type="button" className="sw-btn sw-primary" onClick={() => void restore(b.name)}>
                        Restore
                      </button>
                      <button type="button" className="ax-link" onClick={() => setRestoring(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="ax-link" onClick={() => setRestoring(b.name)}>
                      Restore…
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="sw-dim">No backups yet. One is taken before every change.</p>
          ))}
      </Section>
    </>
  )
}

/* ------------------------------------------------------------------- root */

export function GarageRecords() {
  const open = useGarage((s) => s.open)
  const tab = useGarage((s) => s.tab)
  const setTab = useGarage((s) => s.setTab)
  const hide = useGarage((s) => s.hide)
  // Once opened, stay mounted: hidden while away (another area, the other
  // workspace), so a half-filled form or unsaved note is there on return.
  const [kept, setKept] = useState(open)
  if (open && !kept) setKept(true)
  const status = useGarage((s) => s.status)
  const records = useGarage((s) => s.records)
  const loading = useGarage((s) => s.loading)
  const loadError = useGarage((s) => s.loadError)
  const pending = useGarage((s) => s.pending)
  const outcome = useGarage((s) => s.outcome)
  const scanOpen = useScan((s) => s.open)
  const phase = useStore((s) => s.phase)
  const up = phase !== 'offline' && phase !== 'boot'
  const wbRef = useRef<HTMLInputElement>(null)
  const rcRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState('')

  useEffect(() => {
    inputs.workbook = wbRef.current
    inputs.receipt = rcRef.current
    return () => {
      inputs.workbook = null
      inputs.receipt = null
    }
  }, [])
  // One workspace at a time: diagnostics opening closes this, and vice versa.
  useEffect(() => {
    if (scanOpen) useGarage.getState().hide()
  }, [scanOpen])
  useEffect(() => {
    if (open) useScan.getState().hide()
  }, [open])

  const w = status?.active
  const sub = useMemo(() => {
    if (!w) return 'No workbook open'
    return `${w.name} · ${w.counts.customer} customers · ${w.counts.vehicle} vehicles · ${w.counts.purchase} purchases${w.writable ? '' : ' · read-only'}`
  }, [w])

  const doExport = async () => {
    try {
      const r = await exportWorkbook()
      if (r.saved) useGarage.getState().setOutcome({ kind: 'ok', text: `Exported a copy as ${r.name}. It opens in Excel.` })
    } catch (err) {
      useGarage.getState().setOutcome({ kind: 'error', text: `Not exported: ${messageOf(err)}` })
    }
  }

  return (
    <>
      <input
        ref={wbRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void importExcel(f)
        }}
      />
      <input
        ref={rcRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void startReceipt(f)
        }}
      />
      {(open || kept) && up && (
        <section hidden={!open} className="sw ax-panel gr" aria-label="Garage records">
          <header className="sw-head">
            <div className="sw-title">
              <h2 className="ax-h">Garage Records</h2>
              <span className="sw-sub">{sub}</span>
            </div>
            <div className="sw-acts">
              <button type="button" className="sw-btn" onClick={() => wbRef.current?.click()}>
                <Icon name="db" size={16} /> Import Excel
              </button>
              <button type="button" className="sw-btn" onClick={() => void doExport()} disabled={!w}>
                <Icon name="report" size={16} /> Export Excel
              </button>
              <button type="button" className="sw-btn" onClick={() => rcRef.current?.click()} disabled={!w}>
                <Icon name="report" size={16} /> Upload Receipt
              </button>
              {w && (
                <button
                  type="button"
                  className="ax-link"
                  title="Start a separate, empty workbook (the current one is kept)"
                  onClick={() => useGarage.setState({ status: { ...status!, active: null }, records: null, history: null, results: null })}
                >
                  New / switch workbook
                </button>
              )}
              <button type="button" className="ax-icon-btn sm" onClick={hide} aria-label="Hide garage records" title="Hide garage records">
                ×
              </button>
            </div>
          </header>

          {loading && !records && <p className="sw-busy" role="status">Opening garage records…</p>}
          {loadError && <p className="sw-err" role="alert">{loadError}</p>}
          {outcome && (
            <p className={outcome.kind === 'error' ? 'sw-err' : 'gr-ok'} role={outcome.kind === 'error' ? 'alert' : 'status'}>
              <span>{outcome.text}</span>
              <span className="sw-acts">
                {outcome.opId && outcome.reversible && (
                  <button type="button" className="ax-link" onClick={() => void undo(outcome.opId!)}>
                    Reverse…
                  </button>
                )}
                <button type="button" className="ax-link" onClick={() => useGarage.getState().setOutcome(null)}>
                  Dismiss
                </button>
              </span>
            </p>
          )}

          {w && (
            <nav className="sw-tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`sw-tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </nav>
          )}
          {w && tab !== 'receipt' && tab !== 'activity' && (
            <div className="gr-search" role="search">
              <input
                className="sw-in gr-filter"
                type="search"
                placeholder={tab === 'vehicles' ? 'Search registration, make or owner' : tab === 'purchases' ? 'Search purchases' : 'Search name, phone, email or postcode'}
                aria-label="Search records"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && e.stopPropagation()}
              />
            </div>
          )}

          <div className="sw-body">
            <ChoiceCard />
            {pending && <PreviewCard plan={pending.plan} acknowledged={pending.acknowledged} busy={pending.busy} />}
            {!w || !records ? (
              !loading && <NoWorkbook status={status} />
            ) : (
              <>
                <WorkbookNotes records={records} />
                {tab === 'customers' && <Customers records={records} filter={filter} />}
                {tab === 'vehicles' && <Vehicles records={records} filter={filter} />}
                {tab === 'purchases' && <Purchases records={records} filter={filter} />}
                {tab === 'receipt' && <ReceiptPanel records={records} />}
                {tab === 'activity' && <Activity records={records} />}
              </>
            )}
          </div>
        </section>
      )}
    </>
  )
}
