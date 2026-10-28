/**
 * Fast and Deep Diagnostics — which model and how much reasoning a turn gets.
 *
 * Measured, a plain question spent most of its time in reasoning it did not
 * need: "what's the capital of Australia" at high effort costs the same start
 * up as a fault diagnosis. Diagnosis is the one thing this assistant must not
 * get wrong, so the effort is spent there and nowhere else:
 *
 *   fast — conversation, lookups, opening sites. Low effort.
 *   deep — fault codes, symptoms, what to inspect. The full configured effort,
 *          exactly what every turn used to get.
 *   auto — deep for anything that looks diagnostic, and for the follow-ups to
 *          it; fast otherwise. The default.
 *
 * The classifier is deliberately biased towards deep. Sending a casual
 * question to deep costs a second or two; sending a diagnosis to fast costs
 * accuracy, which is the thing that must not be traded.
 */

/** A diagnostic trouble code: P0299, U0100, B1342, C0035. */
const DTC = /\b[pbcu][0-3][0-9a-f]{3}\b/i

const DIAGNOSTIC = new RegExp(
  [
    'fault', 'diagnos', 'symptom', 'trouble ?code', '\\bdtc', 'error code', 'engine code',
    'warning light', 'check engine', 'engine (?:management )?light', '\\bmil\\b', 'limp',
    'misfir', 'stall', 'overheat', 'rough(?:ly)? (?:idle|running)', 'idl(?:e|ing) rough',
    'judder', 'shudder', 'vibrat', 'knock', 'rattl', 'squeal', 'grind', 'whin(?:e|ing)', 'clunk', 'hiss',
    'smoke', 'smell', 'leak', 'won[\'’]?t (?:start|crank|turn over)', 'no start', 'cranks? but',
    'hesitat', 'lack(?:s|ing)? (?:of )?power', 'down on power', 'loss of power', 'power loss',
    'underboost', 'overboost', 'boost', 'sensor', 'live data', 'freeze frame',
    'scan', 'what should i (?:check|look at|test|inspect)', 'why (?:is|does|would) (?:my|the|it)',
    'what(?:[\'’]s| is) wrong', 'cause[sd]?\\b', 'inspect', 'replace', 'faulty', 'broken', 'failing',
  ].join('|'),
  'i',
)

/** True when a question looks like it needs diagnostic reasoning. */
export function looksDiagnostic(text) {
  const t = String(text ?? '')
  return DTC.test(t) || DIAGNOSTIC.test(t)
}

/**
 * A diagnosis is a conversation, not a question: "what about the wastegate?"
 * names nothing diagnostic and is still part of one. Stay deep for follow-ups
 * this soon after a deep turn.
 */
export const FOLLOW_UP_MS = 3 * 60_000

export const MODES = ['auto', 'fast', 'deep']

/**
 * Which profile a turn runs on.
 *
 * @param {string} mode - 'auto' | 'fast' | 'deep'; anything else is 'auto'
 * @param {string} text - the question
 * @param {number | null} lastDeepAt - when the last deep turn began, or null
 * @param {number} now
 * @returns {{ profile: 'fast' | 'deep', why: string }}
 */
export function chooseProfile(mode, text, lastDeepAt, now) {
  if (mode === 'fast') return { profile: 'fast', why: 'fast mode' }
  if (mode === 'deep') return { profile: 'deep', why: 'deep mode' }
  if (looksDiagnostic(text)) return { profile: 'deep', why: 'diagnostic question' }
  if (lastDeepAt != null && now - lastDeepAt < FOLLOW_UP_MS) {
    return { profile: 'deep', why: 'follow-up to a diagnosis' }
  }
  return { profile: 'fast', why: 'conversation' }
}

/**
 * The two profiles, from the environment.
 *
 * Deep defaults to exactly the model and effort the bridge always ran with, so
 * choosing it — or a diagnostic question in auto — loses nothing. Fast keeps
 * the same model by default and only lowers the effort, which also keeps one
 * prompt cache: the cache is per model, and switching model between turns
 * would re-read the whole conversation cold.
 */
export function profilesFrom(env, model, effort) {
  return {
    fast: {
      name: 'fast',
      model: env.JARVIS_FAST_MODEL || model,
      effort: env.JARVIS_FAST_EFFORT || 'low',
    },
    deep: {
      name: 'deep',
      model: env.JARVIS_DEEP_MODEL || model,
      effort: env.JARVIS_DEEP_EFFORT || effort,
    },
  }
}
