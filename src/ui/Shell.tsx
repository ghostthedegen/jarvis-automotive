import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { useStore, accentFor, type Phase } from '../store'
import { createPortal } from 'react-dom'
import { BACKEND } from '../config'
import { aiReadout } from '../lib/aiReadout'
import { desktop } from '../lib/desktop'
import { activeCase, useScan } from '../scanStore'
import { vehicles } from '../lib/scan/cases'
import { ANALYSE_PROMPT } from '../lib/scan/context'
import { pickScanFile } from './ScanWorkspace'
import { useGarage } from '../garageStore'

/**
 * The workshop console: everything fixed around the reactor.
 *
 * Laid out from design/jarvis-automotive-ui-mockup.png — top bar, navigation
 * and clock on the left, live system status beside it, vehicles and quick
 * tools on the right. The conversation itself is InputDeck.tsx; the reactor is
 * the 3D scene behind both.
 *
 * Every status shown here is read from real state. The mockup's "Database
 * Connected" describes a system that does not exist: cases are kept in this
 * browser, and the row says exactly that. The vehicle list is built from saved
 * cases, not filled with sample cars.
 *
 * Diagnostics, Vehicles and Reports open the scan workspace (ScanWorkspace.tsx);
 * Records opens Garage Records (GarageRecords.tsx), in the same place.
 * Sections the console will still grow into (the workshop tools) are present
 * but marked as coming, so nothing has to move when they arrive.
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

const phaseText: Record<Phase, string> = {
  offline: 'OFFLINE',
  boot: 'INITIALISING',
  dormant: 'SYSTEM READY',
  waking: 'ONLINE',
  listening: 'LISTENING',
  thinking: 'PROCESSING',
  tooling: 'ACCESSING SYSTEMS',
  speaking: 'RESPONDING',
}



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

function SystemStatus({ onMicRetry }: { onMicRetry: () => void }) {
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

const TABS = [
  { id: 'assistant', label: 'AI Assistant', live: true },
  { id: 'diagnostics', label: 'Vehicle Diagnostics', live: true },
  { id: 'records', label: 'Garage Records', live: true },
  { id: 'workshop', label: 'Workshop Tools', live: false },
] as const

function TopBar({ onTalk }: { onTalk: () => void }) {
  const sys = useSystems()
  const scanOpen = useScan((s) => s.open)
  const recordsOpen = useGarage((s) => s.open)
  const current = scanOpen ? 'diagnostics' : recordsOpen ? 'records' : 'assistant'
  const go = (id: string) => {
    if (id === 'records') return useGarage.getState().show()
    useGarage.getState().hide()
    return id === 'diagnostics' ? useScan.getState().show() : useScan.getState().hide()
  }
  const tuning = useStore((s) => s.tuning)
  const setTuning = useStore((s) => s.setTuning)
  const listening = sys.phase === 'listening' || sys.phase === 'waking'
  const [label, level] = sys.ai

  return (
    <header className="ax-top">
      <div className="ax-brand">
        <span className="ax-brand-mark">JARVIS</span>
        <span className="ax-brand-sub">Automotive</span>
      </div>

      <nav className="ax-tabs" aria-label="Sections">
        {TABS.map((t, i) => (
          <span key={t.id} className="ax-tab-wrap">
            {i > 0 && <span className="ax-tab-sep" aria-hidden />}
            <button
              type="button"
              className={`ax-tab ${t.id === current ? 'on' : ''}`}
              aria-current={t.id === current ? 'page' : undefined}
              aria-disabled={!t.live || !sys.up}
              title={t.live ? undefined : 'Coming soon'}
              onClick={t.live && sys.up ? () => go(t.id) : undefined}
            >
              {t.label}
            </button>
          </span>
        ))}
      </nav>

      <div className="ax-top-right">
        {sys.up && !sys.voiceMode && (
          <span className="ax-online ax-voice-off" role="status">
            <span className="ax-sys-dot" />
            VOICE MODE OFF
          </span>
        )}
        <span className={`ax-online ax-${level}`}>
          <span className="ax-sys-dot" />
          {label}
        </span>
        {sys.micChip && (
          <span className={`ax-online ax-${sys.micChip[1]} ax-mic-state`} role="status" aria-live="polite">
            <span className="ax-sys-dot" />
            {sys.micChip[0]}
          </span>
        )}
        <button
          type="button"
          className={`ax-icon-btn ${listening ? 'on' : ''}`}
          onClick={onTalk}
          disabled={!sys.up || !sys.voiceMode}
          title={sys.voiceMode ? 'Talk to JARVIS (Space)' : 'Voice Mode is off'}
          aria-label={sys.voiceMode ? 'Talk to JARVIS' : 'Voice Mode is off'}
        >
          <Icon name="mic" />
        </button>
        <button
          type="button"
          className={`ax-icon-btn ${tuning ? 'on' : ''}`}
          onClick={() => setTuning(!tuning)}
          disabled={!sys.up}
          aria-expanded={tuning}
          title="Voice settings"
          aria-label="Voice settings"
        >
          <Icon name="gear" />
        </button>
        <ExitButton />
      </div>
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
function ExitButton() {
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
        className="ax-icon-btn ax-exit"
        onClick={() => void go(false)}
        onKeyDown={ownKeys}
        disabled={busy}
        aria-label="Exit JARVIS"
        aria-describedby="ax-exit-tip"
        data-tip="Exit JARVIS"
      >
        <Icon name="power" />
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

function SideNav() {
  const up = useStore((s) => s.phase !== 'offline' && s.phase !== 'boot')
  const setTuning = useStore((s) => s.setTuning)
  const setDraft = useStore((s) => s.setDraft)
  const scanOpen = useScan((s) => s.open)
  const scanTab = useScan((s) => s.tab)
  const hasCase = useScan((s) => s.activeId !== null)
  const show = useScan((s) => s.show)
  const hideScan = useScan((s) => s.hide)
  const recordsOpen = useGarage((s) => s.open)
  const hide = () => {
    hideScan()
    useGarage.getState().hide()
  }

  const items: { icon: keyof typeof PATHS; label: string; act?: () => void; on?: boolean }[] = [
    { icon: 'home', label: 'Home', on: !scanOpen && !recordsOpen, act: hide },
    { icon: 'chat', label: 'Chat', act: () => setDraft(useStore.getState().draft, true) },
    { icon: 'car', label: 'Diagnostics', on: scanOpen && scanTab !== 'cases' && scanTab !== 'report', act: () => show('findings') },
    { icon: 'db', label: 'Vehicles', on: scanOpen && scanTab === 'cases', act: () => show('cases') },
    { icon: 'report', label: 'Reports', on: scanOpen && scanTab === 'report', act: () => show(hasCase ? 'report' : 'cases') },
    { icon: 'customers', label: 'Records', on: recordsOpen, act: () => useGarage.getState().show() },
    { icon: 'wrench', label: 'Tools' },
    { icon: 'gear', label: 'Settings', act: () => setTuning(true) },
  ]

  return (
    <nav className="ax-nav" aria-label="Main">
      {items.map((it) => {
        const live = it.on || (it.act && up)
        return (
          <button
            key={it.label}
            type="button"
            className={`ax-nav-item ${it.on ? 'on' : ''}`}
            aria-current={it.on ? 'page' : undefined}
            aria-disabled={!live}
            title={live ? undefined : it.act ? 'Available once JARVIS is online' : 'Coming soon'}
            onClick={live ? it.act : undefined}
          >
            <Icon name={it.icon} size={22} />
            <span>{it.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

/* ------------------------------------------------------------ clock + car */

