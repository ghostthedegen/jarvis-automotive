/**
 * The task lifecycle: what JARVIS is doing about one request, as typed events.
 *
 * Every event names the request it belongs to. Requests are numbered in the
 * order they began, so an event from an older request than the one on screen
 * is dropped here, in one place: a slow answer to a question the user has
 * already moved on from can never replace the newer one, whatever order the
 * network delivers things in.
 *
 * Nothing here is driven by a timer. Each event is raised where the thing it
 * describes actually happens — a transcript arriving, a tool starting, the
 * workbook answering — so what the screen says is what the application did.
 *
 * Kept apart from the microphone on purpose: it is told about transcripts, it
 * never listens for them.
 */

export type RequestId = string

export type TaskStatus =
  | 'received'
  | 'working'
  | 'answering'
  | 'ready'
  | 'awaiting_confirmation'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type ProgressStep = {
  /** What is genuinely under way, e.g. "Searching the web". */
  label: string
  /** The tool or operation that reported it. */
  source: string
  at: number
}

export type LifecycleEvent =
  | { type: 'request_received'; requestId: RequestId; input: 'voice' | 'chat'; text: string; at: number }
  | { type: 'transcript_final'; requestId: RequestId; text: string; at: number }
  | { type: 'acknowledged'; requestId: RequestId; line: string; at: number }
  | { type: 'task_started'; requestId: RequestId; label: string; source: string; at: number }
  | { type: 'progress_changed'; requestId: RequestId; label: string; source: string; at: number }
  | { type: 'answer_streaming'; requestId: RequestId; at: number }
  | { type: 'result_ready'; requestId: RequestId; resultId: string; at: number }
  | { type: 'presentation_started'; requestId: RequestId; resultId: string; at: number }
  | { type: 'confirmation_required'; requestId: RequestId; resultId: string; operation: string; at: number }
  | { type: 'action_succeeded'; requestId: RequestId; operation: string; at: number }
  | { type: 'action_failed'; requestId: RequestId; reason: string; at: number }
  | { type: 'cancelled'; requestId: RequestId; at: number }

export type Task = {
  requestId: RequestId
  input: 'voice' | 'chat'
  /** What the user asked, as heard or typed. Session memory only. */
  text: string
  status: TaskStatus
  /** The acknowledgement actually spoken, if any. At most one per task. */
  acknowledged: string | null
  /** Real progress, one entry per change of state. */
  steps: ProgressStep[]
  resultId: string | null
  operation: string | null
  error: string | null
  startedAt: number
  updatedAt: number
}

export type LifecycleState = {
  task: Task | null
  /** Highest request number seen. Anything below it is stale. */
  latest: number
}

export const INITIAL_LIFECYCLE: LifecycleState = { task: null, latest: 0 }

let counter = 0

/** A new request id, ordered after every one handed out before it. */
export function newRequestId(): RequestId {
  counter += 1
  return `r${counter}`
}

/** The order a request id was issued in; 0 for anything unrecognised. */
export function requestSeq(id: RequestId): number {
  const m = /^r(\d+)$/.exec(id)
  return m ? Number(m[1]) : 0
}

/** Statuses after which nothing more happens to the task. */
const FINAL: ReadonlySet<TaskStatus> = new Set(['succeeded', 'failed', 'cancelled'])

export function isFinal(status: TaskStatus): boolean {
  return FINAL.has(status)
}

/**
 * One event applied to the state. Pure: returns the same object when the
 * event is ignored, so callers can tell a dropped event from an applied one.
 */
