import type { Finding, FindingStatus, ScanCase, ScanReport, ThreadEntry } from './types'

/**
 * Saved diagnostic cases: this browser's local storage, nothing more.
 *
 * Deliberately not a database. There is no CRM yet, and a workshop laptop
 * with the cases on it is a better starting point than a server nobody has
 * secured. The original files are not stored — only what was extracted, with
 * its source references — so a case is a few kilobytes and the customer's
 * PDF does not linger in the browser.
 *
 * Every function here is pure over a list of cases; the storage adapter is
 * passed in so the tests run without a browser.
 */

export const CASES_KEY = 'jarvis.cases.v1'
/** Per case. The full conversation lives on screen; this is the record. */
const MAX_THREAD = 80

export type Store = Pick<Storage, 'getItem' | 'setItem'>

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

/** VIN when there is one; then registration; otherwise the case stands alone. */
export function vehicleKeyOf(r: ScanReport, caseId: string): string {
  if (r.vehicle.vin) return `VIN:${r.vehicle.vin}`
  const reg = r.customer.registration?.replace(/\s+/g, '').toUpperCase()
  if (reg) return `REG:${reg}`
  return `CASE:${caseId}`
}

export function vehicleLabel(r: ScanReport): string {
  const v = r.vehicle
  const name = [v.make, v.model].filter(Boolean).join(' ')
  return name || r.customer.registration || (v.vin ? `VIN …${v.vin.slice(-6)}` : 'Unidentified vehicle')
}

export function loadCases(store: Store | undefined): { cases: ScanCase[]; error: string | null } {
  try {
    const raw = store?.getItem(CASES_KEY)
    if (!raw) return { cases: [], error: null }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return { cases: [], error: 'Saved cases were unreadable and have been ignored.' }
    // Drop anything that is not recognisably a case rather than crash on it.
    const cases = parsed.filter(
      (c): c is ScanCase => c && typeof c.id === 'string' && c.report && Array.isArray(c.report.dtcs),
    )
    return { cases, error: null }
  } catch {
    return { cases: [], error: 'Saved cases could not be read from this browser.' }
  }
}

/** Returns an error message, or null when saved. */
export function saveCases(store: Store | undefined, cases: ScanCase[]): string | null {
  if (!store) return 'This browser has no local storage; the case is kept until the page closes.'
  try {
    // Every case, always. A case is never dropped to make room: when storage
    // is full the write fails and says so, and nothing already saved is lost.
    store.setItem(CASES_KEY, JSON.stringify(cases))
    return null
  } catch {
    return 'The case could not be saved — browser storage is full or blocked. It is kept until the page closes.'
  }
}

export function createCase(report: ScanReport, conversationId: string, now = Date.now()): ScanCase {
  const id = newId()
  return {
    id,
    createdAt: now,
    updatedAt: now,
    vehicleKey: vehicleKeyOf(report, id),
    conversationIds: [conversationId],
    report,
    notes: '',
    tests: [],
    findings: [],
    thread: [],
    customerReport: null,
  }
}

/** Replace one case, bumping its updated time. Unknown ids are appended. */
export function upsert(cases: ScanCase[], next: ScanCase, now = Date.now()): ScanCase[] {
  const stamped = { ...next, updatedAt: now }
  const i = cases.findIndex((c) => c.id === next.id)
  if (i === -1) return [...cases, stamped]
  const out = cases.slice()
  out[i] = stamped
  return out
}

export function addThread(c: ScanCase, entry: ThreadEntry): ScanCase {
  const conversationIds = c.conversationIds.includes(entry.conversationId)
    ? c.conversationIds
    : [...c.conversationIds, entry.conversationId]
  return { ...c, conversationIds, thread: [...c.thread, entry].slice(-MAX_THREAD) }
}

/** A finding can only be confirmed with evidence written against it. */
export function canConfirm(evidence: string): boolean {
  return evidence.trim().length >= 3
}

