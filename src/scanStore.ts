import { create } from 'zustand'
import { addThread, attachRecording, createCase, loadCases, saveCases, upsert, vehicleKeyOf } from './lib/scan/cases'
import { contextKey, scanContext } from './lib/scan/context'
import { DEFAULT_SETTINGS, type Settings } from './lib/scan/analysis'
import type { LiveView } from './lib/scan/liveContext'
import type { ScanCase, ScanReport } from './lib/scan/types'

/**
 * Diagnostic cases on screen: which one is open, and the workspace around it.
 *
 * Separate from the main store because none of the voice loop or the scene
 * needs it, and every write here is also a write to local storage.
 *
 * The conversation id is how a case knows which conversations it was
 * discussed in. It changes when the conversation genuinely ends — a bridge
 * reconnect, where the agent session and its memory are gone — and with it
 * the record of which scan context JARVIS has been given, so the next
 * question about the case carries the scan again.
 */

export type ScanTab = 'findings' | 'live' | 'review' | 'report' | 'cases'

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

const initial = loadCases(storage())

type ScanState = {
  cases: ScanCase[]
  activeId: string | null
  open: boolean
  tab: ScanTab
  /** File being read, for the progress line. */
  importing: string | null
  importError: string | null
  /** Set when local storage refused a write. The case still exists in memory. */
  storageError: string | null
  conversationId: string
  /** The Live Data graph: which recording and channels are on screen, and the zoom. */
  liveView: LiveView | null
  /** Deviation threshold and minimum duration for the live-data analysis. */
  liveSettings: Settings

  show: (tab?: ScanTab) => void
  hide: () => void
  setTab: (tab: ScanTab) => void
  setImporting: (name: string | null) => void
  setImportError: (e: string | null) => void
  /** A fresh import becomes a new case and the open one. */
  addReport: (report: ScanReport) => ScanCase
  select: (id: string | null) => void
  update: (id: string, fn: (c: ScanCase) => ScanCase) => void
  remove: (id: string) => void
  /** Returns the exchange's timestamp, so a late end to the answer can amend it. */
  recordExchange: (caseId: string, said: string, answer: string) => number
  /** The answer kept arriving after it was recorded: save the whole of it. */
  amendExchange: (caseId: string, at: number, answer: string) => void
  newConversation: () => void
  setLiveView: (view: LiveView | null) => void
  setLiveSettings: (settings: Settings) => void
  /** Add a further file's live-data recording to a case. Returns an error, or null. */
  attach: (caseId: string, report: ScanReport) => string | null
}

function persist(cases: ScanCase[]): string | null {
  return saveCases(storage(), cases)
}

