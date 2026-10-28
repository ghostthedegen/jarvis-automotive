/**
 * Where a turn's time went, from the end of the user's sentence to the end of
 * JARVIS's answer.
 *
 * "He's slow" has half a dozen possible causes — the endpointing wait, the
 * transcriber, Claude Code's start-up, the model's reasoning, a tool, the
 * voice — and from the outside they all feel the same. Each turn records a
 * trace of marks on one clock (performance.now), and the bridge adds its own
 * measurements as durations, so the two clocks never have to agree.
 *
 * Like the other diagnostics records this is plain mutable state published on
 * `window.__timing`, read by the panel on a poll: observing the loop must not
 * change its timing.
 */

export type Mark =
  /** The user stopped making sound (the last loud frame, or last recognised word). */
  | 'speechEnd'
  /** The last transcript of the utterance came back from the recogniser. */
  | 'transcript'
  /** The endpointer decided the thought was finished and handed it on. */
  | 'endpoint'
  /** The question went down the socket (or was answered locally). */
  | 'sent'
  /** The first word of the answer arrived from the bridge. */
  | 'firstText'
  /** That word has been painted. */
  | 'firstShown'
  /** Any sound from the turn — a "working on it" filler counts; it is what is heard. */
  | 'firstAudio'
  /** The first sound of the answer itself. */
  | 'answerAudio'
  /** The bridge reported the turn finished. */
  | 'textDone'
  /** The last of the answer has been spoken. */
  | 'audioDone'

/** What the bridge measured on its side. Durations from when it received the question. */
export type BridgeTiming = {
  profile?: string
  why?: string
  model?: string
  effort?: string
  began?: number | null
  firstEvent?: number | null
  firstText?: number | null
  done?: number | null
  apiMs?: number | null
  apiCalls?: number
  turns?: number | null
  tools?: { name: string; ms: number | null }[]
  inputTokens?: number | null
  cacheRead?: number | null
  cacheWrite?: number | null
  outputTokens?: number | null
}

export type Trace = {
  seq: number
  said: string
  /** 'model' went to Claude; 'local' was answered here without a model call. */
  route: 'model' | 'local'
  marks: Partial<Record<Mark, number>>
  bridge?: BridgeTiming
  /** The turn was cut off or superseded before it finished. */
  abandoned?: boolean
}

const KEEP = 12

export const timing = {
  /** Most recent first. */
  traces: [] as Trace[],
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__timing = timing
}

const now = () => performance.now()

let seq = 0
let current: Trace | null = null

/**
 * Voice marks land before the turn exists — the sentence is finished and
 * transcribed before anyone knows it will be a question. They wait here and
 * are claimed by the turn they belong to, or go stale.
 */
const pending: Partial<Record<'speechEnd' | 'transcript' | 'endpoint', number>> = {}

/** A spoken turn starts this long after its endpoint at most; older marks belong to nothing. */
const CLAIM_MS = 1000

export function noteVoice(mark: 'speechEnd' | 'transcript' | 'endpoint', at = now()): void {
  pending[mark] = at
}

/** Start a new turn's trace. Voice marks are claimed if they belong to it. */
export function beginTrace(said: string, route: Trace['route'] = 'model'): Trace {
  if (current && !current.marks.audioDone) current.abandoned = true
  const t: Trace = { seq: ++seq, said, route, marks: {} }
  const endpoint = pending.endpoint
  if (endpoint != null && now() - endpoint < CLAIM_MS) {
    t.marks.endpoint = endpoint
    // Never a speech end or transcript from after the endpoint they led to.
    if (pending.transcript != null && pending.transcript <= endpoint) t.marks.transcript = pending.transcript
    if (pending.speechEnd != null && pending.speechEnd <= endpoint) t.marks.speechEnd = pending.speechEnd
  }
  delete pending.speechEnd
  delete pending.transcript
  delete pending.endpoint
  current = t
  timing.traces.unshift(t)
  if (timing.traces.length > KEEP) timing.traces.length = KEEP
  return t
}

/** Record a mark on a trace, first occurrence only. */
export function mark(t: Trace | null | undefined, m: Mark, at = now()): void {
  if (!t || t.marks[m] != null) return
  t.marks[m] = at
}

export function attachBridge(t: Trace | null | undefined, b: BridgeTiming): void {
  if (t) t.bridge = b
}

/** Milliseconds between two marks, or null if either is missing. */
export function span(t: Trace, from: Mark, to: Mark): number | null {
  const a = t.marks[from]
  const b = t.marks[to]
  return a == null || b == null ? null : Math.round(b - a)
}

/**
 * The turn's latency, broken into the stages worth naming. Each is null when
 * the turn had no such stage — a typed question has no speech end.
 */
export function stages(t: Trace) {
  const b = t.bridge
  // The bridge's durations start when it received the question, which is the
  // client's 'sent' give or take a localhost hop.
  return {
    /** Silence waited out before the turn was declared over. */
    endpointing: span(t, 'speechEnd', 'endpoint'),
    /** Speech end to the last transcript (overlaps endpointing). */
    transcription: span(t, 'speechEnd', 'transcript'),
    /** Hand-off to the socket. */
    handoff: span(t, 'endpoint', 'sent'),
    /** Profile switch and queueing behind an interrupt, on the bridge. */
    bridgeQueue: b?.began ?? null,
    /** Claude Code start-up plus the API's time to first byte. */
    firstByte: b?.firstEvent != null && b?.began != null ? b.firstEvent - b.began : null,
    /** Reasoning and tool calls before the first word. */
    toFirstWord: b?.firstText != null && b?.firstEvent != null ? b.firstText - b.firstEvent : null,
    /** Sent to first word arriving, as the browser saw it. */
    firstText: span(t, 'sent', 'firstText'),
    /** Arrival to paint. */
    display: span(t, 'firstText', 'firstShown'),
    /** First word to the first sound of the answer. */
    voice: span(t, 'firstText', 'answerAudio'),
    /** End of speech (or send, if typed) to the first sound — what it feels like. */
    perceived: span(t, t.marks.speechEnd != null ? 'speechEnd' : 'sent', 'firstAudio'),
    /** End of speech (or send) to the first sound of the answer itself. */
    toAnswer: span(t, t.marks.speechEnd != null ? 'speechEnd' : 'sent', 'answerAudio'),
    total: span(t, t.marks.speechEnd != null ? 'speechEnd' : 'sent', 'audioDone'),
  }
}