export function setFinding(c: ScanCase, f: Finding): { case: ScanCase; error: string | null } {
  if (!f.title.trim()) return { case: c, error: 'A finding needs a title.' }
  if (f.status === 'confirmed' && !canConfirm(f.evidence)) {
    return { case: c, error: 'Record the evidence — the test and its result — before confirming a finding.' }
  }
  const exists = c.findings.some((x) => x.id === f.id)
  const findings = exists ? c.findings.map((x) => (x.id === f.id ? f : x)) : [...c.findings, f]
  return { case: { ...c, findings }, error: null }
}

export function newFinding(title: string, status: FindingStatus, evidence: string, codes: string[] = []): Finding {
  return { id: newId(), title: title.trim(), status, evidence: evidence.trim(), codes, at: Date.now() }
}

export function newTest(test: string, result: string) {
  return { id: newId(), test: test.trim(), result: result.trim(), at: Date.now() }
}

/** One row per vehicle, newest first, for the Recent Vehicles panel. */
export function vehicles(cases: ScanCase[]): { key: string; label: string; latest: ScanCase; count: number; sample: boolean }[] {
  const by = new Map<string, ScanCase[]>()
  for (const c of cases) by.set(c.vehicleKey, [...(by.get(c.vehicleKey) ?? []), c])
  return [...by.entries()]
    .map(([key, list]) => {
      const latest = list.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a))
      return { key, label: vehicleLabel(latest.report), latest, count: list.length, sample: latest.report.sample }
    })
    .sort((a, b) => b.latest.updatedAt - a.latest.updatedAt)
}

/**
 * A live-data recording from another file, added to an existing case — the
 * same car, a second export. Refused when the file names a different VIN.
 * The file's other contents come with it, each value still pointing at the
 * file it came from; its personal details join the case's redaction list.
 */
export function attachRecording(c: ScanCase, add: ScanReport): { case: ScanCase; error: string | null } {
  const recs = add.recordings ?? []
  if (!recs.length) {
    return { case: c, error: `"${add.fileName}" has no live-data recording in it — no time column with readings was found.` }
  }
  const a = c.report.vehicle.vin
  const b = add.vehicle.vin
  if (a && b && a !== b) {
    return { case: c, error: `"${add.fileName}" is for a different vehicle (VIN …${b.slice(-6)}, this case is …${a.slice(-6)}). Import it as its own case instead.` }
  }
  const have = new Set((c.report.recordings ?? []).map((r) => r.id))
  const fresh = recs.filter((r) => !have.has(r.id))
  if (!fresh.length) return { case: c, error: `"${add.fileName}" is already in this case.` }

  const r = c.report
  const codes = new Set(r.dtcs.map((d) => `${d.code}|${d.module.toLowerCase()}`))
  const vehicle = { ...r.vehicle }
  for (const [k, v] of Object.entries(add.vehicle) as [keyof typeof vehicle, string][]) if (v && !vehicle[k]) vehicle[k] = v
  const customer = { ...r.customer }
  for (const [k, v] of Object.entries(add.customer) as [keyof typeof customer, string][]) if (v && !customer[k]) customer[k] = v
  const redact = [...new Set([...(r.redact ?? []), ...(add.redact ?? []), ...Object.values(add.customer).filter((v): v is string => !!v)])]
  const ids = new Set(fresh.map((x) => x.id))
  // Readings come only from the recordings being added, never twice.
  const summaries = add.measurements.filter((m) => m.samples === undefined || [...ids].some((id) => id === `${m.source.file}#${m.source.line}`))
  return {
    case: {
      ...c,
      report: {
        ...r,
        sample: r.sample || add.sample,
        vehicle,
        customer,
        redact,
        dtcs: [...r.dtcs, ...add.dtcs.filter((d) => !codes.has(`${d.code}|${d.module.toLowerCase()}`))],
        measurements: [...r.measurements, ...summaries],
        recordings: [...(r.recordings ?? []), ...fresh],
        warnings: [...r.warnings, ...add.warnings.map((w) => `${add.fileName}: ${w}`)],
      },
    },
    error: null,
  }
}
