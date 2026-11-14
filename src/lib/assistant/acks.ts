/**
 * What JARVIS says while work is under way, and when. Every line answers a
 * real event: a tool starting, or the model still working with nothing to
 * show after a couple of seconds. One acknowledgement per reply, and at most
 * one update when a long job genuinely moves on to a new step. Nothing is
 * said once the answer has begun, and nothing is ever said on a schedule to
 * make it look busy.
 */

/** Work still going after this long, with nothing said or shown, is acknowledged. */
export const SLOW_ACK_MS = 2500

/** A new step this long after the acknowledgement may get one update. */
export const PROGRESS_AFTER_MS = 8000

export type Acks = {
  /** The answer has started: from now on, nothing but the answer. */
  answering: () => void
  /** A tool really started. `line` is the acknowledgement for it, `step` what it is doing. */
  tool: (line: string, step: string) => void
  /** The slow-ack moment arrived with the work still pending. */
  slow: (line: string) => void
  /** What was said, for tests and the trace. */
  said: () => string[]
}

export function createAcks(say: (line: string, kind: 'ack' | 'progress') => void, now: () => number = Date.now): Acks {
  let answering = false
  let acked = false
  let ackAt = 0
  let updated = false
  let lastStep = ''
  const said: string[] = []
  const speak = (line: string, kind: 'ack' | 'progress') => {
    said.push(line)
    say(line, kind)
  }
  const ack = (line: string) => {
    if (answering || acked) return
    acked = true
    ackAt = now()
    speak(line, 'ack')
  }
  return {
    answering: () => void (answering = true),
    tool(line, step) {
      if (answering) return
      if (!acked) {
        lastStep = step
        ack(line)
        return
      }
      // A different step, well after the acknowledgement, and only once.
      // Unnamed tools ("Running …") are not worth saying out loud.
      if (updated || step === lastStep || now() - ackAt < PROGRESS_AFTER_MS || /^Running\b|^Working$/.test(step)) return
      updated = true
      lastStep = step
      speak(`Still on it. ${step}.`, 'progress')
    },
    slow: (line) => ack(line),
    said: () => [...said],
  }
}
