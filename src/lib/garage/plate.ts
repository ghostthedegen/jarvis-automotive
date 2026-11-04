/**
 * A registration as a person says it, and as speech-to-text writes it down.
 *
 * Typed, a plate is "GK53 UJL". Spoken, the transcriber may hand back any of
 * "GK53UJL", "GK 53 UJL", "G.K. 53 U.J.L.", "G K five three U J L", "gee kay
 * fifty three you jay el" or "golf kilo 53 uniform juliet lima". All of those
 * are read here into the same letters and digits. Nothing is invented: every
 * character comes from something said, in the order it was said.
 *
 * Two things are never decided quietly:
 *   - "oh" is the letter O or the digit 0. In a current-style UK plate the
 *     position says which; anywhere else it is ambiguous and nothing is read.
 *   - A letter where the UK format wants a digit, or the reverse ("GK5S UJL"),
 *     is a likely mishearing. It is corrected only to make a current-style UK
 *     plate, and every correction is reported so the caller asks first.
 *
 * Pure: no DOM, no store, so the parser and the turn-taking logic share it.
 */

export type PlateRead = {
  /** Uppercased; UK formats spaced the DVLA way ("GK53 UJL"), anything else compact. */
  plate: string
  /** Some of it came from spoken words or letter names, not written characters. */
  spoken: boolean
  /** Letter/digit swaps made to fit the UK format, e.g. 'S → 5'. Empty when none. */
  corrections: string[]
}

/** Unreadable as a plate, or readable more than one way. */
export type PlateMiss = { ambiguous: true; heard: string }

const LETTER_NAMES: Record<string, string> = {
  ay: 'A', eh: 'A', bee: 'B', be: 'B', see: 'C', sea: 'C', cee: 'C', dee: 'D', ee: 'E',
  ef: 'F', eff: 'F', gee: 'G', aitch: 'H', haitch: 'H', eye: 'I', jay: 'J', kay: 'K',
  el: 'L', ell: 'L', em: 'M', en: 'N', pee: 'P', pea: 'P', queue: 'Q', cue: 'Q',
  ar: 'R', are: 'R', es: 'S', ess: 'S', tee: 'T', tea: 'T', you: 'U', yew: 'U',
  vee: 'V', ex: 'X', why: 'Y', wye: 'Y', zed: 'Z', zee: 'Z',
  // The phonetic alphabet, which anyone who reads plates over a phone uses.
  alpha: 'A', alfa: 'A', bravo: 'B', charlie: 'C', delta: 'D', echo: 'E', foxtrot: 'F',
  golf: 'G', hotel: 'H', india: 'I', juliet: 'J', juliett: 'J', kilo: 'K', lima: 'L',
  mike: 'M', november: 'N', oscar: 'O', papa: 'P', quebec: 'Q', romeo: 'R', sierra: 'S',
  tango: 'T', uniform: 'U', victor: 'V', whiskey: 'W', whisky: 'W', xray: 'X',
  yankee: 'Y', zulu: 'Z',
}

const DIGITS: Record<string, string> = {
  zero: '0', nought: '0', naught: '0', nil: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
}
const TEENS: Record<string, string> = {
  ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15',
  sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19',
}
const TENS: Record<string, string> = {
  twenty: '2', thirty: '3', forty: '4', fourty: '4', fifty: '5', sixty: '6', seventy: '7',
  eighty: '8', ninety: '9',
}

/** Said between the characters, not part of them. */
const FILLER = new Set(['is', 'its', "it's", 'and', 'then', 'um', 'uh', 'er', 'erm', 'umm'])

/** One character read, and whether it came from a word rather than a written character. */
type Ch = { c: string; word: boolean }

/** '?' is "oh": the letter O or the digit 0, decided later or not at all. */
function readChars(text: string): Ch[] | null {
  const tokens = text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/double[\s-]+u\b/g, 'w')
    .replace(/doubleyou|double-you/g, 'w')
    .replace(/x-ray/g, 'xray')
    .replace(/[.,;:!?"()]+/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean)
  const out: Ch[] = []
  let repeat = 1
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    let got: Ch[] | null = null
    if (FILLER.has(t)) continue
    if (t === 'double' || t === 'triple') {
      repeat = t === 'double' ? 2 : 3
      continue
    }
    if (t === 'oh') got = [{ c: '?', word: true }]
    else if (DIGITS[t]) got = [{ c: DIGITS[t], word: true }]
    else if (TEENS[t]) got = [...TEENS[t]].map((c) => ({ c, word: true }))
    else if (TENS[t]) {
      const unit = DIGITS[tokens[i + 1] ?? '']
      if (unit && unit !== '0') i++
      got = [
        { c: TENS[t], word: true },
        { c: unit && unit !== '0' ? unit : '0', word: true },
      ]
    } else if (LETTER_NAMES[t]) got = [{ c: LETTER_NAMES[t], word: true }]
    else if (/^[a-z0-9]+$/.test(t)) {
      // Written characters: "GK53", "UJL", "53", "g". A plate's letter groups
      // are at most three long, so a longer run of letters is a word.
      if (/^[a-z]{4,}$/.test(t) || t.length > 8) return null
      got = [...t.toUpperCase()].map((c) => ({ c, word: false }))
    } else return null
    for (let r = 0; r < repeat; r++) out.push(...got)
    repeat = 1
  }
  return out.length ? out : null
}

