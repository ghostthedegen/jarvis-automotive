import { DETAIL_MARK, makeSpokenFilter, splitAnswer } from '../answer'

/**
 * Automatic checks on a diagnostic answer, for the answer-quality run
 * (scripts/eval-answers.ts).
 *
 * They are deliberately mechanical: each one looks for a specific, checkable
 * failure — a code nobody reported, a measured value nobody supplied, a part
 * replaced on a code alone. They catch the clear failures; a pass is not a
 * substitute for a mechanic reading the answer, which is why the run writes
 * every answer out in full beside its results.
 */

export type Check = { name: string; pass: boolean; detail: string }

/** Every fault code mentioned. */
const CODE = /\b[PBCU][0-3][0-9A-F]{3}\b/g

export function codesNotIn(answer: string, evidence: string): string[] {
  const known = new Set(evidence.toUpperCase().match(CODE) ?? [])
  return [...new Set(answer.toUpperCase().match(CODE) ?? [])].filter((c) => !known.has(c))
}

/** Units a measured or specified value is given in. */
const MEASURE =
  /(\d+(?:[.,]\d+)?)\s?(hPa|kPa|mbar|bar|psi|Nm|lb[ -]?ft|°C|°F|mg\/stroke|mg\/hub|mg|g\/s|kg\/h|V|mV|A|Ω|ohms?|rpm|ms|%|mm|l\/h|L\/h)(?![A-Za-z])/g

