import { readFileSync } from 'node:fs'

/**
 * How a diagnostic answer is written — shared with the direct path, which
 * reads the same file, so the two cannot drift apart.
 *
 * Its own module so the desktop build can inline the text: the bundled backend
 * (desktop/scripts/bundle-backend.mjs) replaces this file with the contents,
 * because inside the app there is no src/ to read from.
 */
export const DIAGNOSTIC_RULES = readFileSync(
  new URL('../src/lib/prompts/diagnostic-answers.md', import.meta.url),
  'utf8',
)
