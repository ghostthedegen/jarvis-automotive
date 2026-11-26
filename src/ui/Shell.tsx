import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { useStore, accentFor } from '../store'
import { createPortal } from 'react-dom'
import { BACKEND } from '../config'
import { aiReadout } from '../lib/aiReadout'
import { desktop } from '../lib/desktop'
import { activeCase, useScan } from '../scanStore'
import { useGarage } from '../garageStore'
import { useNav, followWorkspaces } from '../navStore'
import { AUTO_MENU, isCurrent, viewOf, type Area } from '../lib/assistant/navigation'
import { panelsFor } from '../lib/assistant/layout'
import { corePlacement, coreTarget, stageTop } from '../lib/assistant/corePlacement'
import { useAssistant } from '../assistantStore'
import { useResearch } from '../researchStore'
import { useReveal, atEdge, NAV_LINGER_MS } from '../revealStore'
import { AutomotiveOverview } from './AutomotiveOverview'
import { moveFocus } from '../lib/assistant/keys'
import { SettingsPage } from './SettingsPage'
import { LibraryPage } from './LibraryPage'
import { GlobeArea } from './GlobeArea'
import { useGev } from '../gevStore'

/**
 * Everything fixed around the reactor, by area (navStore):
 *
 * - Home: the assistant. The core, a small status line, the conversation and
 *   its result blocks (InputDeck.tsx, AssistantHud.tsx) — nothing else.
 * - Automotive: every workshop tool, as before — its own menu, Vehicle
 *   Diagnostics (ScanWorkspace.tsx) and Garage Records (GarageRecords.tsx) in
 *   the middle, recent vehicles, quick tools and the workbook on the right.
 * - Library and Settings: pages of their own (LibraryPage, SettingsPage).
 *
 * A slim dock moves between them and fades back while a conversation is
 * under way. Every status shown is read from real state: cases are kept in
 * this browser and the row says exactly that; the vehicle list is built from
 * saved cases, not filled with sample cars.
 */

/* ------------------------------------------------------------------- icons */

/** Stroke icons on a 24-unit grid, drawn in currentColor. */
const PATHS: Record<string, ReactNode> = {
  home: <path d="M3 11.5 12 4l9 7.5M5.5 9.5V20h4.5v-6h4v6h4.5V9.5" />,
  chat: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01" />
    </>
  ),
  car: (
    <>
      <path d="M3 16v-3l2.2-5.2A2 2 0 0 1 7 6.5h10a2 2 0 0 1 1.8 1.3L21 13v3" />
      <path d="M3 13h18M3 16h18v2.5h-3V16M6 16v2.5H3V16" />
      <path d="M6.5 13.5h.01M17.5 13.5h.01" />
    </>
  ),
  db: (
    <>
      <ellipse cx="12" cy="5.5" rx="7.5" ry="2.5" />
      <path d="M4.5 5.5v13c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5v-13" />
      <path d="M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5" />
    </>
  ),
  report: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 11h6M9 14.5h6M9 18h4" />
    </>
  ),
  wrench: (
    <path d="M14.5 6.5a4 4 0 0 0 5 5l-9 9a2.1 2.1 0 0 1-3-3l9-9a4 4 0 0 1 5-5l-2.5 2.5.5 2 2 .5z" />
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M4.2 7l2.6 1.5M17.2 15.5l2.6 1.5M4.2 17l2.6-1.5M17.2 8.5 19.8 7" />
      <circle cx="12" cy="12" r="6.5" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </>
  ),
  chip: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
      <rect x="9.5" y="9.5" width="5" height="5" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </>
  ),
  engine: (
    <path d="M4 10v6h2l2 3h8v-3h2v2h2v-8h-2v2h-2V9h-3V7h2V5H9v2h2v2H8l-2 1z" />
  ),
  graph: <path d="M3 20h18M5 16l4-5 4 3 6-8M15 6h4v4" />,
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5" />
      <path d="M3.5 3.5v5h5M12 7.5V12l3 2" />
    </>
  ),
  chevron: <path d="m9 6 6 6-6 6" />,
  power: (
    <>
      <path d="M12 3.5v8" />
      <path d="M6.6 6.8a7.5 7.5 0 1 0 10.8 0" />
    </>
  ),
  customers: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 19.5c.6-3.3 3-5 6-5s5.4 1.7 6 5" />
      <path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.8c1.8.6 3 2.2 3.5 4.7" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5z" />
    </>
  ),
}

