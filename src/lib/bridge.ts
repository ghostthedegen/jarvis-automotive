import type { AskHandlers } from './anthropic'
import type { BridgeTiming } from './timing'
import type { ResponseMode } from '../store'
import type { Blade, Panel } from '../store'
import { BRIDGE_WS_URL, bridgeKey } from '../config'
import { isDesktop } from './desktop'
import { connectWhileStarting } from './firstConnect'

/**
 * Client for the local bridge (see bridge/server.mjs).
 *
 * Same `ask()` shape as the browser-direct path, so App.tsx doesn't care which
 * brain is behind it. The difference is what's reachable: this one runs on your
 * machine, so every MCP server in your Claude Code config is in play.
 *
 * The socket is the session. The bridge holds one Claude Agent SDK query per
 * connection and the whole conversation lives inside it, so a dropped socket
 * silently wipes JARVIS's memory of the exchange while the transcript on screen
 * still shows it. That is why the reconnect below is loud rather than
 * invisible: `watchConnection` exists so the HUD can say so.
 */

/** Anything the bridge sends. Deliberately loose — a frame from a future
 *  bridge build should be ignored, not crash the turn. */
type Frame = {
  type?: string
  delta?: string
  name?: string
  text?: string
  message?: string
  panel?: Panel
  blade?: Blade
  op?: string
  args?: unknown
  id?: string
  ask?: string
  reason?: string
  mode?: string
  seconds?: number
  when?: string
  request?: unknown
  turn?: string | null
  servers?: Array<string | { name?: string }>
  service?: string
  host?: string | null
  status?: number | null
  detail?: string
  tool?: string
  timing?: BridgeTiming
}

/** Every question gets an id so its answer can be told from anyone else's. */
let askSeq = 0

let socket: WebSocket | null = null
let connecting: Promise<WebSocket> | null = null

/** Server names reported by the bridge, for the HUD readout. */
let servers: string[] = []
export const bridgeServers = () => servers

/** The list arrives twice — once from config, once with live status — so the
 *  HUD subscribes rather than reading it a single time at boot. */
let onServers: ((s: string[]) => void) | null = null
export function watchServers(fn: (s: string[]) => void) {
  onServers = fn
}

/** Panels arrive out of band — they're pushed while a turn is in flight,
 *  not returned by it. */
let onPanel: ((panel: Panel) => void) | null = null
export function watchPanels(fn: (panel: Panel) => void) {
  onPanel = fn
}

/**
 * The one request the bridge makes of us rather than the other way round.
 *
 * Everything else on this socket is pushed at the browser and needs no answer.
 * A camera frame has to travel back, so this handler is registered by the app
 * and its result is returned against the request's id.
 */
export type CaptureRequest = {
  /** 'look' for a single frame, 'watch' for a grid over time. */
  mode: 'look' | 'watch'
  reason: string
  seconds: number
  /** 'now' records forward; 'past' reads the rolling buffer. */
  when: 'now' | 'past'
}
export type CaptureResult = { data?: string; mimeType?: string; error?: string }

let onCapture: ((req: CaptureRequest) => Promise<CaptureResult>) | null = null
export function watchCapture(fn: (req: CaptureRequest) => Promise<CaptureResult>) {
  onCapture = fn
}

/**
 * Pictures beside an automotive answer (the bridge's `show_visuals`). Like the
 * camera this is a question with an answer: the request is resolved against
 * the image registry here and a plain account of what was shown goes back, so
 * the spoken answer can match the screen. The request is untrusted model
 * output — the handler parses it before using any of it.
 */
export type VisualsResult = { summary?: string; error?: string }
let onVisuals: ((request: unknown) => Promise<VisualsResult>) | null = null
export function watchVisuals(fn: (request: unknown) => Promise<VisualsResult>) {
  onVisuals = fn
}

/**
 * Opening a site (the bridge's `open_website`). A question with an answer, like
 * the pictures: the link is built and opened here, and whether the tab really
 * opened goes back so JARVIS never claims one that the pop-up blocker stopped.
 */
export type OpenLinkResult = { summary?: string; error?: string }
let onOpenLink: ((request: unknown) => OpenLinkResult) | null = null
export function watchOpenLink(fn: (request: unknown) => OpenLinkResult) {
  onOpenLink = fn
}

/**
 * A garage records proposal (the bridge's `garage_action`). A question with an
 * answer, like the pictures: the interface previews it against the workbook
 * and replies with a sentence about what is on screen — never the records.
 */
export type GarageResult = { summary?: string; error?: string }
let onGarage: ((request: unknown) => Promise<GarageResult>) | null = null
export function watchGarage(fn: (request: unknown) => Promise<GarageResult>) {
  onGarage = fn
}

