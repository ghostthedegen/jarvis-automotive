import type { Flow } from './state'

/**
 * What a spoken or typed sentence means for research, decided here with no
 * model. Only an explicit request starts research; every other intent applies
 * only in the state it belongs to, so a bare "yes" or "next" anywhere else
 * falls through to the ordinary conversation.
 */

export type ResearchIntent =
  | { kind: 'start'; topic: string }
  | { kind: 'present' | 'decline' | 'cancel' | 'walk' | 'next' | 'previous' | 'sources' | 'hide_sources' | 'close' | 'retry' | 'expand' }

export type ResearchCtx = { flow: Flow; workspaceOpen: boolean; hasFailedSection: boolean; hasReport: boolean }

const NOT_A_TOPIC = /^(?:it|this|that|them|those|these|something|anything)$/i
const STATEMENT = '(?:shows|says|suggests|indicates|found|finds|is|are|was|were|has|have|from|paper|papers|team|suggest|show)'
const POLITE = String.raw`(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?`

const START: RegExp[] = [
  new RegExp(String.raw`^${POLITE}(?:do|run|carry out|conduct|start)\s+(?:some\s+|a\s+bit of\s+|a\s+little\s+)?(?:(?:deep|proper|full|detailed|quick)\s+)?research\s+(?:on|into|about|for)\s+(.+)$`, 'i'),
  new RegExp(String.raw`^${POLITE}(?:(?:deep|proper|detailed)\s+)?research\s+(?!${STATEMENT}\b)(.+)$`, 'i'),
  new RegExp(String.raw`^${POLITE}(?:put together|prepare|compile)\s+(?:me\s+)?an?\s+(?:(?:research|deep|detailed)\s+)?report\s+(?:on|about|into)\s+(.+)$`, 'i'),
  new RegExp(String.raw`^${POLITE}investigate\s+(.+)$`, 'i'),
]

/** Lower case words only, the owner's name and politeness taken off. */
export function squash(said: string): string {
  return said
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|hi|ok|okay) )?jarvis /, '')
    .replace(/ jarvis$/, '')
    .replace(/ (?:please|thanks|thank you)$/, '')
    .trim()
}

export function startTopic(said: string): string | null {
  const text = said.trim().replace(/[.!?]+$/, '').trim()
  for (const re of START) {
    const m = re.exec(text)
    const topic = m?.[1]?.trim().replace(/^(?:the topic of|the subject of)\s+/i, '')
    if (topic && !NOT_A_TOPIC.test(topic)) return topic
  }
  return null
}

const YES = /^(?:yes|yeah|yep|yup|sure|go ahead|do it|please do|put it on screen|put it up|show it|show me|present it|present|ok|okay|yes please)$/
const NO = /^(?:no|nope|not now|later|not yet|no thanks|no thank you|maybe later)$/
const REOPEN = /^(?:show it|show it again|present it|put it on screen|open the research|reopen the research|show the research|bring it back|bring the research back)$/
const CANCEL = /^(?:cancel|abort|cancel that|cancel it|cancel the research|stop the research|abort the research|stop researching|cancel research)$/
const WALK = /^(?:walk me through it|walk me through this|walk me through the research|walk through it|take me through it|talk me through it)$/
const NEXT = /^(?:next|next one|next panel|go on|continue|carry on)$/
const PREVIOUS = /^(?:previous|previous one|previous panel|back one|go back one)$/
const SOURCES = /^(?:show|open|list)(?: me)?(?: the)? sources$/
const HIDE_SOURCES = /^(?:hide|close)(?: the)? sources$/
const CLOSE = /^(?:close|close it|close the research|close the workspace|hide the research|hide it|dismiss the research)$/
const RETRY = /^(?:retry|retry that|retry it|retry the failed (?:section|block|part|one)|try again|try that again)$/
const EXPAND = /^(?:expand|expand it|full screen|make it full screen|go full screen|expand into the full application)$/

export function matchResearchIntent(said: string, ctx: ResearchCtx): ResearchIntent | null {
  const running = ctx.flow === 'starting' || ctx.flow === 'researching'
  const start = ctx.flow === 'starting' ? null : startTopic(said)
  if (start && !running) return { kind: 'start', topic: start }
  const s = squash(said)
  if (running) return CANCEL.test(s) ? { kind: 'cancel' } : null
  if (ctx.flow === 'ready_prompt') {
    if (YES.test(s)) return { kind: 'present' }
    if (NO.test(s)) return { kind: 'decline' }
  }
  if (ctx.hasReport && !ctx.workspaceOpen && (ctx.flow === 'declined' || ctx.flow === 'closed' || ctx.flow === 'ready_prompt') && REOPEN.test(s)) return { kind: 'present' }
  if (ctx.workspaceOpen) {
    if (WALK.test(s)) return { kind: 'walk' }
    if (NEXT.test(s)) return { kind: 'next' }
    if (PREVIOUS.test(s)) return { kind: 'previous' }
    if (SOURCES.test(s)) return { kind: 'sources' }
    if (HIDE_SOURCES.test(s)) return { kind: 'hide_sources' }
    if (CLOSE.test(s)) return { kind: 'close' }
    if (EXPAND.test(s)) return { kind: 'expand' }
    if (ctx.hasFailedSection && RETRY.test(s)) return { kind: 'retry' }
  }
  return null
}