/** Current style "AB12 CDE", prefix "A123 BCD", suffix "ABC 123D". */
const UK = [/^[A-Z]{2}\d{2}[A-Z]{3}$/, /^[A-Z]\d{1,3}[A-Z]{3}$/, /^[A-Z]{3}\d{1,3}[A-Z]$/]
const isUk = (compact: string) => UK.some((re) => re.test(compact))

/** A current, prefix or suffix style UK plate, spaced or not. */
export const isUkPlate = (plate: string) => isUk(plate.replace(/\s/g, '').toUpperCase())

/** Spaced the way the workbook stores it (garage/validate.mjs: registration). */
export function formatPlate(compact: string): string {
  if (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(compact)) return `${compact.slice(0, 4)} ${compact.slice(4)}`
  if (/^[A-Z]\d{1,3}[A-Z]{3}$/.test(compact)) return `${compact.slice(0, -3)} ${compact.slice(-3)}`
  if (/^[A-Z]{3}\d{1,3}[A-Z]$/.test(compact)) return `${compact.slice(0, 3)} ${compact.slice(3)}`
  return compact
}

/** Look-alike characters a transcriber swaps, by what the position needs. */
const TO_DIGIT: Record<string, string> = { O: '0', I: '1', S: '5', B: '8', G: '6', Z: '2' }
const TO_LETTER: Record<string, string> = { '0': 'O', '5': 'S', '8': 'B', '6': 'G' }
/** Which positions of a current-style plate are digits. */
const CURRENT_DIGITS = [false, false, true, true, false, false, false]

/**
 * Read a registration from the words after "plate", "reg" or "registration".
 *
 * @param keyed - the words followed a plate keyword, so any 2–8 character
 *   plate is taken as written (a cherished or foreign one). Without it, only a
 *   UK-format plate is, or "BMW 320" would become a registration.
 * @returns the plate; a PlateMiss when it was read more than one way; null
 *   when it does not look like a plate at all.
 */
export function readPlate(text: string, { keyed = true } = {}): PlateRead | PlateMiss | null {
  const heard = text.trim().replace(/^(?:is|was|it's|its)\s+/i, '')
  const chars = readChars(heard)
  if (!chars || chars.length < 2 || chars.length > 8) return null
  const spoken = chars.some((x) => x.word)
  let cs = chars.map((x) => x.c)
  const corrections: string[] = []

  if (cs.length === 7) {
    // Fit the current UK format, position by position: "oh" always, and a
    // look-alike only when it is what stands between this and a valid plate.
    const fitted = cs.map((c, i) => (c === '?' ? (CURRENT_DIGITS[i] ? '0' : 'O') : c))
    if (!isUk(fitted.join(''))) {
      const swapped = fitted.map((c, i) => {
        const want = CURRENT_DIGITS[i]
        const isDigit = /\d/.test(c)
        if (want && !isDigit && TO_DIGIT[c]) return TO_DIGIT[c]
        if (!want && isDigit && TO_LETTER[c]) return TO_LETTER[c]
        return c
      })
      if (/^[A-Z]{2}\d{2}[A-Z]{3}$/.test(swapped.join(''))) {
        swapped.forEach((c, i) => {
          if (c !== fitted[i]) corrections.push(`${fitted[i]} → ${c}`)
        })
        cs = swapped
      } else cs = fitted
    } else cs = fitted
  }
  // An "oh" the format could not place is the letter or the digit; asking is
  // the only honest answer.
  if (cs.includes('?')) return { ambiguous: true, heard }

  const compact = cs.join('')
  if (!/[A-Z]/.test(compact) || !/\d/.test(compact)) return null
  if (!keyed && (!isUk(compact) || corrections.length)) return null
  return { plate: formatPlate(compact), spoken, corrections }
}

export const isPlateMiss = (r: PlateRead | PlateMiss | null): r is PlateMiss => !!r && 'ambiguous' in r

/**
 * Does `text` look like the start of a plate that is still being read out —
 * "GK53", "G K five" — rather than a whole one? For the turn-taking logic,
 * which keeps listening rather than sending half a registration.
 */
export function platePartial(text: string): boolean {
  const t = text.trim().replace(/^(?:is|was|it's|its)\s+/i, '')
  if (!t) return true
  const chars = readChars(t)
  if (!chars || chars.length >= 7) return false
  const s = chars.map((x) => x.c).join('')
  // A prefix of a current-style plate, "oh" allowed anywhere.
  return /^[A-Z?]{1,2}$|^[A-Z?]{2}[\d?]{1,2}$|^[A-Z?]{2}[\d?]{2}[A-Z?]{1,2}$/.test(s)
}

/** Read back one character at a time, so a misheard letter is easy to hear. */
export function spellPlate(plate: string): string {
  return [...plate.replace(/\s/g, '')].join(' ')
}
