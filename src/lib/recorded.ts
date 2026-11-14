import { FIXED_LINES } from './fillers'

/**
 * Lines JARVIS says from a recording, made by Voice 3B itself
 * (voice-lab/record_3b.ts): the replies to his name, the fillers and the tool
 * lines. Only these fixed phrases; nothing a customer said is ever recorded.
 *
 * Two reasons. The replies to his name must start at once: the person is about
 * to ask their question. And short lines are where Voice 3B is weakest, so each
 * of these was recorded several times and a take that is heard correctly kept.
 */

/** The original five keep their file names. */
const NAMED: Record<string, string> = {
  'Yes, sir?': 'say-yes-sir',
  'Sir?': 'say-sir',
  'At your service, sir.': 'say-at-your-service',
  'Standing by.': 'say-standing-by',
  'Awake, sir.': 'say-awake',
}

export const recordingName = (line: string) =>
  NAMED[line] ??
  `say-${line
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}`

/** Text → URL of its recording. */
export const RECORDED: ReadonlyMap<string, string> = new Map(FIXED_LINES.map((line) => [line, `/audio/${recordingName(line)}.wav`]))

/** The intro, by part of the day: "Good morning, sir. JARVIS systems are online." */
export const INTRO_PARTS = ['morning', 'afternoon', 'evening'] as const
