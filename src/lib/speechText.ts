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
const MEASUREMENT = new RegExp(`(?<![\\w.])(-?\\d+(?:\\.\\d+)?)\\s?(${UNIT_PATTERN})(?![\\w/])`, 'g')
const UNIT_RANGE = new RegExp(`(\\d)\\s?-\\s?(?=\\d+(?:\\.\\d+)?\\s?(?:${UNIT_PATTERN})(?![\\w/]))`, 'g')

/** Letters a voice would otherwise try to pronounce as a word. */
const ACRONYMS = /\b(OBD|ECU|ECM|PCM|TCU|BCM|DPF|EGR|MAF|ABS|SRS|TPMS|VNT|VGT|TDC|BDC|DTC|AFR|VIN|MOT|SCR|TDI|HDI|PWM)\b/g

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
      .replace(UNIT_RANGE, '$1 to ')
      .replace(MEASUREMENT, (_, n: string, unit: string) => {
        const [one, many] = UNITS[unit]
        return `${n} ${Number(n) === 1 ? one : many}`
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