/** A web service that refused one of JARVIS's requests, named by the bridge. */
export type Denial = { service: string; host: string | null; status: number | null; reason: string; tool: string }
let onDenied: ((d: Denial) => void) | null = null
export function watchDenied(fn: (d: Denial) => void) {
  onDenied = fn
}

/**
 * Research frames (bridge/research). Anything the bridge sends whose type starts
 * with `research.` goes to this one handler, unparsed: src/lib/research checks
 * its shape. `onOpen` runs when a socket opens, so a reloaded window can ask
 * what is still running.
 */
let onResearch: ((frame: unknown) => void) | null = null
let onResearchOpen: (() => void) | null = null
export function watchResearch(fn: (frame: unknown) => void, onOpen?: () => void) {
  onResearch = fn
  onResearchOpen = onOpen ?? null
}

/** Send one frame on the bridge socket, dialling it first if need be. False when it could not be sent. */
export async function sendFrame(frame: Record<string, unknown>): Promise<boolean> {
  try {
    const ws = await connect()
    if (ws.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(frame))
    return true
  } catch {
    return false
  }
}

/** The id of the question being answered right now, or null between turns. */
let liveAsk: string | null = null

/** Blades arrive the same way panels do — pushed mid-turn, so the article is
 *  already open as he starts the sentence about it. */
let onBlade: ((blade: Blade) => void) | null = null
export function watchBlades(fn: (blade: Blade) => void) {
  onBlade = fn
}

/** Commands that redress the interface — theme, reactor, orbits, effects. Same
 *  out-of-band route as panels: JARVIS issues them while he is still mid-answer
 *  so the change is on screen as he says it, which means they cannot ride back
 *  on the turn's result. The op/args pair stays untyped here on purpose — this
 *  module is a transport, and the store is where the shape is decided. */
let onUi: ((op: string, args: any) => void) | null = null
export function watchUi(fn: (op: string, args: any) => void) {
  onUi = fn
}

/**
 * Connection state, for the UI.
 *
 *   'open'        — first connection of the page.
 *   'lost'        — the socket died. The agent session died with it, so
 *                   everything said so far is gone as far as JARVIS knows.
 *   'reconnected' — we're back, on a fresh session with no memory of the above.
 */
export type ConnectionState = 'open' | 'lost' | 'reconnected'
let onConnection: ((state: ConnectionState) => void) | null = null
export function watchConnection(fn: (state: ConnectionState) => void) {
  onConnection = fn
}

export function isConnected(): boolean {
  return socket?.readyState === WebSocket.OPEN
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Resolved by the socket-level dispatcher on the first `ready` of the current
 *  connection. Re-armed per connection so a reconnect re-announces. */
let firstReady = deferred()

let everConnected = false

/** Backoff for the automatic re-dial. It gives up after the last delay rather
 *  than retrying forever — a bridge that has been down for half a minute is
 *  usually one you stopped on purpose, and the next ask() re-dials anyway. */
const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000, 8000]
let attempt = 0
let reconnectTimer = 0

function scheduleReconnect() {
  if (attempt >= RECONNECT_DELAYS.length) return
  const delay = RECONNECT_DELAYS[attempt]
  attempt += 1
  clearTimeout(reconnectTimer)
  reconnectTimer = window.setTimeout(() => {
    // A backend restarting (a new API key, say) can take longer than one
    // delay: a failed re-dial schedules the next, until the backoff runs out.
    void connect().catch(() => scheduleReconnect())
  }, delay)
}

/**
 * One message listener per socket, owning everything that isn't part of a
 * turn. It used to live inside warmBridge, bound to that one socket: after any
 * reconnect the SYSTEM rail froze for the life of the page, and every extra
 * warmBridge() call leaked another listener onto the same socket.
 */
