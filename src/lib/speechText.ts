/**
 * Making workshop text sayable.
 *
 * The Windows voices read "P0401" as a word, "07700 900123" as a pair of huge
 * numbers and "2.5mm" as "two point five M M". speechSynthesis takes no SSML,
 * so the only control is the text itself. Only the spoken copy changes; what is
 * on screen and in the records is left exactly as it was.
 */

const DIGIT = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

const sayDigits = (digits: string) => [...digits].map((d) => DIGIT[Number(d)]).join(' ')

/** A mixed run of letters and digits, one character at a time. */
const sayChars = (s: string) =>
  [...s.replace(/\s/g, '')].map((c) => (/\d/.test(c) ? DIGIT[Number(c)] : c.toUpperCase())).join(' ')

/** Longest first, so "mg/hub" is not read as "mg". [one, many]. */
const UNITS: Record<string, [string, string]> = {
  'mg/stroke': ['milligram per stroke', 'milligrams per stroke'],
  'mg/hub': ['milligram per stroke', 'milligrams per stroke'],
  'km/h': ['kilometre per hour', 'kilometres per hour'],
  'g/s': ['gram per second', 'grams per second'],
  'kg/h': ['kilogram per hour', 'kilograms per hour'],
  'lb-ft': ['pound foot', 'pound feet'],
  'l/h': ['litre per hour', 'litres per hour'],
  mbar: ['millibar', 'millibars'],
  kPa: ['kilopascal', 'kilopascals'],
  hPa: ['hectopascal', 'hectopascals'],
  bar: ['bar', 'bar'],
  '%': ['percent', 'percent'],
  RPM: ['R P M', 'R P M'],
  bhp: ['B H P', 'B H P'],
  psi: ['P S I', 'P S I'],
  rpm: ['R P M', 'R P M'],
  mph: ['mile per hour', 'miles per hour'],
  kph: ['kilometre per hour', 'kilometres per hour'],
  'N·m': ['newton metre', 'newton metres'],
  Nm: ['newton metre', 'newton metres'],
  mm: ['millimetre', 'millimetres'],
  cm: ['centimetre', 'centimetres'],
  km: ['kilometre', 'kilometres'],
  ml: ['millilitre', 'millilitres'],
  mV: ['millivolt', 'millivolts'],
  mA: ['milliamp', 'milliamps'],
  kW: ['kilowatt', 'kilowatts'],
  kg: ['kilogram', 'kilograms'],
  mg: ['milligram', 'milligrams'],
  ms: ['millisecond', 'milliseconds'],
  MHz: ['megahertz', 'megahertz'],
  Hz: ['hertz', 'hertz'],
  'kΩ': ['kilohm', 'kilohms'],
  'Ω': ['ohm', 'ohms'],
  ohm: ['ohm', 'ohms'],
  ohms: ['ohm', 'ohms'],
  '°C': ['degree Celsius', 'degrees Celsius'],
  '°F': ['degree Fahrenheit', 'degrees Fahrenheit'],
  V: ['volt', 'volts'],
  A: ['amp', 'amps'],
  L: ['litre', 'litres'],
}

const UNIT_PATTERN = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .map((u) => u.replace(/[/\-·]/g, '\\$&'))
  .join('|')

// Not preceded by a word or decimal point, and not followed by more word: "12V"
// and "12 V" are volts, "12Valve" is not.
const NUMBER = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const MEASUREMENT = new RegExp(`(?<![\\w.,])(${NUMBER})\\s?(${UNIT_PATTERN})(?![\\w/])`, 'g')
// "10-15 psi", "10–15 psi", "10 to 15 psi": both ends in words, as one range.
const UNIT_RANGE = new RegExp(`(?<![\\w.,])(${NUMBER})\\s?(?:-|–|to)\\s?(?=${NUMBER}\\s?(?:${UNIT_PATTERN})(?![\\w/]))`, 'g')

/** Letters a voice would otherwise try to pronounce as a word. */
const ACRONYMS = /\b(OBD|ECU|ECM|PCM|TCU|BCM|DPF|EGR|MAF|ABS|SRS|TPMS|VNT|VGT|TDC|BDC|DTC|AFR|VIN|MOT|SCR|TDI|HDI|PWM)\b/g

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

