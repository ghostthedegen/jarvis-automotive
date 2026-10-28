/**
 * A diagnostic answer has two audiences: the ear and the eye.
 *
 * The persona is built for speech — two sentences, no lists — and that is the
 * right answer to "what's the weather". It is the wrong answer to "P0299 and
 * P0401 on a 320d, where do I start": a mechanic needs the evidence, the
 * ranked causes, the tests in order and what is missing, and nobody should
 * have to listen to that read out at the bench.
 *
 * So a diagnostic answer is written in two parts. The spoken summary comes
 * first, then a line holding only DETAIL_MARK, then the full written answer.
 * Everything is shown; only the summary is spoken, unless the mechanic asks
 * for the whole thing aloud. Nothing written is ever dropped to make the
 * spoken part shorter — the split decides what is SAID, never what is KEPT.
 *
 * Pure text handling, no audio and no DOM, so all of it is tested directly.
 */

/** The line that separates the spoken summary from the written answer. */
export const DETAIL_MARK = '[DETAIL]'

export type AnswerParts = { summary: string; detail: string | null }

/** The spoken summary and the written detail of a finished answer. */
export function splitAnswer(text: string): AnswerParts {
  const i = text.indexOf(DETAIL_MARK)
  if (i === -1) return { summary: text.trim(), detail: null }
  return {
    summary: text.slice(0, i).trim(),
    detail: text.slice(i + DETAIL_MARK.length).trim() || null,
  }
}

/** The answer as plain text for copying or saving: the marker becomes a gap. */
export function plainAnswer(text: string): string {
  const { summary, detail } = splitAnswer(text)
  return detail ? `${summary}\n\n${detail}` : summary
}

/**
 * Written structure starting a line: a heading, a bullet, a numbered step.
 * A model that forgets the marker and goes straight into a list has started
 * the written part, and reading a list aloud is exactly what this prevents.
 */
