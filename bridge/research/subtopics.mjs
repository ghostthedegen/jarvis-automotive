/**
 * The search subtopics, made locally from the already-vetted topic by a fixed
 * template set. No model is asked what to search for, so the only text that
 * can leave for a provider is the topic, the date, these templates, and (later)
 * what the search tool itself returned.
 */
import { cleanText } from './sanitise.mjs'

export const SUBTOPIC_TEMPLATES = Object.freeze([
  Object.freeze({ title: 'Overview', suffix: 'overview' }),
  Object.freeze({ title: 'Specifications', suffix: 'current models and specifications' }),
  Object.freeze({ title: 'Pricing', suffix: 'prices' }),
  Object.freeze({ title: 'Reviews', suffix: 'reviews and reliability' }),
])

/** Pure: [{ id:'t1', title, query }] for a topic, at most `max` of them. */
export function localSubtopics(topic, max = SUBTOPIC_TEMPLATES.length) {
  const t = cleanText(topic, 160)
  const count = Math.max(0, Math.min(SUBTOPIC_TEMPLATES.length, Number.isInteger(max) ? max : SUBTOPIC_TEMPLATES.length))
  return SUBTOPIC_TEMPLATES.slice(0, count).map((s, i) => ({ id: `t${i + 1}`, title: s.title, query: cleanText(`${t}: ${s.suffix}`, 200) }))
}
