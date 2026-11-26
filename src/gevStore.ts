import { create } from 'zustand'
import { gevClient, onGevReply, type GevCamera, type GevCard, type GevLayerRow, type GevPhase, type GevPlace, type GevState } from './lib/gev/client'

const CHOICE_MS = 30_000

/** The globe's last reported state, plus what its tab and the voice need to remember between turns. Memory only; main is the source of truth. */
type Store = GevState & {
  /** Whether the desktop shell offers the globe; null until asked. */
  enabled: boolean | null
  reason: string
  /** Places the last search offered when a name was ambiguous, and when (30 s to answer). */
  choices: GevPlace[]
  choicesAt: number
  /** Cameras the last camera search listed (authorised only), and what it said about them. */
  cameras: GevCard[]
  camerasNote: string
  /** The side panel is folded away (the globe has the whole width). */
  collapsed: boolean
  set: (s: Partial<GevState> & { phase: GevPhase; reason?: string }) => void
  setEnabled: (v: boolean) => void
  setCollapsed: (v: boolean) => void
}

const KEY = 'jarvis.gev.panel'
function savedCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === 'collapsed'
  } catch {
    return false
  }
}

export const useGev = create<Store>((set) => ({
  phase: 'off' as GevPhase,
  camera: null as GevCamera | null,
  rows: [] as GevLayerRow[],
  selection: null as GevCard | null,
  enabled: null,
  reason: '',
  choices: [],
  choicesAt: 0,
  cameras: [],
  camerasNote: '',
  collapsed: savedCollapsed(),
  set: (s) => set((prev) => ({ phase: s.phase, camera: s.camera ?? prev.camera, rows: s.rows ?? prev.rows, selection: s.selection === undefined ? prev.selection : s.selection, reason: s.reason ?? '' })),
  setEnabled: (v) => set({ enabled: v }),
  setCollapsed: (v) => {
    try {
      globalThis.localStorage?.setItem(KEY, v ? 'collapsed' : 'open')
    } catch {
      // storage unavailable: the panel just forgets its state next time
    }
    set({ collapsed: v })
  },
}))

/** The places still on offer (30 s), as the countries they are in. */
export function openChoices(now = Date.now()): GevPlace[] {
  const s = useGev.getState()
  return now - s.choicesAt <= CHOICE_MS ? s.choices : []
}

let choiceTimer: ReturnType<typeof setTimeout> | undefined

// Every answer from main keeps the tab and the voice in step: choices to pick from, cameras listed.
onGevReply((action, r) => {
  const st = useGev.setState
  if (action === 'search' && r.places) {
    if (choiceTimer) clearTimeout(choiceTimer)
    st({ choices: r.places.kind === 'many' ? r.places.candidates : [], choicesAt: Date.now() })
    if (r.places.kind === 'many') choiceTimer = setTimeout(() => st({ choices: [] }), CHOICE_MS)
  }
  if (action === 'choose' || action === 'flyTo') st({ choices: [] })
  if (action === 'cameras' && r.observed?.cameras) st({ cameras: r.observed.cameras, camerasNote: r.observed.cameraWithheld ? `${r.observed.cameraWithheld} left out: terms not stated` : '' })
  if (action === 'close') st({ cameras: [], choices: [], selection: null })
})

/** Asked once at start: does this desktop shell offer the globe? A shell without it rejects the call, which reads as no. */
export async function loadGevCapabilities(): Promise<void> {
  const r = await gevClient.capabilities()
  useGev.getState().setEnabled(r.enabled)
}
