import { addressOf, type OwnerProfile } from './owner'

/**
 * How JARVIS addresses the person he works for.
 *
 * A name used in every line stops sounding like a name and starts sounding
 * like a script, and "sir" on everything is a butler, not an assistant. So the
 * name is used where a person would use it: the first greeting, coming back
 * after a long break, a warning, a correction, a question that matters, a
 * finished job, and now and then otherwise. Never twice in one reply.
 *
 * The AI model never addresses anyone: it is told not to, and anything that
 * slips through is taken out here. The name is put back, when it is wanted,
 * on this computer, so it never has to be sent anywhere.
 */

export type Moment =
  | 'greeting'
  | 'idle-return'
  | 'warning'
  | 'correction'
  | 'clarify'
  | 'completion'
  | 'ack'
  | 'routine'

/** A break this long and the next reply is a return, worth a name. */
export const LONG_IDLE_MS = 30 * 60_000

const IMPORTANT: Moment[] = ['warning', 'correction', 'clarify', 'completion']

/** Replies that must pass since the name was last used, per frequency. */
const GAPS: Record<OwnerProfile['nameFrequency'], { important: number; routine: number }> = {
  rarely: { important: Infinity, routine: Infinity },
  naturally: { important: 2, routine: 6 },
  frequently: { important: 1, routine: 3 },
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every way of addressing someone that the speech must not carry unasked. */
function vocatives(extra: string[], keep: string): string {
  const k = keep.toLowerCase()
  const words = ['sir', 'boss', ...extra].filter((w) => w && w.toLowerCase() !== k).map(esc)
  return `(?:${words.join('|')})`
}

const PUNCT_AFTER = String.raw`(?=\s*(?:[.!?,;:—–]|$))`

/**
 * Takes out "sir", "boss" and the given names where they are used to address
 * someone, and leaves them where they are part of the sentence: "Sir Isaac",
 * "Alex's car" and "the boss's van" are untouched. `keep` is spared: the
 * address this person has chosen, in a line that is allowed to use it.
 */
export function stripAddress(text: string, names: string[] = [], keep = ''): string {
  const v = vocatives(names, keep)
  let out = text
    // A line that was nothing but the address: "Sir?" becomes "Yes?".
    .replace(new RegExp(String.raw`^\s*${v}\s*([?.!])\s*$`, 'iu'), (_, p: string) => (p === '?' ? 'Yes?' : ''))
    // Fronted: "Sir, the battery…" / "Alex — the battery…".
    .replace(new RegExp(String.raw`(^|[.!?]\s+)${v}\s*[,—–]\s*(\S)`, 'giu'), (_, lead: string, c: string) => lead + c.toUpperCase())
    // After a comma or dash: "Saved, sir." / "Actually, sir, the figure…".
    .replace(new RegExp(String.raw`\s*[,—–]\s*${v}${PUNCT_AFTER}`, 'giu'), '')
    // Bare at the end of a sentence: "Got it boss." Not "I'll tell the boss."
    .replace(new RegExp(String.raw`(?<!\b(?:the|a|an|your|my|his|her|their|our|its))\s+${keep.toLowerCase() === 'sir' ? 'boss' : '(?:sir|boss)'}(?=[.!?]|$)`, 'giu'), '')
  out = out.replace(/^\s*[,;:]\s*/, '').replace(/\s{2,}/g, ' ')
  return out.trim()
}

/** Does this line already address the person by this word? */
export function addresses(text: string, word: string): boolean {
  if (!word) return false
  const w = esc(word)
  return (
    new RegExp(String.raw`^\s*${w}\s*[?.!]\s*$`, 'iu').test(text) ||
    new RegExp(String.raw`(^|[.!?]\s+)${w}\s*[,—–]`, 'iu').test(text) ||
    new RegExp(String.raw`[,—–]\s*${w}${PUNCT_AFTER}`, 'iu').test(text)
  )
}

const lowerFirst = (s: string) =>
  // "The battery" → "the battery", but never "I", "P0301" or "GK53".
  /^[A-Z][a-z]/.test(s) && !/^I\b|^I['’]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s

/**
 * The end of the first clause: a comma, dash, colon or the end of the first
 * sentence. A full stop between digits ("12.6") is not one.
 */
function firstBoundary(text: string): number {
  const m = /(?<!\d)[.!?](?=\s|$)|[,;:](?=\s)|\s*[—–]\s*/.exec(text)
  return m ? m.index : -1
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

/**
 * The line with the name worked in, where a person would put it: after a
 * short opening ("On it, Alex." / "You're right, Alex—I misheard…"), or at the
 * front of a warning ("Alex, stop the engine."). Returns the line unchanged
 * when there is nowhere natural for it.
 */
export function insertName(text: string, name: string, moment: Moment): string {
  const t = text.trim()
  if (!name || !t) return t
  if (moment === 'warning') return `${name[0].toUpperCase()}${name.slice(1)}, ${lowerFirst(t)}`
  const at = firstBoundary(t)
  const head = at < 0 ? t : t.slice(0, at)
  if (words(head) <= 7) {
    return at < 0 ? `${t}, ${name}` : `${t.slice(0, at)}, ${name}${t.slice(at)}`
  }
  if (moment === 'correction' || moment === 'clarify') return `${name[0].toUpperCase()}${name.slice(1)}, ${lowerFirst(t)}`
  // Otherwise at the end of a first sentence short enough to carry it.
  const end = /(?<!\d)[.!?](?=\s|$)/.exec(t)
  const first = end ? t.slice(0, end.index) : t
  if (words(first) <= 12) return end ? `${first}, ${name}${t.slice(end.index)}` : `${t}, ${name}`
  return t
}

/**
 * What kind of moment a reply is, from how it opens. Used for the model's
 * answers, whose words are not chosen here.
 */
export function momentOf(text: string): Moment {
  const t = text.trim()
  if (/^(?:stop\b|don['’]t\b|do not\b|warning\b|careful\b|switch (?:it|the engine) off\b)/i.test(t)) return 'warning'
  if (/\b(?:do not drive|don['’]t drive|not safe to drive|unsafe to drive|fire risk|risk of fire|brakes? (?:have|has)? ?failed)\b/i.test(t)) return 'warning'
  if (/^(?:actually\b|you['’]re right\b|you are right\b|my mistake\b|correction\b|i misheard\b|sorry\b)/i.test(t)) return 'correction'
  if (/^(?:do you mean|did you mean|which (?:one|vehicle|customer|scan)|should i|shall i)\b/i.test(t)) return 'clarify'
  if (/^(?:done\b|saved\b|that['’]s done\b|it['’]s done\b|all done\b|i['’]ve (?:got it|finished|saved|found|done)\b|the report is ready\b)/i.test(t)) return 'completion'
  return 'routine'
}

export type Addresser = {
  /** A new request from the person: counts a reply, notices a long break. */
  beginTurn: () => void
  /** Would a person use the name here? Does not count as using it. */
  wants: (moment: Moment) => boolean
  /** Record that the name was just used. */
  used: () => void
  /**
   * A line ready to say: any stray "sir", "boss" or name taken out, and the
   * name put back once if this moment calls for it. `force` is for samples.
   */
  line: (text: string, moment: Moment, opts?: { force?: boolean }) => string
  /** The opening of a model answer: as `line`, with the moment read from it. */
  opening: (text: string) => string
}

export function createAddresser(profile: () => OwnerProfile, now: () => number = Date.now): Addresser {
  /** Replies since the name was last used. Infinity until it has been. */
  let since = Infinity
  let lastTurnAt = 0
  let returning = false

  const self: Addresser = {
    beginTurn() {
      const t = now()
      if (lastTurnAt && t - lastTurnAt >= LONG_IDLE_MS) returning = true
      lastTurnAt = t
      if (since !== Infinity) since++
    },
    wants(moment) {
      const p = profile()
      if (!addressOf(p)) return false
      if (moment === 'greeting') return true
      if (returning || moment === 'idle-return') return true
      const gap = GAPS[p.nameFrequency]
      // Warnings get it even on "rarely", but never two replies running.
      if (moment === 'warning') return since >= 2
      const need = IMPORTANT.includes(moment) ? gap.important : gap.routine
      // "Rarely" means never here, even before the name has first been used.
      return need !== Infinity && since >= need
    },
    used() {
      since = 0
      returning = false
      if (!lastTurnAt) lastTurnAt = now()
    },
    line(text, moment, opts = {}) {
      const p = profile()
      const who = addressOf(p)
      const names = [p.preferredName, p.formOfAddress].filter(Boolean)
      const bare = stripAddress(text, names)
      if (!who || !(opts.force || self.wants(moment))) return bare
      const named = insertName(bare, who, moment)
      if (named !== bare) self.used()
      return named
    },
    opening(text) {
      return self.line(text, momentOf(text))
    },
  }
  return self
}

const partOfDay = (hour: number) => (hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening')

/** "Good morning, Alex. JARVIS is ready." — or without a name, if there is none. */
export function greetingLine(p: OwnerProfile, hour = new Date().getHours()): string {
  const who = addressOf(p)
  return `Good ${partOfDay(hour)}${who ? `, ${who}` : ''}. JARVIS is ready.`
}

/** Answering to his name. Formal keeps the old recorded replies. */
export function attentionLines(p: OwnerProfile): string[] {
  if (p.formalAddress) return ['Yes, sir?', 'Sir?', 'At your service, sir.', 'Standing by.', 'Awake, sir.']
  return ['Yes?', 'I’m here.', 'Standing by.']
}

/**
 * The fixed lines Settings plays to try the delivery: no customer, no
 * vehicle on file, nothing private but the owner's own name.
 */
export function speechSamples(p: OwnerProfile, hour = new Date().getHours()): Array<{ label: string; text: string }> {
  const who = addressOf(p)
  const named = (text: string, moment: Moment) => (who ? insertName(text, who, moment) : text)
  return [
    { label: 'Greeting', text: greetingLine(p, hour) },
    { label: 'Direct answer', text: 'The battery voltage is 12.6 V. That’s within range.' },
    { label: 'Fault code', text: 'P0301 is a misfire on cylinder one. The usual suspects are the plug, the coil or the injector on that cylinder.' },
    { label: 'Registration', text: 'I have the registration as GK53 UJL.' },
    { label: 'Longer task', text: `${named('On it.', 'ack')} I’m checking the scan now.` },
    { label: 'Task complete', text: 'I’ve got it. Three stored faults, and one needs attention first. Want the summary on screen?' },
    { label: 'Correction', text: named('You’re right—I misheard the registration.', 'correction') + ' I have GK53 UJL now.' },
    { label: 'Urgent warning', text: named('Stop the engine.', 'warning') + ' Oil pressure is 0.4 bar. Don’t run it until it’s checked.' },
  ]
}

/**
 * The line with only its first use of `who` kept: "Alex, stop, Alex." becomes
 * "Alex, stop." Every other address (sir, boss, the other names) goes too.
 */
export function addressOnce(text: string, who: string, names: string[] = []): string {
  const w = esc(who)
  const forms = [
    new RegExp(String.raw`^\s*${w}\s*[?.!]\s*$`, 'iu'),
    new RegExp(String.raw`(?:^|[.!?]\s+)${w}\s*[,—–]`, 'iu'),
    new RegExp(String.raw`[,—–]\s*${w}${PUNCT_AFTER}`, 'iu'),
  ]
  let first: { at: number; end: number } | null = null
  for (const re of forms) {
    const m = re.exec(text)
    if (m && (!first || m.index < first.at)) first = { at: m.index, end: m.index + m[0].length }
  }
  if (!first) return stripAddress(text, names)
  const head = stripAddress(text.slice(0, first.end), names, who)
  const rest = text.slice(first.end)
  const tail = stripAddress(rest, [...names, who])
  if (!tail) return head.replace(/[,—–]\s*$/, '.')
  return /^\s/.test(rest) ? `${head} ${tail}` : `${head}${tail}`
}

/** A line with the owner's names replaced, for anything that is kept or shown outside the conversation. */
export function redactNames(text: string, names: string[]): string {
  let out = text
  for (const n of names.filter(Boolean)) out = out.replace(new RegExp(String.raw`(?<![\p{L}\p{N}_])${esc(n)}(?![\p{L}\p{N}_])`, 'giu'), '[name]')
  return out
}