export function applyEvent(state: LifecycleState, ev: LifecycleEvent): LifecycleState {
  const seq = requestSeq(ev.requestId)
  if (!seq) return state

  if (ev.type === 'request_received') {
    // A request older than one already started is stale on arrival.
    if (seq < state.latest) return state
    return {
      latest: seq,
      task: {
        requestId: ev.requestId,
        input: ev.input,
        text: ev.text,
        status: 'received',
        acknowledged: null,
        steps: [],
        resultId: null,
        operation: null,
        error: null,
        startedAt: ev.at,
        updatedAt: ev.at,
      },
    }
  }

  const task = state.task
  // Only the request on screen may change it. An old request's late events,
  // or events for a request that never started here, are dropped.
  if (!task || task.requestId !== ev.requestId) return state
  // A cancelled task stays cancelled: the answer that was abandoned must not
  // come back to life when its stream finally ends.
  if (task.status === 'cancelled') return state

  const next = (patch: Partial<Task>): LifecycleState => ({
    ...state,
    task: { ...task, ...patch, updatedAt: ev.at },
  })

  switch (ev.type) {
    case 'transcript_final':
      return next({ text: ev.text })
    case 'acknowledged':
      // Once. A second acknowledgement is the repetition this exists to stop.
      return task.acknowledged ? state : next({ acknowledged: ev.line })
    case 'task_started':
    case 'progress_changed': {
      if (isFinal(task.status)) return state
      const last = task.steps[task.steps.length - 1]
      // Progress means a change of state: the same step reported again is not news.
      if (last && last.label === ev.label && last.source === ev.source) return state
      const step = { label: ev.label, source: ev.source, at: ev.at }
      return next({ status: 'working', steps: [...task.steps, step].slice(-8) })
    }
    case 'answer_streaming':
      if (isFinal(task.status) || task.status === 'awaiting_confirmation') return state
      return next({ status: 'answering' })
    case 'result_ready':
      if (task.status === 'failed') return state
      return next({ status: task.status === 'awaiting_confirmation' ? task.status : 'ready', resultId: ev.resultId })
    case 'presentation_started':
      return next({ resultId: ev.resultId })
    case 'confirmation_required':
      return next({ status: 'awaiting_confirmation', resultId: ev.resultId, operation: ev.operation })
    case 'action_succeeded':
      // Success is only ever the answer to a confirmation that was waiting.
      if (task.status !== 'awaiting_confirmation') return state
      return next({ status: 'succeeded', operation: ev.operation, error: null })
    case 'action_failed':
      return next({ status: 'failed', error: ev.reason })
    case 'cancelled':
      if (isFinal(task.status)) return state
      return next({ status: 'cancelled' })
  }
}

/** The line under the core that says what is really happening, or ''. */
export function activityLine(task: Task | null): string {
  if (!task) return ''
  switch (task.status) {
    case 'received':
      return 'Understanding the request'
    case 'working':
      return task.steps[task.steps.length - 1]?.label ?? 'Working'
    case 'answering':
      return task.steps.length ? `${task.steps[task.steps.length - 1].label} · answering` : 'Answering'
    case 'ready':
      return ''
    case 'awaiting_confirmation':
      return 'Waiting for your confirmation'
    case 'succeeded':
      return task.operation ? `Done · ${task.operation}` : 'Done'
    case 'failed':
      return task.error ? `Failed · ${task.error}` : 'Failed'
    case 'cancelled':
      return 'Stopped'
  }
}

/**
 * What a tool genuinely being run is called on screen. Built from the tool's
 * own name, never invented: an unrecognised tool is shown by that name.
 */
export function progressLabel(tool: string): string {
  // Names arrive raw (WebSearch, mcp__jarvis_eyes__look) or prettified by the
  // bridge client (jarvis_eyes · look); the tool part is what is matched.
  const t = tool.toLowerCase().replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '')
  const part = (t.split(' · ')[1] ?? t).replace(/_/g, ' ').trim()
  if (/^show visuals$/.test(part)) return 'Finding reference pictures'
  if (/^garage action$/.test(part) || /\bgarage\b/.test(t)) return 'Checking garage records'
  if (/^open website$/.test(part)) return 'Opening the site'
  if (/^(?:websearch|web search)$/.test(part)) return 'Searching the web'
  if (/^(?:webfetch|web fetch)$/.test(part)) return 'Reading the page'
  if (/^chrome (?:navigate|new tab)$/.test(part)) return 'Opening the page in the browser'
  if (/^chrome (?:read page|page text|find|screenshot)$/.test(part)) return 'Reading the page'
  if (/^chrome\b/.test(part)) return 'Working in the browser'
  if (/^(?:look|watch)$/.test(part)) return 'Looking through the camera'
  if (/^(?:blade|display)$/.test(part)) return 'Preparing the display'
  if (/^probe url$/.test(part)) return 'Checking the link'
  if (/^ui (?:theme|reactor|orbit|chrome|effect|screen|reset)$/.test(part)) return 'Adjusting the display'
  const pretty = tool.replace(/^mcp__/, '').replace(/__/g, ' · ').replace(/_/g, ' ').trim()
  return pretty ? `Running ${pretty}` : 'Working'
}