function Clock() {
  const phase = useStore((s) => s.phase)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 10_000)
    return () => clearInterval(id)
  }, [])

  // en-GB on purpose — this is a UK workshop, and "OCT 25" reads as American.
  const date = now
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .replace(/,/g, '')
    .toUpperCase()
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="ax-clock">
      <div className="ax-clock-date">{date}</div>
      <div className="ax-clock-time">{time}</div>
      <div className="ax-clock-state">{phaseText[phase]}</div>
    </div>
  )
}

/** A front-on saloon in wireframe, headlights lit in the accent. */
function CarSilhouette() {
  return (
    <svg className="ax-car" viewBox="0 0 260 150" aria-hidden>
      <defs>
        <linearGradient id="axCarBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0d2238" />
          <stop offset="1" stopColor="#030a14" />
        </linearGradient>
        <radialGradient id="axCarLamp">
          <stop offset="0" stopColor="#e8fbff" />
          <stop offset="0.4" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* glow on the floor */}
      <ellipse cx="130" cy="140" rx="118" ry="8" fill="url(#axCarLamp)" opacity="0.35" />
      {/* body */}
      <path
        className="ax-car-body"
        d="M22 112 C20 92 26 82 40 76 L62 70 L86 34 C90 28 96 26 104 26 L156 26 C164 26 170 28 174 34 L198 70 L220 76 C234 82 240 92 238 112 L236 126 L24 126 Z"
        fill="url(#axCarBody)"
      />
      {/* windscreen */}
      <path className="ax-car-line" d="M70 70 L92 36 C94 33 98 32 104 32 L156 32 C162 32 166 33 168 36 L190 70 Z" />
      {/* bonnet creases */}
      <path className="ax-car-line dim" d="M62 70 L198 70 M96 78 L112 104 M164 78 L148 104" />
      {/* headlights */}
      <path className="ax-car-lamp" d="M34 88 L74 92 L70 98 L36 96 Z" />
      <path className="ax-car-lamp" d="M226 88 L186 92 L190 98 L224 96 Z" />
      {/* grille */}
      <path className="ax-car-line" d="M104 96 L156 96 L150 114 L110 114 Z" />
      <path className="ax-car-line dim" d="M108 102 H152 M110 108 H150" />
      {/* lower intake + wheels */}
      <path className="ax-car-line dim" d="M40 116 L82 116 M178 116 L220 116" />
      <rect className="ax-car-tyre" x="30" y="122" width="26" height="14" rx="3" />
      <rect className="ax-car-tyre" x="204" y="122" width="26" height="14" rx="3" />
    </svg>
  )
}

