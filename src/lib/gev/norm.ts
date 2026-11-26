/** Shared by the globe's two grammars: one way of turning what was said into plain lower-case words. */

const COURTESY = /\b(?:please|sir|jarvis|hey|hi|ok(?:ay)?|thanks|thank you|mate)\b/g

/** Lower case words; digits keep their decimal point and sign. */
export function norm(said: string): string {
  return said
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(COURTESY, ' ')
    .replace(/(\d)\.(\d)/g, '$1$2')
    .replace(/(^|\s)-(?=\d)/g, '$1')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(//g, '.')
    .replace(//g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 }

/** "second", "two", "2" as 1-based, or null. */
export function ordinal(word: string): number | null {
  if (/^[1-9]$/.test(word)) return Number(word)
  return ORDINALS[word] ?? null
}
