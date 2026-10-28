/**
 * What of a turn's text is actually passed on to be spoken.
 *
 * The persona answers first and puts the panel or the pictures up after, so
 * nobody waits in silence while markup is written. The model is told that the
 * turn ends there, and measured, it sometimes says the answer again anyway —
 * "Sixty miles an hour, sir. … Sixty on the motorway, sir." So once he has
 * spoken and then reached for a presentation tool, anything further is
 * withheld, unless real work (any other tool) happens in between, in which
 * case there is something new to say.
 *
 * If the model reverts to the old order — panel first, then the answer —
 * nothing has been said when the panel goes up, so nothing is withheld: the
 * worst case is the old behaviour, never silence.
 *
 * The exception is the written part of a diagnostic answer. It is marked by
 * a [DETAIL] line and is shown, not spoken, so it is never a repeat of what
 * was said: when it turns up after the panel, it is let through from the
 * marker on, and only the repeated speech before the marker stays withheld.
 *
 * The other half is joining: text from separate content blocks arrives with no
 * space between, and "carriageway.Sixty" is neither readable nor a sentence
 * boundary the speaker can cut on.
 */

export const PRESENTATION = new Set(['mcp__jarvis__display', 'mcp__jarvis_auto__show_visuals'])

/** Kept in step with DETAIL_MARK in src/lib/answer.ts. */
export const DETAIL_MARK = '[DETAIL]'

export function makeSpeechGate() {
  let spoke = false
  let quiet = false
  let joined = true
  let withheld = 0
  /** Text withheld since he went quiet, searched for the written part. */
  let held = ''

  return {
    /** A new text block is starting. */
    textBlock() {
      joined = false
    },
    /** A delta of text. Returns what to send, or null to withhold it. */
    text(delta) {
      if (quiet) {
        held += delta
        const at = held.indexOf(DETAIL_MARK)
        if (at === -1) {
          withheld += delta.length
          return null
        }
        // Count only what stays withheld: the repeat before the marker.
        withheld += delta.length - (held.length - at)
        const written = held.slice(at)
        held = ''
        quiet = false
        joined = true
        return `\n\n${written}`
      }
      const gap = spoke && !joined ? '\n\n' : ''
      spoke = true
      joined = true
      return gap + delta
    },
    /**
     * A tool call is starting. True when this call is the one that ends his
     * speech for the turn — the answer has been given and only the panel or
     * the pictures are left — so the browser can stop waiting on the rest.
     */
    tool(name) {
      if (PRESENTATION.has(name)) {
        if (spoke && !quiet) {
          quiet = true
          held = ''
          return true
        }
      } else {
        quiet = false
        held = ''
      }
      return false
    },
    /** Characters withheld this turn. */
    withheld: () => withheld,
    reset() {
      spoke = false
      quiet = false
      joined = true
      withheld = 0
      held = ''
    },
  }
}