function dispatch(ws: WebSocket) {
  ws.addEventListener('message', (e: MessageEvent) => {
    let msg: Frame
    try {
      msg = JSON.parse(e.data as string)
    } catch {
      return
    }

    if (msg.type === 'ready') {
      // The bridge announces immediately on connect from Claude Code's config,
      // then again with live status once the agent initialises. Keep listening
      // so the later, more accurate list wins.
      servers = (msg.servers ?? [])
        .map((s) => (typeof s === 'string' ? s : (s.name ?? '')))
        .filter(Boolean)
      onServers?.(servers)
      firstReady.resolve()
    } else if (msg.type === 'panel' && msg.panel) {
      onPanel?.(msg.panel)
    } else if (msg.type === 'blade' && msg.blade) {
      onBlade?.(msg.blade)
    } else if (msg.type === 'capture' && msg.id) {
      const id = msg.id
      const reply = (payload: Record<string, unknown>) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reply', id, ...payload }))
        }
      }
      if (!onCapture) {
        reply({ error: 'The interface has no camera handler.' })
      } else {
        // Always answers, even on failure: the bridge is holding a turn open
        // waiting for this, and a rejection that never arrives is a turn that
        // hangs until the idle timer notices.
        onCapture({
          mode: msg.mode === 'watch' ? 'watch' : 'look',
          reason: msg.reason ?? '',
          seconds: Math.max(2, Math.min(15, Number(msg.seconds) || 6)),
          when: msg.when === 'past' ? 'past' : 'now',
        })
          .then(reply)
          .catch((err) => reply({ error: String(err?.message ?? err) }))
      }
    } else if (msg.type === 'visuals' && msg.id) {
      const id = msg.id
      const reply = (payload: VisualsResult) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reply', id, ...payload }))
        }
      }
      // A call from an answer that has since been abandoned would otherwise
      // hang its pictures on the next question.
      if (!msg.turn || msg.turn !== liveAsk) {
        reply({ summary: 'Nothing was shown: that answer was superseded.' })
      } else if (!onVisuals) {
        reply({ error: 'The interface has no picture handler.' })
      } else {
        onVisuals(msg.request)
          .then(reply)
          .catch((err) => reply({ error: String(err?.message ?? err) }))
      }
    } else if (msg.type === 'open_link' && msg.id) {
      const id = msg.id
      const reply = (payload: OpenLinkResult) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reply', id, ...payload }))
        }
      }
      // Synchronous on purpose: window.open has to run in this task, not after
      // an await, or the browser treats it as even further from any gesture.
      if (!msg.turn || msg.turn !== liveAsk) {
        reply({ summary: 'Nothing was opened: that answer was superseded.' })
      } else if (!onOpenLink) {
        reply({ error: 'The interface has no link handler.' })
      } else {
        try {
          reply(onOpenLink(msg.request))
        } catch (err) {
          reply({ error: String((err as Error)?.message ?? err) })
        }
      }
    } else if (msg.type === 'garage' && msg.id) {
      const id = msg.id
      const reply = (payload: GarageResult) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reply', id, ...payload }))
        }
      }
      if (!msg.turn || msg.turn !== liveAsk) {
        reply({ summary: 'Nothing was shown: that answer was superseded.' })
      } else if (!onGarage) {
        reply({ error: 'The interface has no garage records handler.' })
      } else {
        onGarage(msg.request)
          .then(reply)
          .catch(() => reply({ summary: 'Garage records could not show that. Nothing was saved.' }))
      }
    } else if (msg.type === 'denied' && typeof msg.service === 'string') {
      if (!msg.ask || msg.ask === liveAsk) {
        onDenied?.({
          service: msg.service,
          host: typeof msg.host === 'string' ? msg.host : null,
          status: typeof msg.status === 'number' ? msg.status : null,
          reason: typeof msg.reason === 'string' ? msg.reason : 'failed',
          tool: typeof msg.tool === 'string' ? msg.tool : '',
        })
      }
    } else if (typeof msg.type === 'string' && msg.type.startsWith('research.')) {
      onResearch?.(msg)
    } else if (msg.type === 'ui' && msg.op) {
      // A `ui` frame with no args is normal — reset and clear take none — so an
      // absent args object is an empty one, not a reason to drop the command.
      onUi?.(msg.op, (msg.args ?? {}) as Record<string, unknown>)
    }
  })
}