/** 0..999, British: "one hundred and five". */
function under1000(n: number): string {
  const h = Math.floor(n / 100)
  const r = n % 100
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ''}`
  if (!h) return rest
  return r ? `${ONES[h]} hundred and ${rest}` : `${ONES[h]} hundred`
}

/**
 * A measured value in words, so the voice cannot guess: "12.6" is "twelve
 * point six", "2,500" is "two thousand five hundred", "-5" is "minus five".
 * Beyond a billion the digits are left as written.
 */
export function numberWords(written: string): string {
  const m = /^(-)?([\d,]+)(?:\.(\d+))?$/.exec(written.trim())
  if (!m) return written
  const whole = Number(m[2].replace(/,/g, ''))
  if (!Number.isSafeInteger(whole) || whole >= 1e9) return written
  const groups: string[] = []
  const millions = Math.floor(whole / 1e6)
  const thousands = Math.floor((whole % 1e6) / 1000)
  const units = whole % 1000
  if (millions) groups.push(`${under1000(millions)} million`)
  if (thousands) groups.push(`${under1000(thousands)} thousand`)
  if (units || !groups.length) {
    // "two thousand and five", as a British speaker says it.
    groups.push(groups.length && units < 100 ? `and ${under1000(units)}` : under1000(units))
  }
  const fraction = m[3] ? ` point ${sayDigits(m[3])}` : ''
  return `${m[1] ? 'minus ' : ''}${groups.join(' ')}${fraction}`
}

/**
 * The spoken form of one sentence. Order matters: long identifiers go first so
 * the digits inside a registration or VIN are not taken for measurements.
 */
export function speakable(text: string): string {
  return (
    text
      // VIN: seventeen characters, spelled out in the groups it is checked in.
      .replace(/\b(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/g, (v) =>
        `${sayChars(v.slice(0, 3))}, ${sayChars(v.slice(3, 9))}, ${sayChars(v.slice(9))}`,
      )
      // UK phone number: spoken in the groups it is written in, or the usual
      // ones when written as a single run. "+44" keeps its plus.
      .replace(/(?<![\w.])(\+44[\s-]?|0)\d(?:[\s-]?\d){8,10}(?![\w.])/g, (phone) => {
        const intl = phone.startsWith('+44')
        const body = intl ? phone.slice(3).trim().replace(/^-/, '') : phone
        const groups = body.split(/[\s-]+/).filter(Boolean)
        const parts =
          groups.length > 1
            ? groups.flatMap((g, i) => (i && g.length > 4 ? (g.match(/\d{1,3}/g) ?? [g]) : [g]))
            : [body.slice(0, intl ? 4 : 5), body.slice(intl ? 4 : 5, intl ? 7 : 8), body.slice(intl ? 7 : 8)].filter(Boolean)
        return `${intl ? 'plus four four, ' : ''}${parts.map(sayDigits).join(', ')}`
      })
      // Fault code: P0401, and the manufacturer forms with a letter in them.
      .replace(/\b[PBCU][0-3][0-9A-F]{3}\b/g, sayChars)
      .replace(/\b[pbcu][0-3][0-9a-f]{3}\b/g, sayChars)
      // UK registrations, current then prefix and suffix formats. Capitals only,
      // because that is how a plate is written and ordinary words are not.
      .replace(/\b([A-Z]{2}\d{2})\s?([A-Z]{3})\b/g, (_, a, b) => `${sayChars(a)}, ${sayChars(b)}`)
      .replace(/\b([A-Z]\d{1,3})\s?([A-Z]{3})\b/g, (_, a, b) => `${sayChars(a)}, ${sayChars(b)}`)
      .replace(/\b([A-Z]{3})\s?(\d{1,3}[A-Z])\b/g, (_, a, b) => `${sayChars(a)}, ${sayChars(b)}`)
      // Oil grades are not watts: "5W-30" is "five W thirty".
      .replace(/\b(\d{1,2})W-?(\d{2})\b/g, '$1 W $2')
      .replace(UNIT_RANGE, (_, n: string) => `${numberWords(n)} to `)
      .replace(MEASUREMENT, (_, n: string, unit: string) => {
        const [one, many] = UNITS[unit]
        return `${numberWords(n)} ${Number(n.replace(/,/g, '')) === 1 ? one : many}`
      })
      .replace(/\bOBD\s?(?:2|II)\b/g, 'O B D two')
      .replace(ACRONYMS, (a) => [...a].join(' '))
      .replace(/\bMAP(?=\s+(?:sensor|pressure))/g, 'M A P')
      .replace(/\bNOx\b/g, 'N O X')
  )
}

/** "1." or "12)" alone at the start of a line: a list number, not a sentence. */
export function isListMarker(candidate: string): boolean {
  return /^\s*\d{1,2}[.)]\s*$/.test(candidate)
}

/**
 * What the voice model is handed at a time. It truncates anything too long
 * without saying so, and it generates a whole piece before any of it can play,
 * so a long sentence goes in clause by clause: at this length the first words
 * are ready about three seconds after they are asked for.
 */
export const VOICE_CHUNK_CHARS = 120

/** Splits at clause punctuation where it can and word boundaries where it must. */
export function chunkForVoice(text: string, limit = VOICE_CHUNK_CHARS): string[] {
  const chunks: string[] = []
  let rest = text.trim()
  while (rest.length > limit) {
    const head = rest.slice(0, limit + 1)
    let cut = -1
    for (const m of head.matchAll(/[,;:]\s/g)) if (m.index >= limit * 0.4) cut = m.index + 1
    if (cut < 0) cut = head.lastIndexOf(' ')
    if (cut <= 0) cut = limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

/**
 * Things that must reach the voice in one piece: a pause inside a
 * registration, a fault code, a VIN, a phone number or a measurement sounds
 * like two different things.
 */
const UNBREAKABLE = [
  /\b[A-HJ-NPR-Z0-9]{17}\b/g,
  /(?:\+44[\s-]?|\b0)\d(?:[\s-]?\d){8,10}\b/g,
  /\b[PBCUpbcu][0-3][0-9A-Fa-f]{3}\b/g,
  /\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/g,
  /\b[A-Z]\d{1,3}\s?[A-Z]{3}\b/g,
  /\b[A-Z]{3}\s?\d{1,3}[A-Z]\b/g,
  new RegExp(`(?<![\\w.,])${NUMBER}(?:\\s?(?:-|–|to)\\s?${NUMBER})?\\s?(?:${UNIT_PATTERN})(?![\\w/])`, 'g'),
  /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+/g,
]

function unbreakableSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const re of UNBREAKABLE) for (const m of text.matchAll(re)) spans.push([m.index, m.index + m[0].length])
  return spans
}

/** Where a piece may end, best first: a sentence, a clause, a joining word, any word. */
const CUTS: Array<{ re: RegExp; rank: number; before?: boolean }> = [
  { re: /(?<!\d)[.!?]["'”’)]?\s/g, rank: 4 },
  { re: /[;:]\s/g, rank: 3 },
  { re: /,\s/g, rank: 2 },
  { re: /\s(?=(?:and|but|so|which|because|while|then|or|if|until|unless)\s)/gi, rank: 1, before: true },
  { re: /\s/g, rank: 0, before: true },
]

/**
 * A written sentence as the pieces the voice model is handed, each already
 * in spoken form. The model generates a piece whole before any of it plays
 * and silently drops what is too long, so a long sentence goes clause by
 * clause — but cut where a speaker would breathe, never on a character count
 * alone, and never inside a registration, code or measurement.
 */
export function voicePieces(written: string, limit = VOICE_CHUNK_CHARS, say: (s: string) => string = speakable): string[] {
  const pieces: string[] = []
  let rest = written.trim()
  while (rest && say(rest).length > limit) {
    const spans = unbreakableSpans(rest)
    const inside = (i: number) => spans.some(([a, b]) => a < i && i < b)
    let best = null as { at: number; rank: number } | null
    for (const { re, rank, before } of CUTS) {
      for (const m of rest.matchAll(re)) {
        const at = before ? m.index : m.index + m[0].length
        if (at <= 0 || at >= rest.length || inside(at)) continue
        const head = say(rest.slice(0, at).trim())
        if (head.length > limit) break
        // A tiny first piece is its own stumble; prefer something with weight.
        if (head.length < limit * 0.3 && rank < 4) continue
        if (!best || rank > best.rank || (rank === best.rank && at > best.at)) best = { at, rank }
      }
      if (best) break
    }
    // Nothing natural fits: the last word boundary that does, else a hard cut.
    let at = best?.at ?? -1
    if (at < 0) {
      for (const m of rest.matchAll(/\s/g)) {
        if (!inside(m.index) && say(rest.slice(0, m.index)).length <= limit) at = m.index
      }
    }
    if (at <= 0) at = Math.min(rest.length, limit)
    pieces.push(say(rest.slice(0, at).trim()))
    rest = rest.slice(at).trim()
  }
  if (rest) pieces.push(say(rest))
  return pieces.filter(Boolean)
}