const STRUCTURE = /\n[ \t]*(?:#{1,6}[ \t]|[-*•][ \t]|\d{1,2}[.)][ \t]|[A-Z][A-Za-z /&-]{2,40}:[ \t]*\n)/

/** How much of a new line must arrive before it can be told apart from structure. */
const LINE_LOOKAHEAD = 4

/**
 * What of a streaming answer should be spoken.
 *
 * Fed the deltas as they arrive, it hands back the text that is safe to speak
 * now and holds back only what could still turn out to be the start of the
 * marker or of a list. Once the written part has begun it hands back nothing
 * more: the rest of the answer is for the screen.
 */
export function makeSpokenFilter() {
  let pending = ''
  let past = false

  const holdBack = (s: string): number => {
    // A partial marker at the very end: "[DET".
    for (let k = Math.min(DETAIL_MARK.length - 1, s.length); k > 0; k--) {
      if (DETAIL_MARK.startsWith(s.slice(-k))) return k
    }
    // The line in progress, if it could still turn out to be a heading or a
    // bullet. The start of the answer counts as a new line.
    const nl = s.lastIndexOf('\n')
    const line = s.slice(nl + 1)
    if (line.length <= LINE_LOOKAHEAD) return line.length
    if (line.length <= 44 && /^[ \t]*[A-Z][A-Za-z /&-]*:?[ \t]*$/.test(line) && (nl !== -1 || s.length <= 44)) {
      return line.length
    }
    return 0
  }

  return {
    /** Text from this delta that can be spoken now. */
    feed(delta: string): string {
      if (past) return ''
      pending += delta
      const mark = pending.indexOf(DETAIL_MARK)
      // The start of the answer is the start of a line too.
      const struct = STRUCTURE.exec(`\n${pending}`)
      const cut = Math.min(mark === -1 ? Infinity : mark, struct ? Math.max(0, struct.index - 1) : Infinity)
      if (cut !== Infinity) {
        past = true
        const out = pending.slice(0, cut)
        pending = ''
        return out
      }
      const keep = holdBack(pending)
      const out = pending.slice(0, pending.length - keep)
      pending = pending.slice(pending.length - keep)
      return out
    },
    /** The answer has ended: whatever was held back, if it was still speech. */
    flush(): string {
      if (past) return ''
      const out = pending
      pending = ''
      return out.replace(/\[D?E?T?A?I?L?$/, '')
    },
    /** True once the written part has begun. */
    pastSummary: () => past,
  }
}

/**
 * The written answer as something that can be read aloud, for when the
 * mechanic asks for all of it.
 *
 * Headings become short sentences, list items become sentences, and the
 * report locations ("p2 L14", "row 7") and source tags are dropped: they are
 * for the eye checking the printout, and "pee two ell fourteen" helps nobody.
 */
export function speakable(text: string): string {
  const { summary, detail } = splitAnswer(text)
  const body = [summary, detail ?? ''].filter(Boolean).join('\n')
  return body
    .split('\n')
    .map((line) =>
      line
        .replace(/\[(?:scanner|scan|mechanic|technician|reference|ref|interpretation|ai|missing|unverified)[^\]]*\]/gi, '')
        .replace(/\((?:p\d+ L\d+|row \d+)(?:[,;]\s*(?:p\d+ L\d+|row \d+))*\)/gi, '')
        .replace(/\b(?:p\d+ L\d+|row \d+)\b/gi, '')
        .replace(/^\s*#{1,6}\s*/, '')
        .replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '')
        .replace(/\s+([,.;:])/g, '$1')
        .trim(),
    )
    .filter(Boolean)
    .map((line) => (/[.!?:]$/.test(line) ? line.replace(/:$/, '.') : `${line}.`))
    .join(' ')
}

// ---------------------------------------------------------------------------
// Answer detail
// ---------------------------------------------------------------------------

export type AnswerDetail = 'quick' | 'professional' | 'deep'

export const ANSWER_DETAILS: readonly { value: AnswerDetail; label: string; hint: string }[] = [
  { value: 'quick', label: 'Quick', hint: 'The likely direction, the first test and what is missing' },
  { value: 'professional', label: 'Professional', hint: 'The full structured diagnostic answer' },
  { value: 'deep', label: 'Deep Analysis', hint: 'Every supported cause, test branches and interpretation' },
]

export const DEFAULT_DETAIL: AnswerDetail = 'professional'

const TAG_NAME: Record<AnswerDetail, string> = {
  quick: 'Quick',
  professional: 'Professional',
  deep: 'Deep Analysis',
}

/** The one-line tag the prompt's answer-detail rules key on. */
export function detailTag(detail: AnswerDetail, oneOff = false): string {
  return oneOff
    ? `[ANSWER DETAIL: ${TAG_NAME[detail]} — for this answer only, then back to the mechanic's setting]`
    : `[ANSWER DETAIL: ${TAG_NAME[detail]}]`
}

/**
 * When to remind the model of the detail setting.
 *
 * The rules live once in the system prompt; the per-turn tag is one short
 * line. On the bridge the conversation remembers, so it goes when the setting
 * changes and again after a one-off. On the direct path history is threaded
 * as plain questions, so it goes every turn — still only a line.
 */
export function makeDetailTracker() {
  let told: AnswerDetail | null = null
  return {
    take(detail: AnswerDetail, always: boolean, oneOff: AnswerDetail | null = null): string {
      if (oneOff) {
        // The next turn must hear the real setting again.
        told = null
        return detailTag(oneOff, true)
      }
      if (!always && told === detail) return ''
      told = detail
      return detailTag(detail)
    },
    /** The question carrying the tag never arrived, or the conversation is new. */
    forget() {
      told = null
    },
  }
}

// ---------------------------------------------------------------------------
// "More detail" and "read it all out"
// ---------------------------------------------------------------------------

/** Courtesy and address that do not change what is being asked. */
const COURTESY = /\b(?:please|sir|jarvis|hey|hi|ok(?:ay)?|now|then|thanks|thank you|mate)\b/gi

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(COURTESY, ' ')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const POLITE = String.raw`(?:(?:can|could|would|will) you |i(?:'d)? (?:want|need|like) |give me |let me (?:have|hear) )?`
const ABOUT = String.raw`(?: (?:on|about|of|for) (?:that|this|it|the (?:last|previous) (?:one|answer)))?`

const EXPAND = new RegExp(
  String.raw`^${POLITE}(?:` +
    [
      String.raw`(?:a |some |much )?more (?:detail|details|depth|information|info)`,
      String.raw`(?:go|dig) (?:deeper|further|into (?:it|that) (?:more|further|properly))`,
      String.raw`(?:a |the )?(?:deep|deeper|full|detailed|in depth|in-depth) (?:analysis|breakdown|answer|version|explanation|detail|details)`,
      String.raw`(?:expand|elaborate)`,
      String.raw`tell me more`,
      String.raw`explain (?:that|it|this)?\s?(?:in (?:more |full )?detail|properly|fully|in full|in depth)`,
      String.raw`(?:break (?:it|that) down|the long version)`,
    ].join('|') +
    String.raw`)${ABOUT}$`,
)

const READ_VERB = String.raw`(?:read|say|speak|talk me through)`
const READ_OBJECT = String.raw`(?:(?:the |that |your |all |it |it all |everything|the whole (?:thing|answer|explanation)|the rest)\s?)*(?:full |whole |entire |complete |detailed |written )?(?:answer|explanation|analysis|detail|details|thing|rest|lot|everything|it|that|all)?`
const READ_FULL = new RegExp(
  String.raw`^${POLITE}${READ_VERB} (?:me |it |out |back )*${READ_OBJECT}(?: (?:out|aloud|out loud|in full|to me|back|all))*$`,
)

/** Did they ask for the whole written answer, or just a nudge to it? */
const WANTS_ALL = /\b(?:full|whole|entire|complete|everything|all|rest|in full|aloud|out loud|detail|details|detailed)\b/

export type DetailRequest = 'expand' | 'read-full'

/**
 * A short request about the previous answer, recognised so the mechanic does
 * not have to repeat the question: "more detail", "go deeper", "read the full
 * explanation aloud". Anything that names something new — "tell me more about
 * the EGR valve" — is a question in its own right and is not caught here.
 */
export function detailRequest(said: string): DetailRequest | null {
  const t = squash(said)
  if (!t || t.split(' ').length > 9) return null
  if (READ_FULL.test(t) && WANTS_ALL.test(t)) return 'read-full'
  if (EXPAND.test(t)) return 'expand'
  return null
}

/** What is sent for "more detail": the previous answer, in full, at Deep Analysis. */
export const EXPAND_PROMPT =
  'Give the Deep Analysis of your previous diagnostic answer: the same question and the same evidence, ' +
  'in full detail. Do not repeat the question back, and add nothing the evidence does not support.'