function connect(): Promise<WebSocket> {
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(socket)
  if (connecting) return connecting

  firstReady = deferred()

  // The key comes from the shell over IPC first (config.ts; never rejects).
  const dialling = bridgeKey().then(
    (key) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = key ? new WebSocket(BRIDGE_WS_URL, ['jarvis.v1', `jarvis-key.${key}`]) : new WebSocket(BRIDGE_WS_URL)
        let settled = false

        /**
         * Every terminal path runs through here, and clearing `connecting` is the
         * whole point. The timeout used to reject without clearing it, which
         * bricked the client: the fast path above hands that same dead promise to
         * every later caller, so one slow start cost you a page reload.
         */
        const settle = (err: Error | null) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          connecting = null
          if (err) reject(err)
          else resolve(ws)
        }

        const timer = setTimeout(() => {
          ws.close()
          settle(
            new Error(
              isDesktop()
                ? "JARVIS's AI backend is not responding. Garage records still work."
                : 'Bridge not responding — is `npm run bridge` running?',
            ),
          )
        }, 6000)

        ws.onopen = () => {
          socket = ws
          attempt = 0
          dispatch(ws)
          settle(null)
          onConnection?.(everConnected ? 'reconnected' : 'open')
          everConnected = true
          onResearchOpen?.()
        }
        ws.onerror = () => {
          /**
           * The browser will not tell us why.
           *
           * A refused handshake and a rejected Origin arrive here identically — no
           * status, no reason, just `error` — and the two have completely different
           * fixes. The old message named only one of them, and confidently: it said
           * to start the bridge. When the real cause was the page being served on a
           * port outside the range the bridge trusts, that advice sent everyone to
           * inspect a process that was running perfectly the whole time.
           *
           * So say both, and put the actual port in front of them, since that is
           * the fact that distinguishes the two cases at a glance.
           */
          // In the desktop app the shell starts the backend itself, so neither
          // developer cause applies; the details are in bridge.log.
          if (isDesktop()) {
            settle(new Error("JARVIS's AI backend is not running, so questions can't be answered. Garage records still work."))
            return
          }
          settle(
            new Error(
              `Cannot reach the bridge at ${BRIDGE_WS_URL}. Either it is not ` +
                'running (start it with `npm start`), or this page is on a port it ' +
                `refuses — it accepts localhost:5173-5199 and 4173-4199, and this ` +
                `page is on ${location.port || '80'}.`,
            ),
          )
        }
        ws.onclose = () => {
          // A close before open is just a failed dial; after open it's a lost
          // session, and the two want different handling.
          settle(new Error('The bridge closed the connection.'))
          if (socket === ws) {
            socket = null
            onConnection?.('lost')
            scheduleReconnect()
          }
        }
      }),
  )
  connecting = dialling
  return connecting
}

