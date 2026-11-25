import { numberWords } from '../speechText'
import { speakable } from '../answer'
import { deriveCounts } from './counts'
import { compactClaims } from './select'
import type { ErrCode, RejectCode, ResearchReport } from './types'

/**
 * What JARVIS says about research. Templates filled from counts derived from
 * the report that arrived, so a spoken number is always one the screen shows.
 * The addresser adds the owner's name; nothing here does. No line claims
 * research happened unless a report exists.
 */

const n = (count: number) => numberWords(String(count))
const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`

/** Said once the bridge has accepted the job: nothing claimed beyond that. */
export const ackLine = () => 'On it. I’m starting that research now.'

export function readyLine(report: ResearchReport): string {
  const c = deriveCounts(report)
  const failed = report.blocks.filter((b) => b.status === 'failed').length
  const head = `The research is ready. I checked ${plural(c.sources, 'source', 'sources')} and found ${plural(c.findings, 'finding', 'findings')}.`
  const tail = failed ? ` ${plural(failed, 'section', 'sections')} did not finish, and can be retried.` : ''
  return `${head}${tail} Shall I put it on screen?`
}

export function compactLine(report: ResearchReport): string {
  const c = deriveCounts(report)
  const facts = compactClaims(report).map((x) => speakable(x.text)).join(' ')
  return `Here’s the short version. ${facts} That’s from ${plural(c.sources, 'source', 'sources')}.`
}

export const declinedLine = () => 'Of course. It’s on the card when you want it.'
export const presentLine = () => 'Here it is.'
export const cancelledLine = () => 'Research cancelled. Nothing was kept.'

const FAILURES: Record<ErrCode | RejectCode, string> = {
  disabled: 'Research isn’t switched on in this build, so I haven’t researched anything.',
  no_ai: 'I can’t research without an AI connection, so I haven’t researched anything.',
  provider_unsupported: 'Research doesn’t work with the current AI setup, so I haven’t researched anything.',
  bad_config: 'Research is set to use a model that isn’t allowed, so I haven’t researched anything.',
  offline: 'I couldn’t reach the web, so there’s no research to report.',
  provider_error: 'The research service failed, so there’s no research to report.',
  rate_limited: 'The research service is busy. Try again in a moment; nothing was researched.',
  timeout: 'The research took too long and stopped. There’s nothing to report.',
  no_sources: 'I couldn’t find sources I could verify, so I have nothing to report.',
  malformed_reply: 'I couldn’t put a reliable report together, so there’s nothing to show.',
  budget_reached: 'I reached the search budget before I could build a report.',
  cancelled: 'Research cancelled. Nothing was kept.',
  report_too_large: 'The report came out too large to show, so I’ve dropped it.',
  internal: 'Something went wrong inside research, so there’s nothing to report.',
  busy: 'I’m already researching something. Let that finish or cancel it first.',
  bad_topic: 'I couldn’t use that as a research topic. Try a short, plain description.',
  private_topic: 'That looks like it contains private details, so I won’t send it out to research.',
  bad_request: 'That research request didn’t go through.',
}

export const failureLine = (code: string): string => FAILURES[code as keyof typeof FAILURES] ?? FAILURES.internal