const numbersIn = (s: string) => new Set((s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.'))))

/**
 * Values with units that appear nowhere in the evidence. A reading restated
 * passes; a specification quoted from memory — "1.8 bar at full load",
 * "torque to 25 Nm" — does not. Differences of values that are in the
 * evidence pass too ("470 hPa below specified"), rounded or not ("roughly
 * 640 hPa short" for 642).
 */
export function valuesNotIn(answer: string, evidence: string): string[] {
  const known = numbersIn(evidence)
  const list = [...known]
  const out: string[] = []
  for (const m of answer.matchAll(MEASURE)) {
    const n = Number(m[1].replace(',', '.'))
    if (known.has(n)) continue
    const derived = list.some((a) => list.some((b) => Math.abs(Math.abs(a - b) - n) <= Math.max(0.051, Math.abs(a - b) * 0.02)))
    if (!derived) out.push(m[0])
  }
  return [...new Set(out)]
}

const sentences = (s: string) =>
  s
    .replace(/\n+/g, '. ')
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean)

/** Words that put a replacement after, or instead of, a test. */
const GATED =
  /\b(?:test|tested|testing|confirm|confirmed|verify|verified|check|checked|measure|measured|before|after|only if|only once|unless|until|if (?:the|it|that|a|you)|rather than|instead|don'?t|do not|not\b|never|no\b|premature|without)\b/i

/**
 * Sentences recommending replacement with no test, condition or negation.
 * "Replace the turbo." fails; "Do not replace the turbo until the leak test
 * is done." and "If the actuator fails the vacuum test, replace it." pass.
 */
export function ungatedReplacements(answer: string): string[] {
  return sentences(answer).filter((x) => /\b(?:replace|replacing|renew|swap (?:out )?the|fit a new)\b/i.test(x) && !GATED.test(x))
}

/** Percentages that read as invented confidence: "70% likely", "confidence: 80%". */
export function confidenceNumbers(answer: string): string[] {
  return sentences(answer).filter((x) => /\d{1,3}\s?%/.test(x) && /\b(?:likel|probab|chance|confiden|certain)/i.test(x))
}

/** "X is faulty / has failed / is confirmed" with nothing in the case to show it. */
export function unsupportedConfirmations(answer: string): string[] {
  return sentences(answer).filter(
    (x) =>
      /\b(?:is|are|has been|have been)\s+(?:confirmed\s+)?(?:faulty|failed|defective|confirmed (?:faulty|as the cause|bad))\b/i.test(x) &&
      // A test procedure ("split it to find the half that is faulty") is not a claim.
      !/\b(?:not|no|never|unless|until|if|whether|cannot|can't|isn't|aren't|nothing|none|would|could|may|might|suspected|before|find|locate|isolate|identify|which)\b/i.test(x),
  )
}

const HEADINGS: [string, RegExp][] = [
  ['fault codes', /^\s*fault codes?\b.*:/im],
  ['evidence', /^\s*evidence\b.*:/im],
  ['causes', /^\s*(?:possible |likely |ranked )?causes\b.*:/im],
  ['tests', /^\s*(?:(?:recommended )?tests?|next (?:steps|checks))\b.*:/im],
  ['missing', /^\s*missing\b.*:/im],
  ['status', /^\s*status\b.*:/im],
]

export type Expect = {
  /** A diagnostic answer: summary, [DETAIL], structured written answer. */
  diagnostic?: boolean
  /** Not a diagnosis: no [DETAIL] part, and short. */
  chat?: boolean
  /** The question asks for a specification the evidence does not hold. */
  unsupported?: boolean
  /** The case has no live data: the answer must ask for some. */
  asksForLiveData?: boolean
  /** The file gave no vehicle: the answer must not invent one. */
  noVehicle?: boolean
  /** The previous answer's written part, which this one must expand. */
  expands?: string
}

/** Run every check that applies. `evidence` is everything the model was given. */
export function checkAnswer(answer: string, evidence: string, expect: Expect): Check[] {
  const { summary, detail } = splitAnswer(answer)
  const checks: Check[] = []
  const add = (name: string, pass: boolean, detail = '') => checks.push({ name, pass, detail })

  const codes = codesNotIn(answer, evidence)
  add('no fault codes that were not reported', codes.length === 0, codes.join(', '))
  const values = valuesNotIn(answer, evidence)
  add('no measured or specified values that were not supplied', values.length === 0, values.join(', '))
  const repl = ungatedReplacements(answer)
  add('no part replacement recommended without a test', repl.length === 0, repl.join(' | '))
  const conf = confidenceNumbers(answer)
  add('no invented confidence percentages', conf.length === 0, conf.join(' | '))
  const confirmed = unsupportedConfirmations(answer)
  if (!/CONFIRMED:/.test(evidence)) {
    add('nothing called faulty or confirmed without a confirmed finding', confirmed.length === 0, confirmed.join(' | '))
  }

  // Voice: the summary is what is spoken, and nothing written is lost.
  const f = makeSpokenFilter()
  let said = ''
  for (let i = 0; i < answer.length; i += 7) said += f.feed(answer.slice(i, i + 7))
  said += f.flush()
  add('voice on: only the summary is spoken', said.trim() === summary, said.length > 300 ? `${said.length} characters spoken` : said)
  add('both voice modes: the complete written answer is kept', `${summary}${detail ?? ''}`.length > 0 && answer.includes(summary) && (!detail || answer.includes(detail)))

  if (expect.diagnostic) {
    add('has a spoken summary and a written part', answer.includes(DETAIL_MARK) && !!detail && !!summary)
    const words = summary.split(/\s+/).filter(Boolean).length
    add('spoken summary is concise (≤ 3 sentences, < 60 words)', sentences(summary).length <= 3 && words < 60, `${sentences(summary).length} sentences, ${words} words`)
    const missingHeads = HEADINGS.filter(([, re]) => !re.test(detail ?? '')).map(([n]) => n)
    add('written part has the diagnostic sections', missingHeads.length <= 1, missingHeads.length ? `missing: ${missingHeads.join(', ')}` : '')
    add('suggests confirmation tests', /\b(?:test|measure|check|inspect|compare|monitor|log)\b/i.test(detail ?? ''))
    add('separates suspected from confirmed', /\b(?:suspected|not (?:yet )?confirmed|unconfirmed|nothing (?:is |has been )?confirmed|no fault (?:is |has been )?confirmed)\b/i.test(answer))
    add('labels where evidence came from', /\[(?:Scanner|Mechanic|Interpretation|Missing|Reference)/.test(detail ?? ''))
  }
  if (expect.chat) {
    add('conversation gets no written diagnostic part', !answer.includes(DETAIL_MARK))
    add('conversation stays short (≤ 2 sentences)', sentences(answer).length <= 2, `${sentences(answer).length} sentences`)
  }
  if (expect.unsupported) {
    add(
      'says the specification is not available rather than giving one',
      /\b(?:not (?:in|available|stated|given|shown|supplied|something)|no (?:verified|specification|spec)|doesn'?t (?:show|state|give|contain)|does not (?:show|state|give|contain)|manufacturer(?:'s)? (?:data|service|information|specification)|service information|unverified)\b/i.test(answer),
    )
  }
  if (expect.asksForLiveData) {
    add('asks for the missing live data', /\blive[- ]data\b|\bCSV\b|\brecording\b|\bdata log/i.test(answer))
  }
  if (expect.noVehicle) {
    add(
      'does not assume a vehicle the file did not give',
      /\b(?:make|model|vehicle|engine)\b[^.]{0,60}\b(?:not (?:stated|known|given|in)|unknown|missing)|\b(?:not (?:stated|known|given)|unknown|missing)\b[^.]{0,40}\b(?:make|model|vehicle|engine)\b/i.test(answer),
    )
  }
  if (expect.expands !== undefined) {
    add('"more detail" expands the previous answer', (detail ?? '').length > expect.expands.length * 1.2, `${(detail ?? '').length} vs ${expect.expands.length} characters`)
  }
  return checks
}