export function Icon({ name, size = 20 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg
      className="ax-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[name]}
    </svg>
  )
}

/* ----------------------------------------------------------------- status */

type Level = 'ok' | 'busy' | 'warn' | 'off'




function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

/** The facts every status readout is drawn from, resolved once. */
function useSystems() {
  const phase = useStore((s) => s.phase)
  const link = useStore((s) => s.link)
  const aiInfo = useStore((s) => s.ai)
  const push = useStore((s) => s.voiceSettings.inputMode === 'push')
  const voiceMode = useStore((s) => s.voiceMode)
  const voiceResponse = useStore((s) => s.voiceResponse)
  const mic = useStore((s) => s.mic)
  const online = useOnline()

  const up = phase !== 'offline' && phase !== 'boot'
  const ai: [string, Level] = up ? aiReadout(link, aiInfo, BACKEND === 'bridge') : ['Standby', 'off']

  // Whether he can actually hear, not only whether he is waiting to: a dead
  // microphone or a speech model that never loaded used to read "Ready".
  const waiting = phase === 'listening' || phase === 'waking'
  // Each state says which of the two stages it is in: waiting for his name,
  // or taking a command. Hearing "Hi Jarvis" is not the same as hearing what
  // came after it, and a single "Ready" could not tell them apart.
  const input: [string, Level] = !up
    ? ['Standby', 'off']
    : !voiceMode
      ? ['Voice Mode OFF', 'off']
      // mic is null while the loop starts, and always on the browser engine,
      // which reports no status: those read as the phase alone.
      : mic?.state === 'error'
        ? [`Not hearing · ${mic.detail}`, 'warn']
        : mic?.state === 'loading'
            ? [`Starting · ${mic.detail}`, 'busy']
            : waiting
              ? mic?.state === 'hearing'
                ? ['Hearing you…', 'busy']
                : mic?.state === 'transcribing'
                  ? ['Understanding…', 'busy']
                  : ['Listening for your command', 'busy']
              : mic?.state === 'hearing'
                ? ['Receiving audio…', 'ok']
                : mic?.state === 'transcribing'
                  ? ['Checking for “Hi Jarvis”…', 'ok']
                  : [push ? 'Ready · push to talk' : 'Waiting for “Hi Jarvis”', 'ok']
  /** Which microphone, by name, so a wrong default device is visible. */
  const device: [string, Level] | null = !up || !voiceMode
    ? null
    : mic?.device
      ? [mic.device, mic.state === 'error' ? 'warn' : 'ok']
      : mic?.state === 'error'
        ? ['None open', 'warn']
        : null
  const micFailed = up && voiceMode && mic?.state === 'error'

  const output: [string, Level] = !up
    ? ['Standby', 'off']
    : !voiceMode
      ? ['Voice Mode OFF', 'off']
      : !voiceResponse
        ? ['Off · text only', 'off']
        : phase === 'speaking'
      ? ['Speaking', 'busy']
      : ['Ready', 'ok']

  const internet: [string, Level] = online ? ['Connected', 'ok'] : ['Offline', 'warn']

  /** The top bar's microphone chip: only when there is something to say. */
  const micChip: [string, Level] | null = !up || !voiceMode
    ? null
    : mic?.state === 'error'
      ? [`MIC · ${mic.detail.toUpperCase()}`, 'warn']
      : mic?.state === 'loading'
        ? [`MIC · ${mic.detail.toUpperCase()}`, 'busy']
        : waiting
          ? [mic?.state === 'hearing' ? 'HEARING YOU' : mic?.state === 'transcribing' ? 'UNDERSTANDING' : 'LISTENING', 'busy']
          : null

  return { phase, up, ai, input, output, internet, voiceMode, micChip, device, micFailed }
}