export const useScan = create<ScanState>((set, get) => ({
  cases: initial.cases,
  activeId: null,
  open: false,
  tab: 'findings',
  importing: null,
  importError: null,
  storageError: initial.error,
  conversationId: newId(),
  liveView: null,
  liveSettings: DEFAULT_SETTINGS,

  show: (tab) => set((s) => ({ open: true, tab: tab ?? s.tab })),
  hide: () => set({ open: false }),
  setTab: (tab) => set({ tab }),
  setImporting: (importing) => set({ importing }),
  setImportError: (importError) => set({ importError }),

  addReport: (report) => {
    const c = createCase(report, get().conversationId)
    const cases = upsert(get().cases, c, c.createdAt)
    set({ cases, activeId: c.id, open: true, tab: 'findings', importError: null, storageError: persist(cases), liveView: null })
    return c
  },

  select: (activeId) => set({ activeId, tab: activeId ? 'findings' : get().tab, liveView: null }),

  update: (id, fn) => {
    const current = get().cases.find((c) => c.id === id)
    if (!current) return
    let next = fn(current)
    // Vehicle details typed in by the technician can identify the car.
    next = { ...next, vehicleKey: vehicleKeyOf(next.report, next.id) }
    const cases = upsert(get().cases, next)
    set({ cases, storageError: persist(cases) })
  },

  remove: (id) => {
    const cases = get().cases.filter((c) => c.id !== id)
    set((s) => ({ cases, activeId: s.activeId === id ? null : s.activeId, storageError: persist(cases) }))
  },

  recordExchange: (caseId, said, answer) => {
    const conversationId = get().conversationId
    // The timestamp is how amendExchange finds this exchange again, so it is
    // kept unique within the case even when two land in the same millisecond.
    const last = get().cases.find((c) => c.id === caseId)?.thread.at(-1)?.at ?? 0
    const at = Math.max(Date.now(), last + 1)
    get().update(caseId, (c) => {
      let n = addThread(c, { at, role: 'user', text: said, conversationId })
      if (answer.trim()) n = addThread(n, { at, role: 'jarvis', text: answer.trim(), conversationId })
      return n
    })
    return at
  },

  amendExchange: (caseId, at, answer) => {
    const text = answer.trim()
    if (!text) return
    const conversationId = get().conversationId
    get().update(caseId, (c) => {
      const i = c.thread.findIndex((e) => e.role === 'jarvis' && e.at === at)
      if (i !== -1) {
        const thread = c.thread.slice()
        thread[i] = { ...thread[i], text }
        return { ...c, thread }
      }
      // Nothing had arrived when it was recorded: add the answer after its question.
      const q = c.thread.findIndex((e) => e.role === 'user' && e.at === at)
      if (q === -1) return c
      const thread = c.thread.slice()
      thread.splice(q + 1, 0, { at, role: 'jarvis', text, conversationId })
      return { ...c, thread }
    })
  },

  setLiveView: (liveView) => set({ liveView }),
  setLiveSettings: (liveSettings) => set({ liveSettings }),

  attach: (caseId, report) => {
    const current = get().cases.find((c) => c.id === caseId)
    if (!current) return 'That case is no longer open.'
    const res = attachRecording(current, report)
    if (res.error) return res.error
    get().update(caseId, () => res.case)
    return null
  },

  newConversation: () => {
    sent.clear()
    supplied = null
    set({ conversationId: newId() })
  },
}))

export const activeCase = (s: Pick<ScanState, 'cases' | 'activeId'>): ScanCase | null =>
  s.activeId ? (s.cases.find((c) => c.id === s.activeId) ?? null) : null

/** Context fingerprints already given to JARVIS in this conversation, by case. */
const sent = new Map<string, string>()
/** The case whose context JARVIS was given last — the one he takes as current. */
let supplied: string | null = null

/** Told once when the open case is closed, so later questions are not read against it. */
export const CLOSED_NOTE =
  '[SCAN CONTEXT CLOSED — the mechanic has closed the scan. Do not assume further questions refer to it unless they say so.]'

/**
 * The scan context to put in front of the next question.
 *
 * On the bridge the conversation remembers, so a case's context goes once and
 * again only when it has changed (a new note, a confirmed finding) — or when
 * another case was supplied since, because the newest block is the one he
 * treats as current. Closing the case says so once. On the direct path history
 * is threaded as plain questions, so the context goes every time.
 *
 * caseId is null when no case is open: the question belongs to no case.
 */
export function takeContext(always: boolean): { caseId: string | null; text: string } | null {
  const st = useScan.getState()
  const c = activeCase(st)
  if (!c) {
    if (always || supplied === null) return null
    supplied = null
    return { caseId: null, text: CLOSED_NOTE }
  }
  // The graph on screen is part of the context only while the Live Data tab shows it.
  const view = st.open && st.tab === 'live' ? st.liveView : null
  const text = scanContext(c, { settings: st.liveSettings, view })
  const key = contextKey(text)
  if (!always && supplied === c.id && sent.get(c.id) === key) return { caseId: c.id, text: '' }
  sent.set(c.id, key)
  supplied = c.id
  return { caseId: c.id, text }
}

/** The question carrying the context failed, so JARVIS never saw it. */
export function forgetContext(caseId: string | null): void {
  if (caseId) sent.delete(caseId)
  supplied = null
}
