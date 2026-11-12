import { create } from 'zustand'
import { applyEvent, INITIAL_LIFECYCLE, requestSeq, type LifecycleEvent, type LifecycleState } from './lib/assistant/lifecycle'
import type { Result } from './lib/assistant/blocks'
import { canPin, clearLibrary, loadLibrary, saveLibrary, upsert } from './lib/assistant/library'
import type { Walk } from './lib/assistant/walkthrough'
import { createGarageWatch, type GarageChange, type GarageSnapshot } from './lib/assistant/garageWatch'
import { presenceOf, type Presence } from './lib/assistant/presence'
import { useStore } from './store'

/**
 * The assistant's presentation state: the current task, the results it has
 * produced, and what of them is on screen.
 *
 * Separate from the main store on purpose. That one is the conversation and
 * the microphone's world; this one is only told what happened — by events
 * carrying the request they belong to — and decides what to show. Nothing in
 * here can reach the microphone, the recogniser or the speech engine.
 */

export type GarageStatus = {
  state: 'awaiting' | 'saving' | 'saved' | 'failed' | 'cancelled' | 'superseded'
  message: string
}

export type AssistantView = 'stage' | 'history'

type Marks = {
  heardAt: number
  interruptedAt: number
  presentedAt: number
  errorAt: number
  /** The last real milestone of the task: started, progressed, result, saved. The core pulses once for it. */
  milestoneAt: number
}

type AssistantState = {
  lifecycle: LifecycleState
  /** Every result of this session, plus those kept from earlier ones. Newest first. */
  results: Result[]
  /** The result on the stage, or null. */
  currentId: string | null
  /** Results shown before the current one, for "go back". */
  backStack: string[]
  view: AssistantView
  libraryOpen: boolean
  /** A block thrown to full size, or null. */
  maximised: string | null
  showSources: boolean
  showAll: boolean
  walk: Walk | null
  /** The window is going to the tray. */
  sleeping: boolean
  marks: Marks
  /** Per Garage Records preview, what the workbook said happened to it. */
  garage: Record<string, GarageStatus>
  /** Writing the library to storage failed; results are kept for this session. */
  storageError: boolean
  /**
   * Checklist steps the user has ticked off, by block. Only the user ticks a
   * step — reading it out does not — and only for this session.
   */
  ticked: Record<string, number[]>

  emit: (ev: LifecycleEvent) => boolean
  /**
   * Add or update a result. With `present`, it goes on the stage — unless it
   * belongs to a request older than the newest one, which is never allowed
   * to replace what is there.
   */
  putResult: (r: Result, opts?: { present?: boolean }) => boolean
  present: (id: string) => boolean
  close: () => void
  back: () => boolean
  maximise: (blockId: string | null) => void
  setSources: (show: boolean) => void
  setShowAll: (show: boolean) => void
  setView: (v: AssistantView) => void
  setLibraryOpen: (open: boolean) => void
  setWalk: (w: Walk | null) => void
  setSleeping: (on: boolean) => void
  garageUpdate: (c: GarageChange) => void
  forgetHistory: () => void
  /** Pin or unpin a result. False when it may not be kept (canPin). */
  pin: (id: string, on: boolean) => boolean
  /** Tick a checklist step, or untick it (`on` omitted: toggle). */
  tick: (blockId: string, step: number, on?: boolean) => void
}

const MARK_FOR: Partial<Record<LifecycleEvent['type'], keyof Marks>> = {
  transcript_final: 'heardAt',
  cancelled: 'interruptedAt',
  presentation_started: 'presentedAt',
  action_failed: 'errorAt',
  task_started: 'milestoneAt',
  progress_changed: 'milestoneAt',
  result_ready: 'milestoneAt',
  action_succeeded: 'milestoneAt',
}