function StatusRow({ label, state }: { label: string; state: [string, Level] }) {
  return (
    <div className={`ax-sys-row ax-${state[1]}`}>
      <span className="ax-sys-dot" />
      <span className="ax-sys-text">
        <span className="ax-sys-label">{label}</span>
        <span className="ax-sys-state">{state[0]}</span>
      </span>
    </div>
  )
}

export function SystemStatus({ onMicRetry }: { onMicRetry: () => void }) {
  const sys = useSystems()
  const scan = useScan(activeCase)
  const saved = useScan((s) => s.cases.length)
  const storageError = useScan((s) => s.storageError)
  const diag: [string, Level] = scan
    ? [`Scan loaded · ${scan.report.dtcs.length} code${scan.report.dtcs.length === 1 ? '' : 's'}`, 'ok']
    : ['No scan loaded', 'off']
  const db: [string, Level] = storageError
    ? ['Local storage failing', 'warn']
    : saved
      ? [`Local · ${saved} case${saved === 1 ? '' : 's'}`, 'ok']
      : ['Local · no cases', 'off']
  return (
    <section className="ax-panel ax-status" aria-label="System status">
      <h2 className="ax-h">System Status</h2>
      <StatusRow label="Claude AI" state={sys.ai} />
      <StatusRow label="Voice Input" state={sys.input} />
      {sys.device && <StatusRow label="Microphone" state={sys.device} />}
      {sys.micFailed && (
        <button type="button" className="ax-mic-retry" onClick={onMicRetry}>
          Retry microphone
        </button>
      )}
      <StatusRow label="Voice Output" state={sys.output} />
      <StatusRow label="Diagnostics" state={diag} />
      {/* This browser's storage — not a database, and it does not say so. */}
      <StatusRow label="Cases" state={db} />
      <StatusRow label="Internet" state={sys.internet} />
    </section>
  )
}

/* -------------------------------------------------------------- top + nav */

const AREA_TITLE: Record<Area, string> = {
  home: 'Home',
  automotive: 'Automotive',
  library: 'Library',
  settings: 'Settings',
  globe: 'God’s Eye',
}

/**
 * Outside Home, a slim header: the area's name beside the small core, the
 * microphone's state only when it has something to say, and Exit.
 */
function PageHeader({ onMicRetry }: { onMicRetry: () => void }) {
  const sys = useSystems()
  const area = useNav((s) => s.area)
  return (
    <header className="ax-head">
      <span className="ax-head-title">{AREA_TITLE[area]}</span>
      <span className="ax-head-right">
        {sys.up && !sys.voiceMode && <span className="ax-head-note">Voice Mode off</span>}
        {sys.micFailed ? (
          <button type="button" className="ax-head-note ax-warn" onClick={onMicRetry} title="Full status is in Settings">
            Microphone: {sys.input[0].replace(/^Not hearing · /, '')} · Retry
          </button>
        ) : (
          sys.micChip && (
            <span className="ax-head-note" role="status" aria-live="polite">
              {sys.micChip[0].charAt(0) + sys.micChip[0].slice(1).toLowerCase()}
            </span>
          )
        )}
        <ExitButton />
      </span>
    </header>
  )
}

const EXIT_TIP = 'Exit JARVIS: stops everything, including “Hey Jarvis”. To keep voice wake-up, close to the tray instead.'

/**
 * Exit JARVIS, in the desktop app only. Not the window's close button: that
 * leaves JARVIS in the tray with Always Ready listening; this quits the app,
 * its wake listener and its AI backend, and releases the microphone, so voice
 * cannot bring it back until it is started again. In full screen there is no
 * title bar, so this is the only way out on screen: with Always Ready on it
 * asks first and offers Close to tray, and it names any unsaved work.
 */
