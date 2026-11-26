/**
 * The desktop shell, when there is one.
 *
 * In Chrome this is all null and every caller keeps its browser behaviour. In
 * the Electron app (desktop/), the preload script exposes a deliberately small
 * object on `window.jarvisDesktop` — no Node, no IPC handle, only these few
 * functions, each of which the main process validates again on its side.
 *
 * Two things change in the desktop app and nowhere else:
 *   - Links open in the user's default browser, through the shell, rather than
 *     as a pop-up: there is no tab strip to open one in, and a refused
 *     window.open would read as "blocked" when nothing was.
 *   - Chrome's Web Speech recognition is not available (Electron ships without
 *     Google's speech service), so voice input uses another engine. See
 *     chooseInputEngine in voice.ts.
 */

export type DesktopApi = {
  readonly isDesktop: true
  readonly platform: string
  readonly versions: { readonly app: string; readonly electron: string; readonly chrome: string }
  /** The bridge the desktop app is supervising, e.g. http://127.0.0.1:8787. */
  readonly bridgeUrl: string
  /** This launch's key for the agent socket; see bridgeKey() in config.ts. */
  readonly bridgeKey?: () => Promise<string | null>
  /** Open an http(s) URL in the default browser. False when refused. */
  openExternal: (url: string) => Promise<boolean>
  /** Write a line to the desktop app's log file. */
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  /** The installed app's updater (desktop/lib/updater.cjs). */
  updates?: DesktopUpdates
  /** Always Ready's wake phrase, heard by the desktop app (desktop/lib/wake.cjs). */
  voice?: {
    warm: () => Promise<boolean>
    speak: (id: number, text: string, speed?: number) => Promise<{ ok: true; samples: Float32Array; ms: number } | { ok: false; reason: 'failed' | 'cancelled' | 'rejected' }>
    cancel: (id?: number) => Promise<boolean>
  }
  alwaysReady?: {
    onWake: (fn: () => void) => () => void
    onListener?: (fn: (listening: boolean) => void) => () => void
    /** This page's voice loop holds the microphone (true) or released it. Older builds lack it. */
    voiceActive?: (on: boolean) => void
    /** About to open the microphone: resolves once the background listener has let go. */
    claimMic?: () => Promise<boolean>
    /** This page heard "Hi Jarvis" itself: show the window if it is hidden. */
    pageWake?: () => void
    /** The window went to the tray (false) or came back (true). Older builds lack it. */
    onWindowVisible?: (fn: (visible: boolean) => void) => () => void
  }
  /** Settings → Start JARVIS with Windows. Older builds lack it. */
  startup?: {
    get: () => Promise<{ enabled: boolean; alwaysReady: boolean } | null>
    set: (on: boolean) => Promise<{ enabled: boolean; alwaysReady: boolean; error: string } | null>
  }
  /** Quit completely (wake listener and backend too). Refused unless confirmed while work is unsaved or Always Ready is on. */
  exit?: (confirmed?: boolean) => Promise<{ ok: boolean; unsaved: string[]; alwaysReady?: boolean } | null>
  /** Close the window to the tray, as its X does: Always Ready keeps listening. */
  closeToTray?: () => Promise<boolean>
  /** Settings → Claude AI (desktop/lib/ai-setup.cjs). */
  ai?: DesktopAi
  /** Settings → Voice ID (desktop/lib/voiceprint.cjs). Older builds lack it. */
  voiceprint?: DesktopVoiceprint
  /** Snapshot validation by the optional diagnostics worker. Older builds lack it. */
  diagnostics?: { validateSnapshot: (snapshot: unknown) => Promise<unknown> }
  /** The God's Eye tab (desktop/lib/gev.cjs). Always exposed; the shell answers only when JARVIS_GEV=1, otherwise a call rejects. */
  gev?: { call: (request: unknown) => Promise<unknown>; onState: (fn: (state: unknown) => void) => () => void }
}

/** The stored Voice ID profile; see src/lib/speaker.ts for its shape. */
export type DesktopVoiceprint = {
  /** `unreadable`: a profile is stored but cannot be used — fail closed on it. */
  get: () => Promise<{ encryption: boolean; profile: unknown; unreadable?: boolean } | null>
  set: (profile: unknown) => Promise<{ ok: boolean; message: string } | null>
  clear: () => Promise<{ ok: boolean; message: string } | null>
}

/** Backend reachability and Claude availability, told apart. Never the key. */
export type AiStatus = {
  mode: 'embedded' | 'wsl' | 'external'
  backend: 'connected' | 'starting' | 'not running'
  ai: { provider: string; ready: boolean; code: string } | null
  credential: { stored: boolean; kind: 'apiKey' | 'token' | null; encryption: boolean }
  /** Whether a stored key is what this build answers with (the standalone app), or unused (development). */
  keyApplies: boolean
}

export type DesktopAi = {
  status: () => Promise<AiStatus | null>
  setKey: (key: string) => Promise<{ ok: boolean; message: string } | null>
  clearKey: () => Promise<{ ok: boolean; message: string } | null>
  test: () => Promise<{ ok: boolean; message: string; status: AiStatus } | null>
}

export type UpdateStatus = 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'error' | 'disabled' | 'installing'

export type UpdateState = {
  status: UpdateStatus
  current: string
  channel: string
  commit?: string
  available: { version: string; releasedAt: string; commit: string; size: number } | null
  progress: { received: number; total: number } | null
  error: string | null
  checkedAt: string | null
  /** What the page last reported as unsaved; a restart waits for this to empty. */
  unsaved: string[]
}

export type DesktopUpdates = {
  state: () => Promise<UpdateState | null>
  check: () => Promise<UpdateState | null>
  install: () => Promise<boolean>
  setUnsaved: (list: string[]) => void
  onState: (fn: (state: UpdateState) => void) => () => void
}

export function desktop(): DesktopApi | null {
  if (typeof window === 'undefined') return null
  const api = (window as unknown as { jarvisDesktop?: DesktopApi }).jarvisDesktop
  return api?.isDesktop === true ? api : null
}

export const isDesktop = () => desktop() !== null
