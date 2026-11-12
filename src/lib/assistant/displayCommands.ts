/**
 * "Show me", "maximise the chart", "walk me through it": requests about what
 * is on screen, handled here against the results themselves instead of being
 * sent to the model as conversation.
 *
 * Only a whole utterance that is one of these is caught. Anything that asks
 * something new — "show me how to bleed the brakes" — is a question and goes
 * to the model as before. Words that only mean something during a
 * walk-through ("next", "pause", "stop") are only caught while one is open.
 */

import { matchNavCommand, type Area, type AutoView } from './navigation'

export type DisplayTarget ='report' | 'diagnosis' | 'chart' | 'result' | 'procedure' | 'action'

export type DisplayCommand =
  | { kind: 'show' }
  | { kind: 'open'; which: 'last'; target: DisplayTarget }
  | { kind: 'open'; which: 'query'; target: DisplayTarget; query: string }
  | { kind: 'maximise'; target: DisplayTarget | null }
  | { kind: 'restore' }
  | { kind: 'back' }
  | { kind: 'walkthrough' }
  | { kind: 'walk'; step: 'next' | 'previous' | 'pause' | 'resume' | 'stop' | 'done' }
  | { kind: 'navigate'; area: Area; view?: AutoView }
  | { kind: 'sources'; show: boolean }
  | { kind: 'show_all' }
  | { kind: 'close' }
  | { kind: 'sleep' }
  | { kind: 'history' }

export type DisplayContext = {
  /** A walk-through is playing or paused. */
  walking: boolean
}

/** Courtesy and address that do not change what is being asked. */
const COURTESY = /\b(?:please|sir|jarvis|hey|hi|ok(?:ay)?|then|thanks|thank you|mate|just|now)\b/gi