/** Open the socket early so the first "Hey Jarvis" isn't waiting on a handshake. */
export async function warmBridge(): Promise<void> {
  await connectWhileStarting(connect, isDesktop())
  // Don't block startup if the bridge never announces — the dispatcher fills
  // the rail in whenever the list does turn up.
  await Promise.race([
    firstReady.promise,
    new Promise<void>((resolve) => setTimeout(resolve, 2500)),
  ])
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

/**
 * No frame of any kind for two minutes means the turn is never coming back.
 * Generous on purpose: a long agent run can sit silent through a slow tool,
 * and cutting a real answer off is worse than waiting. What this catches is
 * the case that used to hang forever — the bridge alive but the turn lost.
 */
const IDLE_TIMEOUT_MS = 120_000

/** The turn in flight, so a barge-in can settle it locally. */
let pending: { finish: (fallback?: string) => void } | null = null

export async function ask(
  prompt: string,
  handlers: AskHandlers,
  mode: ResponseMode = 'auto',
): Promise<{ text: string; tools: string[]; presenting?: boolean }> {
  /**
   * A new question supersedes the one in flight.
   *
   * Two concurrent turns genuinely would corrupt each other — both listeners
   * see every delta, and the first 'done' resolves both with the other's text —
   * but refusing the new one was the wrong way to prevent that. It surfaced as
   * "JARVIS is already answering", which is a sentence about this module's
   * bookkeeping rather than about anything the user did, and it contradicts the
   * premise the whole app is built on: say something and it becomes the turn.
   *
   * It fired far more than it looked like it should, because the only thing
   * that cleared the slot was a barge-in — and a barge-in only fires in guard
   * mode. A transcript can arrive well after the speech that produced it: the
   * segment queue means several can be waiting, and their onsets happened while
   * the machine was still listening, when nothing interrupts. So the second
   * utterance of a normal sentence could land on a turn that was already
   * running and simply be refused.
   *
   * Cancelling settles the old promise synchronously, so by the time the code
   * below claims the slot there is nothing left to collide with. The abandoned
   * turn's caller sees its own `stale()` check and stands down quietly.
   */
  if (pending) cancel()

  // Claim the slot in this same tick. connect() below awaits, and two calls
  // made before it settles would otherwise both sail past the check above.
  let cancelledWhileDialling = false
  pending = {
    finish: () => {
      cancelledWhileDialling = true
    },
  }

  let ws: WebSocket
  try {
    ws = await connect()
  } catch (err) {
    pending = null
    throw err
  }

  // Barged in on before the socket was even up. Nothing was ever asked.
  if (cancelledWhileDialling) {
    pending = null
    return { text: '', tools: [] }
  }

  const id = `a${++askSeq}`
  const tools: string[] = []
  let text = ''

  return new Promise((resolve, reject) => {
    let done = false
    /** The answer has been handed back; this listener only lingers for the
     *  pictures, the panel and the timing still on their way. */
    let released = false
    let timer = 0

    const cleanup = () => {
      done = true
      // Only our own slot: after an early release the next question owns it.
      if (pending === slot) pending = null
      if (liveAsk === id) liveAsk = null
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      ws.removeEventListener('close', onClose)
      ws.removeEventListener('error', onError)
    }

    const finish = (fallback = '') => {
      if (done) return
      cleanup()
      if (released) handlers.onSettled?.()
      // Prefer the streamed text; fall back to the final result if this build
      // didn't emit deltas.
      resolve({ text: (text || fallback).trim(), tools })
    }

    const fail = (err: Error) => {
      if (done) return
      cleanup()
      reject(err)
    }

    /**
     * Everything he is going to say has been said; only the pictures or the
     * panel are still being made. The turn is handed back now so the app can
     * finish when the voice does and start listening again, instead of
     * holding the user in guard mode while markup is written. The listener
     * stays (and liveAsk with it) so the pictures still land beside this
     * answer, and the slot is given up so the next question does not
     * interrupt them — the bridge queues it behind this turn instead.
     *
     * If work resumes after the panel (another tool) and he has more to say,
     * that text still reaches onText: the app speaks it as a continuation.
     * Nothing he says is dropped because the turn was handed back early.
     */
    const release = () => {
      if (done || released) return
      released = true
      if (pending === slot) pending = null
      resolve({ text: text.trim(), tools, presenting: true })
    }

    const arm = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        fail(new Error('The bridge went quiet, so that turn was lost.'))
      }, IDLE_TIMEOUT_MS)
    }

    const onMessage = (e: MessageEvent) => {
      // Any frame at all is proof of life, including ones this turn ignores.
      arm()

      let msg: Frame
      try {
        msg = JSON.parse(e.data as string)
      } catch {
        // A frame we can't read is not a reason to abandon the turn. It used
        // to be: the parse threw inside the listener, nothing settled the
        // promise, and App's `busy` flag stayed true for the life of the page.
        return
      }

      /**
       * Somebody else's answer.
       *
       * A superseded turn keeps streaming for a moment after it is abandoned,
       * and this listener is attached to the socket rather than to a turn — so
       * without this check the tail of the old answer is read as the beginning
       * of the new one. Measured before it existed: ask for ALPHA, barge in,
       * ask for BRAVO, and BRAVO's answer came back as "ALPHA".
       */
      if (msg.ask && msg.ask !== id) return

      try {
        switch (msg.type) {
          case 'text':
            text += msg.delta ?? ''
            handlers.onText(msg.delta ?? '')
            break

          case 'spoken':
            release()
            break

          case 'tool':
            if (released || !msg.name) break
            tools.push(msg.name)
            handlers.onTool(prettyToolName(msg.name))
            break

          case 'timing':
            if (msg.timing) handlers.onTiming?.(msg.timing)
            break

          case 'done':
            finish(msg.text ?? '')
            break

          case 'error':
            fail(new Error(msg.message ?? 'The bridge reported an error.'))
            break
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)))
      }
    }

    const onClose = () => {
      fail(new Error('The bridge disconnected mid-answer — that session is gone.'))
    }
    const onError = () => {
      fail(new Error('The connection to the bridge failed.'))
    }

    const slot = { finish }
    pending = slot
    liveAsk = id
    ws.addEventListener('message', onMessage)
    ws.addEventListener('close', onClose)
    ws.addEventListener('error', onError)
    arm()

    try {
      // The mode is the user's choice; which profile it means for this
      // particular question is decided on the bridge (see profiles.mjs).
      ws.send(JSON.stringify({ type: 'ask', text: prompt, id, mode }))
    } catch (err) {
      // The socket can go into CLOSING between connect() resolving and here.
      fail(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Cut JARVIS off mid-answer.
 *
 * Tells the bridge to stop, then settles the in-flight turn here rather than
 * waiting for a 'done' that a barge-in may never produce. Whatever he had
 * already said is returned, so the caller's await always comes back and the
 * transcript keeps the half-sentence the user actually heard.
 */
export function cancel(): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'interrupt' }))
  }
  pending?.finish()
}

/** The older name for `cancel()`. */
export function interrupt(): void {
  cancel()
}

/** `mcp__higgsfield__generate_image` -> `higgsfield · generate image` */
function prettyToolName(raw: string): string {
  if (!raw.startsWith('mcp__')) return raw
  const [, server, ...rest] = raw.split('__')
  return `${server} · ${rest.join(' ').replace(/_/g, ' ')}`
}