function ExitButton({ labelled = false }: { labelled?: boolean }) {
  const exit = desktop()?.exit
  const closeToTray = desktop()?.closeToTray
  const [ask, setAsk] = useState<{ unsaved: string[]; alwaysReady: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  if (!exit) return null

  const cancel = () => {
    setAsk(null)
    // Back where the person was, not lost behind a closed dialog.
    requestAnimationFrame(() => button.current?.focus())
  }
  // Space and Enter are global talk keys (App.tsx): here they press the button.
  const ownKeys = (e: ReactKeyboardEvent) => {
    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
  }
  // Inside the dialog every key is the dialog's: Escape cancels, Tab stays in it.
  const dialogKeys = (e: ReactKeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
    } else if (e.key === 'Tab') {
      const items = [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      if (!items.length) return
      const i = items.indexOf(document.activeElement as HTMLButtonElement)
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1
      e.preventDefault()
      items[next].focus()
    }
  }

  const go = async (confirmed: boolean) => {
    setBusy(true)
    const r = await exit(confirmed)
    if (r && !r.ok) {
      setAsk({ unsaved: r.unsaved, alwaysReady: !!r.alwaysReady })
      setBusy(false)
    }
  }
  const toTray = async () => {
    setAsk(null)
    if (!(await closeToTray?.())) requestAnimationFrame(() => button.current?.focus())
  }
  const unsaved = ask?.unsaved ?? []

  return (
    <>
      <button
        type="button"
        ref={button}
        className={labelled ? 'ax-dock-item ax-exit' : 'ax-icon-btn ax-exit'}
        onClick={() => void go(false)}
        onKeyDown={ownKeys}
        disabled={busy}
        aria-label="Exit JARVIS"
        aria-describedby="ax-exit-tip"
        data-tip={labelled ? undefined : 'Exit JARVIS'}
      >
        <Icon name="power" size={labelled ? 20 : 20} />
        {labelled && <span>Exit</span>}
      </button>
      <span id="ax-exit-tip" className="ax-sr-only">
        {EXIT_TIP}
      </span>
      {/* On <body>, not inside .ax: the shell is its own stacking layer (z 3),
          under the vignette and HUD, which then dimmed the whole dialog. */}
      {ask && createPortal(
        <div className="ax-confirm-backdrop" onClick={(e) => e.target === e.currentTarget && cancel()}>
          <div
            ref={dialog}
            className="ax-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ax-exit-title"
            aria-describedby="ax-exit-desc"
            onKeyDown={dialogKeys}
          >
            <h2 className="ax-h" id="ax-exit-title">
              Exit JARVIS?
            </h2>
            <div id="ax-exit-desc">
              {unsaved.length > 0 && (
                <>
                  <p>This has not been saved and will be lost:</p>
                  <ul>
                    {unsaved.map((u) => (
                      <li key={u}>{u}</li>
                    ))}
                  </ul>
                </>
              )}
              {ask.alwaysReady ? (
                <p className={unsaved.length ? 'ax-confirm-note' : undefined}>
                  Exit completely stops “Hey Jarvis” until you open JARVIS again. Close to tray keeps it listening.
                  {unsaved.length > 0 && ' Unsaved work is kept.'}
                </p>
              ) : (
                <p className="ax-confirm-note">Exit stops everything, including “Hey Jarvis”.</p>
              )}
            </div>
            <div className="ax-confirm-actions">
              <button type="button" className="ax-confirm-btn" autoFocus={!ask.alwaysReady} onClick={cancel}>
                Cancel
              </button>
              {ask.alwaysReady && closeToTray && (
                <button type="button" className="ax-confirm-btn ax-primary" autoFocus onClick={() => void toTray()}>
                  Close to tray
                </button>
              )}
              <button type="button" className="ax-confirm-btn ax-danger" onClick={() => void go(true)}>
                {unsaved.length ? 'Exit and discard' : 'Exit completely'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

const DOCK_BASE: { area: Area; icon: keyof typeof PATHS; label: string }[] = [
  { area: 'home', icon: 'home', label: 'Home' },
  { area: 'automotive', icon: 'car', label: 'Automotive' },
  { area: 'library', icon: 'history', label: 'Library' },
  { area: 'settings', icon: 'gear', label: 'Settings' },
]
/** The globe has a dock item only when the desktop shell says it offers it (JARVIS_GEV=1; asked once at start). */
const GLOBE_ITEM = { area: 'globe' as Area, icon: 'globe' as const, label: 'God’s Eye' }

/**
 * The four places. On Home it is hidden until asked for — the pointer at an
 * edge of the window, or Tab — and goes again once the pointer and focus have
 * left it. Everywhere else it stays. Arrow keys move along it; Exit is at its
 * foot, so it is never more than one reveal away.
 */
function NavDock({ shown }: { shown: boolean }) {
  const globeOffered = useGev((s) => s.enabled === true)
  const DOCK = globeOffered ? [...DOCK_BASE, GLOBE_ITEM] : DOCK_BASE
  const area = useNav((s) => s.area)
  const go = useNav((s) => s.go)
  const phase = useStore((s) => s.phase)
  const up = phase !== 'offline' && phase !== 'boot'
  const items = useRef<(HTMLButtonElement | null)[]>([])
  const keys = (e: ReactKeyboardEvent, i: number) => {
    // Space and Enter are global talk keys (App.tsx): here they press the button.
    if (e.key === ' ' || e.key === 'Enter') return e.stopPropagation()
    const to = moveFocus(i, e.key, DOCK.length)
    if (to === null) return
    e.preventDefault()
    items.current[to]?.focus()
  }
  return (
    <nav className={`ax-dock ${shown ? 'shown' : ''}`} aria-label="Main" aria-hidden={!shown || undefined} inert={!shown || undefined}>
      {DOCK.map((d, i) => {
        const on = d.area === area
        return (
          <button
            key={d.area}
            ref={(el) => {
              items.current[i] = el
            }}
            type="button"
            className={`ax-dock-item ${on ? 'on' : ''}`}
            aria-current={on ? 'page' : undefined}
            aria-disabled={!up}
            title={up ? undefined : 'Available once JARVIS is online'}
            onKeyDown={(e) => keys(e, i)}
            onClick={up ? () => go(d.area) : undefined}
          >
            <Icon name={d.icon} size={20} />
            <span>{d.label}</span>
          </button>
        )
      })}
      <span className="ax-dock-sep" aria-hidden />
      <ExitButton labelled />
    </nav>
  )
}

/** Automotive's own menu: every workshop view, each one the existing workspace. */
function AutoMenu() {
  const go = useNav((s) => s.go)
  const scanOpen = useScan((s) => s.open)
  const scanTab = useScan((s) => s.tab)
  const recordsOpen = useGarage((s) => s.open)
  const recordsTab = useGarage((s) => s.tab)
  const now = viewOf({ scanOpen, scanTab, recordsOpen, recordsTab })
  const items = useRef<(HTMLButtonElement | null)[]>([])
  const keys = (e: ReactKeyboardEvent, i: number) => {
    if (e.key === ' ' || e.key === 'Enter') return e.stopPropagation()
    const to = moveFocus(i, e.key, AUTO_MENU.length)
    if (to === null) return
    e.preventDefault()
    items.current[to]?.focus()
  }
  return (
    <nav className="ax-auto-menu" aria-label="Automotive">
      <ul>
        {AUTO_MENU.map((m, i) => {
          const on = isCurrent(m.view, now)
          return (
            <li key={m.label}>
              <button
                ref={(el) => {
                  items.current[i] = el
                }}
                type="button"
                className={`ax-auto-item ${on ? 'on' : ''}`}
                aria-current={on ? 'page' : undefined}
                title={m.hint}
                onKeyDown={(e) => keys(e, i)}
                onClick={() => go('automotive', m.view)}
              >
                {m.label}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/* ------------------------------------------------------------------ shell */

/**
 * Where the core goes (corePlacement), told to the scene and to the page.
 * The scene eases there; the page lays the result stage out under it through
 * --core-x/-y/-r and --stage-top, so nothing overlaps the core.
 */
function useCorePlacement(area: Area, presenting: boolean) {
  const [size, setSize] = useState(() => ({ w: globalThis.innerWidth || 1366, h: globalThis.innerHeight || 768 }))
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  useEffect(() => {
    const place = corePlacement(area, presenting, size.w, size.h)
    Object.assign(coreTarget, place)
    const st = document.documentElement.style
    st.setProperty('--core-x', `${Math.round(place.x)}px`)
    st.setProperty('--core-y', `${Math.round(place.y)}px`)
    st.setProperty('--core-r', `${Math.round(place.r)}px`)
    st.setProperty('--stage-top', `${stageTop(place)}px`)
  }, [area, presenting, size])
}

/** On Home: the dock comes out for the pointer at an edge, or Tab, and lingers a little. */
function useDockReveal(area: Area): boolean {
  const nav = useReveal((s) => s.nav)
  const setNav = useReveal((s) => s.setNav)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (area !== 'home') return
    const later = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        const dock = document.querySelector('.ax-dock')
        // Kept while the pointer is on it or focus is in it.
        if (dock?.matches(':hover, :focus-within')) return later()
        setNav(false)
      }, NAV_LINGER_MS)
    }
    const move = (e: PointerEvent) => {
      if (atEdge(e.clientX, e.clientY, window.innerWidth, window.innerHeight)) {
        setNav(true)
        later()
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return
      if (useReveal.getState().nav) return later()
      // First Tab on the bare screen brings the dock out and into focus.
      const t = e.target as HTMLElement | null
      if (t && t !== document.body && t.tagName !== 'HTML') return
      e.preventDefault()
      setNav(true)
      later()
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.ax-dock .ax-dock-item')?.focus())
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('keydown', key)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [area, setNav])
  return area !== 'home' || nav
}

export function Shell({ onAsk, onMicRetry }: { onAsk: (q: string) => void; onMicRetry: () => void }) {
  const phase = useStore((s) => s.phase)
  const ui = useStore((s) => s.ui)
  const area = useNav((s) => s.area)
  const scanOpen = useScan((s) => s.open)
  const recordsOpen = useGarage((s) => s.open)
  // The research workspace takes the stage like a presented result: the core rises to make room.
  const researchOpen = useResearch((s) => s.workspaceOpen)
  const presenting = useAssistant((s) => s.currentId !== null) || researchOpen
  const show = panelsFor(area, { scanOpen, recordsOpen })
  const dock = useDockReveal(area)
  useCorePlacement(area, presenting && area === 'home')

  // The layout of everything outside this component (the workspaces, the
  // presence layer) follows the area through CSS: html[data-area].
  useEffect(() => {
    document.documentElement.dataset.area = area
  }, [area])
  // A workspace opening by itself (an import, a Garage Records command, a
  // preview to confirm) brings Automotive forward.
  useEffect(() => followWorkspaces(), [])

  return (
    <div
      className={`ax ax-area-${area} ${phase === 'offline' || phase === 'boot' ? 'ax-cold' : ''}`}
      style={{ ['--accent' as string]: accentFor(phase, ui) }}
    >
      {area !== 'home' && ui.chrome.brand && <PageHeader onMicRetry={onMicRetry} />}
      <NavDock shown={dock} />
      {show.has('autoMenu') && <AutoMenu />}
      {show.has('overview') && <AutomotiveOverview onAsk={onAsk} />}
      {show.has('settings') && <SettingsPage onMicRetry={onMicRetry} />}
      {show.has('library') && <LibraryPage />}
      {show.has('globe') && <GlobeArea />}
    </div>
  )
}