export function squash(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(COURTESY, ' ')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const IT = String.raw`(?:it|that|this|them|those|the (?:result|results|answer|report|diagnosis|chart|graph|data|procedure|checklist|steps))`
const CAN = String.raw`(?:(?:can|could|would|will) you )?`

const TARGETS: [RegExp, DisplayTarget][] = [
  [/\b(?:chart|graph|plot|data)\b/, 'chart'],
  [/\b(?:diagnosis|diagnostic|fault|code)\b/, 'diagnosis'],
  [/\b(?:report|analysis|summary)\b/, 'report'],
  [/\b(?:procedure|checklist|steps)\b/, 'procedure'],
  [/\b(?:action|record|preview|change)\b/, 'action'],
]

function targetOf(s: string): DisplayTarget | null {
  for (const [re, t] of TARGETS) if (re.test(s)) return t
  return null
}

const SHOW = new RegExp(
  String.raw`^${CAN}(?:` +
    [
      String.raw`show(?: me)?(?: ${IT})?(?: again| (?:back )?on (?:the )?screen)?`,
      String.raw`put (?:${IT} )?(?:back )?(?:up )?on (?:the )?screen`,
      String.raw`(?:bring|pull|put) (?:${IT} )?(?:back )?up`,
      String.raw`display (?:${IT})(?: again)?`,
      String.raw`let me see (?:${IT})`,
      String.raw`show (?:${IT}) (?:to me )?(?:again)?`,
    ].join('|') +
    ')$',
)

const OPEN_LAST = /^(?:(?:can|could|would|will) you )?(?:open|show(?: me)?|reopen|bring up|pull up|go to|find)(?: me)? (?:the |my )?(?:last|previous|latest|most recent|earlier) (report|diagnosis|diagnostic|result|answer|chart|graph|procedure|checklist|action|preview)(?: again)?$/

const OPEN_QUERY = /^(?:(?:can|could|would|will) you )?(?:open|show(?: me)?|reopen|bring up|pull up|find)(?: me)? (?:the |my )?(?:last |previous |earlier )?(report|diagnosis|diagnostic|result|answer|chart|graph|procedure|checklist) (?:for|about|on|from|with) (?:the )?(.{2,60})$/

/** "that chart", "the graph", "this report": one of the result's blocks, by kind. */
const THE_BLOCK = String.raw`(?:that|this|the) (?:chart|graph|report|diagnosis|result|data|procedure|checklist)`
const MAXIMISE = new RegExp(
  String.raw`^${CAN}(?:maximi[sz]e|enlarge|expand|blow up|make (?:${IT} |${THE_BLOCK} )?(?:bigger|larger|full screen)|full ?screen|zoom in(?: on)?)(?: (?:${THE_BLOCK}|${IT}))?(?: (?:full ?screen|to full ?screen))?$`,
)
const RESTORE = new RegExp(
  String.raw`^${CAN}(?:restore|minimi[sz]e|shrink|make (?:${IT} )?smaller|exit full ?screen|zoom out|normal size)(?: (?:${IT}|the (?:chart|graph|report|diagnosis|result)))?(?: (?:back|to normal))?$`,
)
const BACK = /^(?:go |take me )?back(?: (?:a step|to (?:the )?(?:previous|last) (?:one|screen|result)))?$|^previous screen$/
const WALKTHROUGH = new RegExp(
  String.raw`^${CAN}(?:walk|take|talk|run|go) (?:me )?through (?:${IT}|the (?:last |previous )?(?:report|diagnosis|result|chart|checklist|procedure|steps|checks|tests|repair|fix))(?: (?:step by step|one (?:step|bit|block|part) at a time))?$`,
)
const SOURCES = /^(?:(?:can|could|would|will) you )?(hide|close|show|open|expand|collapse)(?: me)? (?:the |all the |all )?(?:sources|references|citations)$/
const SHOW_ALL = /^(?:show|open|see|expand)(?: me)? (?:all|everything|the rest|all of (?:it|them)|all (?:the )?(?:blocks|results|notes))$/
const CLOSE = new RegExp(
  String.raw`^${CAN}(?:close|dismiss|hide|clear|put away|take (?:${IT} )?(?:down|away|off (?:the )?screen))(?: (?:${IT}|the (?:report|chart|graph|diagnosis|result|results|screen)))?$`,
)
const SLEEP = /^(?:(?:you can )?go (?:to )?sleep|sleep|time to sleep|go to standby|stand down|that'?s all(?: for now)?)$/
const HISTORY = /^(?:show|open|see)(?: me)? (?:the |my )?(?:history|conversation|chat|recent results|results history|previous results|transcript|library)$/

const NEXT = /^(?:next|next (?:one|step|block|bit|part)|go on|carry on|continue|keep going|and then|move on)$/
const PREVIOUS = /^(?:previous|previous (?:one|step|block)|go back(?: one)?|back(?: one)?|last one|repeat that|say that again|again)$/
const PAUSE = /^(?:pause|hold on|hold it|wait|one moment|hang on)$/
const RESUME = /^(?:resume|continue|carry on|go on|keep going|play)$/
const STOP = /^(?:stop|that'?s enough|enough|end|finish|stop the walk ?through|stop there|cancel)$/
/** The mechanic has done the step being read: tick it and move on. */
const DONE = /^(?:done|that'?s done|step done|did that|done that|finished that|that one'?s done|mark (?:it|that|this|the step) (?:as )?done|tick (?:it|that) off)$/

export function matchDisplayCommand(said: string, ctx: DisplayContext = { walking: false }): DisplayCommand | null {
  const t = squash(said)
  if (!t || t.split(' ').length > 12) return null

  // During a walk-through its own controls come first: "go back" there means
  // the previous step, not the previous screen.
  if (ctx.walking) {
    if (DONE.test(t)) return { kind: 'walk', step: 'done' }
    if (PAUSE.test(t)) return { kind: 'walk', step: 'pause' }
    if (STOP.test(t)) return { kind: 'walk', step: 'stop' }
    if (NEXT.test(t) && !/^continue$|^carry on$|^go on$|^keep going$/.test(t)) return { kind: 'walk', step: 'next' }
    if (RESUME.test(t)) return { kind: 'walk', step: 'resume' }
    if (PREVIOUS.test(t)) return { kind: 'walk', step: 'previous' }
  }

  // "Open Automotive", "return home", "show vehicle diagnostics".
  const nav = matchNavCommand(t)
  if (nav) return { kind: 'navigate', ...nav }

  if (WALKTHROUGH.test(t)) return { kind: 'walkthrough' }
  const last = OPEN_LAST.exec(t)
  if (last) return { kind: 'open', which: 'last', target: targetOf(last[1]) ?? 'result' }
  const q = OPEN_QUERY.exec(t)
  if (q) return { kind: 'open', which: 'query', target: targetOf(q[1]) ?? 'result', query: q[2].trim() }
  const src = SOURCES.exec(t)
  if (src) return { kind: 'sources', show: !/hide|close|collapse/.test(src[1]) }
  if (MAXIMISE.test(t)) return { kind: 'maximise', target: targetOf(t) }
  if (RESTORE.test(t)) return { kind: 'restore' }
  if (SHOW_ALL.test(t)) return { kind: 'show_all' }
  if (HISTORY.test(t)) return { kind: 'history' }
  if (SHOW.test(t)) return { kind: 'show' }
  if (BACK.test(t)) return { kind: 'back' }
  if (CLOSE.test(t)) return { kind: 'close' }
  if (SLEEP.test(t)) return { kind: 'sleep' }
  return null
}
