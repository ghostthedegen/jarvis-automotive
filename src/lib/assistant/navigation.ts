/**
 * Where the user is: Home (the assistant), Automotive (every workshop tool),
 * Library (earlier results and the conversation), Settings.
 *
 * The automotive views are the existing workspaces, unchanged: Vehicle
 * Diagnostics (ScanWorkspace, with its own tabs) and Garage Records (with its
 * own). Moving between areas only shows and hides them — nothing about how
 * they load, save or where their data lives is touched here.
 */

export type Area = 'home' | 'automotive' | 'library' | 'settings' | 'globe'

export const AREAS: { id: Area; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'automotive', label: 'Automotive' },
  { id: 'library', label: 'Library' },
  { id: 'settings', label: 'Settings' },
]

/** The scan workspace's tabs (scanStore ScanTab). */
export type ScanView = 'findings' | 'live' | 'review' | 'report' | 'cases'
/** Garage Records' tabs (garageStore Tab). */
export type RecordsView = 'customers' | 'vehicles' | 'purchases' | 'activity' | 'receipt'

/** A place inside Automotive. */
export type AutoView =
  | { kind: 'overview' }
  | { kind: 'scan'; tab: ScanView }
  | { kind: 'records'; tab: RecordsView }

export const OVERVIEW: AutoView = { kind: 'overview' }

/** The Automotive section's own menu, in the order it is shown. */
export const AUTO_MENU: { label: string; view: AutoView; hint: string }[] = [
  { label: 'Overview', view: OVERVIEW, hint: 'Recent vehicles, quick tools, workbook' },
  { label: 'Vehicle Diagnostics', view: { kind: 'scan', tab: 'findings' }, hint: 'Fault codes and findings from a scan' },
  { label: 'Live Data', view: { kind: 'scan', tab: 'live' }, hint: 'Recorded live vehicle data' },
  { label: 'Test Review', view: { kind: 'scan', tab: 'review' }, hint: 'Your notes, tests and confirmed findings' },
  { label: 'Scan Imports', view: { kind: 'scan', tab: 'cases' }, hint: 'Imported scans and vehicle history' },
  { label: 'Reports', view: { kind: 'scan', tab: 'report' }, hint: 'The report for the open scan' },
  { label: 'Garage Records', view: { kind: 'records', tab: 'customers' }, hint: 'Customers in the workbook' },
  { label: 'Registrations', view: { kind: 'records', tab: 'vehicles' }, hint: 'Vehicles and number plates' },
  { label: 'Purchases', view: { kind: 'records', tab: 'purchases' }, hint: 'Purchases and their receipts' },
  { label: 'Receipts', view: { kind: 'records', tab: 'receipt' }, hint: 'Upload and file a receipt' },
  { label: 'Activity', view: { kind: 'records', tab: 'activity' }, hint: 'Every change made to the workbook' },
]

export type Workspaces = { scanOpen: boolean; scanTab: ScanView; recordsOpen: boolean; recordsTab: RecordsView }

/** The Automotive view the open workspaces amount to. */
export function viewOf(w: Workspaces): AutoView {
  if (w.recordsOpen) return { kind: 'records', tab: w.recordsTab }
  if (w.scanOpen) return { kind: 'scan', tab: w.scanTab }
  return OVERVIEW
}

/** Whether a menu entry is the view on screen. */
export function isCurrent(entry: AutoView, now: AutoView): boolean {
  if (entry.kind !== now.kind) return false
  if (entry.kind === 'overview') return true
  if (entry.kind === 'scan' && now.kind === 'scan') return entry.tab === now.tab
  return entry.kind === 'records' && now.kind === 'records' && entry.tab === now.tab
}

/**
 * What going somewhere means for the two workspaces: which to show, at which
 * tab, and which to hide. Only Automotive keeps a workspace open; every other
 * area puts both away (they keep their state and come back as they were).
 */
export function routeFor(area: Area, view: AutoView = OVERVIEW): { scan: ScanView | null; records: RecordsView | null } {
  if (area !== 'automotive') return { scan: null, records: null }
  if (view.kind === 'scan') return { scan: view.tab, records: null }
  if (view.kind === 'records') return { scan: null, records: view.tab }
  return { scan: null, records: null }
}

/**
 * The area to be in after a workspace changed on its own — Garage Records
 * opened by "add a customer", a scan imported, a preview to confirm. A
 * workspace opening anywhere brings Automotive forward, so what it shows is
 * never hidden behind Home; closing one leaves the user where they are.
 */
export function areaAfter(area: Area, before: Workspaces, after: Workspaces): Area {
  const opened = (after.scanOpen && !before.scanOpen) || (after.recordsOpen && !before.recordsOpen)
  return opened ? 'automotive' : area
}

/* ---------------------------------------------------------------- voice */

export type NavCommand = { area: Area; view?: AutoView }

const OPEN = String.raw`(?:(?:can|could|would|will) you )?(?:open|show(?: me)?|go to|take me to|switch to|bring up|pull up|back to|return to|get me)`

/** No view: Automotive as the user left it (navStore). */
const AUTOMOTIVE: [RegExp, AutoView | undefined][] = [
  [/^(?:the )?(?:automotive|automotive (?:workspace|section|area|side|tools)|workshop|workshop tools|garage tools|the garage)$/, undefined],
  [/^(?:the )?(?:vehicle )?diagnostics?(?: workspace)?$|^(?:the )?scan(?: workspace)?$/, { kind: 'scan', tab: 'findings' }],
  [/^(?:the )?live(?: vehicle)? data$/, { kind: 'scan', tab: 'live' }],
  [/^(?:the )?(?:scan imports?|imported scans|scans|vehicle history|scan history|past scans)$/, { kind: 'scan', tab: 'cases' }],
  [/^(?:the )?(?:scan |vehicle |diagnostic )reports?$/, { kind: 'scan', tab: 'report' }],
  [/^(?:the )?(?:registrations?|number plates?)$/, { kind: 'records', tab: 'vehicles' }],
  [/^(?:the )?receipts?$/, { kind: 'records', tab: 'receipt' }],
]

/**
 * "Open Automotive", "return home", "show vehicle diagnostics", "open
 * settings": a whole utterance asking to go somewhere. Garage Records' own
 * "open garage records" and "open customers" are Garage Records commands and
 * are not repeated here; they bring Automotive forward through areaAfter.
 */
export function matchNavCommand(t: string): NavCommand | null {
  if (/^(?:(?:go|come|take me|get me|bring me) )?(?:back )?home(?: screen| page)?$|^(?:return|go back|back) (?:to )?(?:the )?home(?: screen| page)?$|^(?:return|go back) to (?:the )?(?:assistant|main screen|start)$/.test(t)) {
    return { area: 'home' }
  }
  const m = new RegExp(`^${OPEN} (.+)$`).exec(t)
  if (!m) return null
  const what = m[1].replace(/^(?:my|the) /, '').trim()
  if (/^(?:home|home screen|assistant|main screen)$/.test(what)) return { area: 'home' }
  if (/^(?:settings|preferences|options|voice settings|setup)$/.test(what)) return { area: 'settings' }
  if (/^(?:library|history|results library|assistant library|conversation history|previous conversations|saved results)$/.test(what)) return { area: 'library' }
  for (const [re, view] of AUTOMOTIVE) if (re.test(what)) return view ? { area: 'automotive', view } : { area: 'automotive' }
  return null
}
