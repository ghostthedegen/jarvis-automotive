/**
 * One turn at a time on the agent session.
 *
 * Every frame the bridge sends is tagged with the id of the question being
 * answered, and that tag is whatever question was adopted last. So a new
 * question must not be adopted while an older turn can still emit: its
 * remaining text, or its result, would be tagged with the new id and read as
 * the new answer.
 *
 * A turn is running from adoption until its result arrives — the only place a
 * turn is genuinely over. The browser often finishes with a turn before the
 * bridge does (the answer is handed back once the pictures are requested), and
 * a barge-in only asks the session to stop. Either way the next question
 * waits here:
 *
 *   still finishing normally — up to the tail cap, then it is told to stop;
 *   told to stop — up to the stop cap for its result;
 *   still nothing — the question is refused, and the stuck turn is written
 *   off so the one after goes ahead. A turn that never reports must not
 *   wedge the conversation.
 *
 * The session emits exactly one result per turn, in order, so the next
 * result after a write-off is the stuck turn's: finish() says so, and the
 * bridge drops it rather than let it end the answer now running. Text the
 * stuck turn streams after a write-off cannot be told apart on the wire;
 * that only happens if the session ignores an interrupt for longer than both
 * caps together.
 */

export function makeTurnGate({ interrupt, tailCapMs = 20_000, stopCapMs = 5_000, warn = () => {} }) {
  let running = false
  let interrupted = false
  /** Turns written off whose results have not arrived yet. */
  let writtenOff = 0
  let finishers = []

  const finished = () => new Promise((resolve) => finishers.push(resolve))
  /** Resolves true if the cap ran out before the turn finished. */
  const timedOut = (done, ms) =>
    new Promise((resolve) => {
      const t = setTimeout(() => resolve(true), ms)
      done.then(() => {
        clearTimeout(t)
        resolve(false)
      })
    })

  return {
    isRunning: () => running,
    /** A question has been adopted and is about to run. */
    adopt() {
      running = true
      interrupted = false
    },
    /**
     * A result arrived. False when it belongs to a turn already written off,
     * which must not end the turn now running.
     */
    finish() {
      if (writtenOff > 0) {
        writtenOff--
        return false
      }
      running = false
      interrupted = false
      for (const f of finishers.splice(0)) f()
      return true
    },
    /** The session was asked to stop the turn in flight. */
    interrupted() {
      if (running) interrupted = true
    },
    /** Resolves when the running turn finishes. */
    finished,
    /**
     * Wait until the next question may be adopted. True when it may; false
     * when the old turn would not stop and the question must be refused.
     */
    async clear() {
      if (!running) return true
      const done = finished()
      if (!interrupted) {
        if (!(await timedOut(done, tailCapMs)) || !running) return true
        warn('previous turn still running after the tail cap — interrupting it before the next question')
        interrupted = true
        // Not awaited: the stop deadline runs from the request, so an
        // interrupt that never settles cannot hold the question for ever.
        try {
          Promise.resolve(interrupt()).catch(() => {})
        } catch {
          /* the cap below still applies */
        }
      }
      if (!(await timedOut(done, stopCapMs)) || !running) return true
      warn('interrupted turn did not report; refusing the next question rather than mixing answers')
      running = false
      interrupted = false
      writtenOff++
      return false
    },
  }
}