export const useAssistant = create<AssistantState>((set, get) => ({
  lifecycle: INITIAL_LIFECYCLE,
  results: loadLibrary(),
  currentId: null,
  backStack: [],
  view: 'stage',
  libraryOpen: false,
  maximised: null,
  showSources: false,
  showAll: false,
  walk: null,
  sleeping: false,
  marks: { heardAt: 0, interruptedAt: 0, presentedAt: 0, errorAt: 0, milestoneAt: 0 },
  garage: {},
  storageError: false,
  ticked: {},

  emit: (ev) => {
    const before = get().lifecycle
    const after = applyEvent(before, ev)
    if (after === before) return false
    const mark = MARK_FOR[ev.type]
    set((s) => ({ lifecycle: after, ...(mark ? { marks: { ...s.marks, [mark]: ev.at } } : {}) }))
    return true
  },

  putResult: (r, { present = false } = {}) => {
    const s = get()
    const seq = requestSeq(r.requestId)
    // Superseded: an answer to a question the user has already moved past.
    // It never takes the stage; one already kept may still be completed (the
    // written part of an answer can arrive after the next question).
    // Stopped: the user cut it off. Same rule — what they abandoned does not come back.
    const task = s.lifecycle.task
    const stopped = !!task && task.requestId === r.requestId && task.status === 'cancelled'
    const stale = (!!seq && seq < s.lifecycle.latest) || stopped
    if (stale && !s.results.some((x) => x.id === r.id)) return false
    const results = upsert(s.results, r)
    const show = present && !stale && s.currentId !== r.id
    set({
      results,
      ...(show
        ? {
            currentId: r.id,
            backStack: s.currentId ? [...s.backStack.filter((x) => x !== s.currentId), s.currentId].slice(-10) : s.backStack,
            maximised: null,
            showAll: false,
            showSources: false,
            libraryOpen: false,
            view: 'stage' as const,
          }
        : {}),
    })
    if (r.final) set({ storageError: !saveLibrary(results) })
    return true
  },

  present: (id) => {
    const s = get()
    if (!s.results.some((r) => r.id === id)) return false
    set({
      currentId: id,
      backStack: s.currentId && s.currentId !== id ? [...s.backStack.filter((x) => x !== s.currentId), s.currentId].slice(-10) : s.backStack,
      maximised: null,
      showAll: false,
      showSources: false,
      libraryOpen: false,
      view: 'stage',
      marks: { ...s.marks, presentedAt: Date.now() },
    })
    return true
  },

  close: () => set({ currentId: null, maximised: null, showAll: false, showSources: false }),

  back: () => {
    const s = get()
    if (s.maximised) {
      set({ maximised: null })
      return true
    }
    if (s.libraryOpen) {
      set({ libraryOpen: false })
      return true
    }
    if (s.view === 'history') {
      set({ view: 'stage' })
      return true
    }
    const stack = s.backStack.filter((id) => s.results.some((r) => r.id === id))
    const prev = stack.pop()
    if (!prev) return false
    set({ currentId: prev, backStack: stack, maximised: null, showAll: false, showSources: false })
    return true
  },

  maximise: (maximised) => set({ maximised }),
  setSources: (showSources) => set({ showSources }),
  setShowAll: (showAll) => set({ showAll }),
  setView: (view) => set({ view }),
  setLibraryOpen: (libraryOpen) => set({ libraryOpen }),
  setWalk: (walk) => set({ walk }),
  setSleeping: (sleeping) => set({ sleeping }),

  garageUpdate: (c) =>
    set((s) => {
      const message =
        c.kind === 'saved' ? c.message : c.kind === 'failed' ? c.message : c.kind === 'cancelled' ? 'Cancelled. Nothing was changed.' : c.kind === 'superseded' ? 'Replaced by a newer request. Nothing was saved.' : c.kind === 'saving' ? 'Saving…' : 'Waiting for your confirmation. Nothing has been saved yet.'
      return { garage: { ...s.garage, [c.planId]: { state: c.kind, message } } }
    }),

  forgetHistory: () => {
    clearLibrary()
    set((s) => {
      // The result on screen stays on screen; nothing else is kept.
      const keep = s.results.filter((r) => r.id === s.currentId)
      return { results: keep, backStack: [], libraryOpen: false }
    })
  },

  pin: (id, on) => {
    const s = get()
    const r = s.results.find((x) => x.id === id)
    if (!r || (on && !canPin(r))) return false
    const results = s.results.map((x) => (x.id === id ? { ...x, pinned: on } : x))
    set({ results, storageError: !saveLibrary(results) })
    return true
  },

  tick: (blockId, step, on) =>
    set((s) => {
      const now = new Set(s.ticked[blockId] ?? [])
      const want = on ?? !now.has(step)
      if (want) now.add(step)
      else now.delete(step)
      return { ticked: { ...s.ticked, [blockId]: [...now].sort((a, b) => a - b) } }
    }),
}))

/** The core's state now, from the conversation phase and the task. Read per frame by the scene. */
export function presenceNow(now = Date.now()): Presence {
  const { phase } = useStore.getState()
  const a = useAssistant.getState()
  const task = a.lifecycle.task
  return presenceOf({
    phase,
    task: task?.status ?? null,
    working: task?.status === 'working',
    sleeping: a.sleeping,
    now,
    ...a.marks,
  })
}

/**
 * Follow Garage Records' own state and turn its changes into lifecycle events
 * for the task waiting on them. Returns the unsubscribe.
 */
export function followGarage(
  subscribe: (fn: (next: GarageSnapshot, prev: GarageSnapshot) => void) => () => void,
): () => void {
  const changes = createGarageWatch()
  return subscribe((next, prev) => {
    for (const c of changes(prev, next)) {
      const a = useAssistant.getState()
      a.garageUpdate(c)
      const task = a.lifecycle.task
      // Only the preview the current task is waiting on moves the task.
      // A failed write whose preview was kept can be confirmed again.
      const owns =
        !!task &&
        (task.status === 'awaiting_confirmation' || task.status === 'failed') &&
        a.results.some((r) => r.id === task.resultId && r.blocks.some((b) => b.kind === 'garage' && b.planId === c.planId))
      if (!owns) continue
      const at = Date.now()
      if (c.kind === 'saving' && task.status === 'failed') {
        a.emit({ type: 'confirmation_required', requestId: task.requestId, resultId: task.resultId!, operation: task.operation ?? '', at })
      } else if (c.kind === 'saved') a.emit({ type: 'action_succeeded', requestId: task.requestId, operation: c.operation, at })
      else if (c.kind === 'failed') a.emit({ type: 'action_failed', requestId: task.requestId, reason: c.message, at })
      else if (c.kind === 'cancelled' || c.kind === 'superseded') a.emit({ type: 'cancelled', requestId: task.requestId, at })
    }
  })
}