/* ------------------------------------------------------- reactor labels */

/** The wordmark in the reactor and the three readouts beside it. */
function ReactorLabels() {
  const sys = useSystems()
  const voice = !sys.up
    ? 'STANDBY'
    : !sys.voiceMode
      ? 'MODE OFF'
      : sys.input[1] === 'busy'
        ? 'LISTENING'
        : sys.output[1] === 'busy'
          ? 'SPEAKING'
          : 'READY'
  return (
    <>
      <div className="ax-reactor-mark" aria-hidden>
        JARVIS
      </div>
      <ul className="ax-reactor-tags" aria-label="Live status">
        <li className={`ax-${sys.ai[1]}`}>AI {sys.ai[0].toUpperCase()}</li>
        <li className={sys.up && sys.voiceMode ? 'ax-ok' : 'ax-off'}>VOICE {voice}</li>
        <li className={sys.up ? 'ax-busy' : 'ax-off'}>{phaseText[sys.phase]}</li>
      </ul>
    </>
  )
}

/* ---------------------------------------------------------- right column */

function RecentVehicles() {
  const cases = useScan((s) => s.cases)
  const activeId = useScan((s) => s.activeId)
  const up = useStore((s) => s.phase !== 'offline' && s.phase !== 'boot')
  const list = vehicles(cases).slice(0, 4)
  const open = (id: string) => {
    useScan.getState().select(id)
    useScan.getState().show('findings')
  }
  return (
    <section className="ax-panel ax-vehicles" aria-label="Recent vehicles">
      <div className="ax-panel-head">
        <h2 className="ax-h">Recent Vehicles</h2>
        <button
          type="button"
          className="ax-link"
          aria-disabled={!up || !cases.length}
          onClick={up && cases.length ? () => useScan.getState().show('cases') : undefined}
        >
          View All
        </button>
      </div>
      {list.length ? (
        <ul className="ax-veh-list">
          {list.map((v) => (
            <li key={v.key}>
              <button
                type="button"
                className={`ax-veh ${v.latest.id === activeId ? 'on' : ''}`}
                aria-disabled={!up}
                onClick={up ? () => open(v.latest.id) : undefined}
                title="Reopen the latest case for this vehicle"
              >
                <Icon name="car" size={22} />
                <span className="ax-veh-text">
                  <span className="ax-veh-name">
                    {v.label}
                    {v.sample && <span className="sw-sample">Sample</span>}
                  </span>
                  <span className="ax-veh-sub">
                    {v.latest.report.dtcs.length
                      ? v.latest.report.dtcs.slice(0, 3).map((d) => d.code).join(' · ')
                      : 'No codes'}
                    {v.count > 1 && ` · ${v.count} scans`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="ax-empty">
          <Icon name="car" size={30} />
          <p>No vehicles yet</p>
          <span>Vehicles you import scans for will appear here.</span>
        </div>
      )}
    </section>
  )
}

/**
 * Each live tool starts a question in the composer for the user to finish —
 * a code, a symptom, a pasted report. Sending a half question on their behalf
 * would waste a turn; filling the box and handing them the cursor does not.
 */
const TOOLS: {
  icon: keyof typeof PATHS
  title: string
  sub: string
  prompt?: string
  act?: 'import' | 'analyse' | 'history'
  why?: string
  tone?: 'amber' | 'green'
}[] = [
  { icon: 'report', title: 'Import XTOOL', sub: 'PDF / CSV', act: 'import' },
  { icon: 'chip', title: 'Scan Analysis', sub: 'AI Diagnostic', prompt: 'Analyse this scan data: ', act: 'analyse' },
  { icon: 'engine', title: 'DTC Lookup', sub: 'Fault Codes', prompt: 'Explain fault code ', tone: 'amber' },
  { icon: 'graph', title: 'Live Data Help', sub: 'Explain Data', prompt: 'Help me interpret this live data: ', tone: 'green' },
  { icon: 'wrench', title: 'Repair Guidance', sub: 'Step by Step', prompt: 'Give me step-by-step repair guidance for ' },
  { icon: 'history', title: 'Vehicle History', sub: 'Past Scans', act: 'history' },
]

function QuickTools({ onAsk }: { onAsk: (q: string) => void }) {
  const up = useStore((s) => s.phase !== 'offline' && s.phase !== 'boot')
  const setDraft = useStore((s) => s.setDraft)
  const hasCase = useScan((s) => s.activeId !== null)
  // With a scan open, Scan Analysis analyses it; without one it starts a
  // question for pasted data, as it always has.
  const run = (t: (typeof TOOLS)[number]) => {
    if (t.act === 'import') return pickScanFile()
    if (t.act === 'history') return useScan.getState().show('cases')
    if (t.act === 'analyse' && hasCase) return onAsk(ANALYSE_PROMPT)
    if (t.prompt) setDraft(t.prompt, true)
  }
  return (
    <section className="ax-panel ax-tools" aria-label="Quick tools">
      <div className="ax-panel-head">
        <h2 className="ax-h">Quick Tools</h2>
      </div>
      <div className="ax-tool-grid">
        {TOOLS.map((t) => {
          const live = (!!t.prompt || !!t.act) && up
          return (
            <button
              key={t.title}
              type="button"
              className={`ax-tool ${t.tone ? `ax-tone-${t.tone}` : ''}`}
              aria-disabled={!live}
              title={t.why ?? (live ? undefined : 'Available once JARVIS is online')}
              onClick={live ? () => run(t) : undefined}
            >
              <Icon name={t.icon} size={30} />
              <span className="ax-tool-title">{t.title}</span>
              <span className="ax-tool-sub">{t.sub}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ shell */

export function Shell({ onTalk, onAsk, onMicRetry }: { onTalk: () => void; onAsk: (q: string) => void; onMicRetry: () => void }) {
  const phase = useStore((s) => s.phase)
  const ui = useStore((s) => s.ui)

  return (
    <div
      className={`ax ${phase === 'offline' || phase === 'boot' ? 'ax-cold' : ''}`}
      style={{ ['--accent' as string]: accentFor(phase, ui) }}
    >
      <div className="ax-floor" aria-hidden />
      {ui.chrome.brand && <TopBar onTalk={onTalk} />}
      <SideNav />
      <CarSilhouette />
      <Clock />
      {ui.chrome.systems && <SystemStatus onMicRetry={onMicRetry} />}
      {ui.reactor.visible && <ReactorLabels />}
      <aside className="ax-right">
        <RecentVehicles />
        <QuickTools onAsk={onAsk} />
      </aside>
    </div>
  )
}
