import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isListMarker, speakable } from './speechText.ts'

test('speech text: fault codes are read character by character', () => {
  assert.equal(speakable('Check P0401 first.'), 'Check P zero four zero one first.')
  assert.equal(speakable('and U0100'), 'and U zero one zero zero')
  assert.equal(speakable('P2A00'), 'P two A zero zero')
})

test('speech text: registrations are spelled, with the usual break', () => {
  assert.equal(speakable('AB12 CDE is booked in.'), 'A B one two, C D E is booked in.')
  assert.equal(speakable('Reg AB12CDE'), 'Reg A B one two, C D E')
})

test('speech text: ordinary words and lower-case text are not taken for plates', () => {
  assert.equal(speakable('the brake pads'), 'the brake pads')
  assert.equal(speakable('ab12 cde'), 'ab12 cde')
})

test('speech text: phone numbers keep their groups and are read digit by digit', () => {
  assert.equal(speakable('Call 07700 900123 today'), 'Call zero seven seven zero zero, nine zero zero, one two three today')
  assert.equal(speakable('+44 7700 900123'), 'plus four four, seven seven zero zero, nine zero zero, one two three')
})

test('speech text: a VIN is read in its three groups', () => {
  assert.equal(speakable('WAUZZZ8V5KA106598'), 'W A U, Z Z Z eight V five, K A one zero six five nine eight')
})

test('speech text: measurements use the full unit, with the number in words', () => {
  assert.equal(speakable('Pads at 2.5mm.'), 'Pads at two point five millimetres.')
  assert.equal(speakable('12.4V at the battery'), 'twelve point four volts at the battery')
  assert.equal(speakable('torque to 110 Nm'), 'torque to one hundred and ten newton metres')
  assert.equal(speakable('Coolant at 92°C'), 'Coolant at ninety two degrees Celsius')
  assert.equal(speakable('boost of 18 psi'), 'boost of eighteen P S I')
  assert.equal(speakable('idle at 850 rpm'), 'idle at eight hundred and fifty R P M')
  assert.equal(speakable('MAF reads 4.2 g/s'), 'M A F reads four point two grams per second')
  assert.equal(speakable('1 V'), 'one volt')
})

test('speech text: a hyphenated range before a unit is read as a range', () => {
  assert.equal(speakable('Set it to 10-15 psi'), 'Set it to ten to fifteen P S I')
  assert.equal(speakable('between 10 to 15 psi'), 'between ten to fifteen P S I')
})

test('speech text: engine names and oil grades are not measurements', () => {
  assert.equal(speakable('a 12Valve head'), 'a 12Valve head')
  assert.equal(speakable('Use 5W-30 oil'), 'Use 5 W 30 oil')
})

test('speech text: workshop acronyms are spelled', () => {
  assert.equal(speakable('The DPF and EGR'), 'The D P F and E G R')
  assert.equal(speakable('OBD2 port'), 'O B D two port')
  assert.equal(speakable('MAP sensor'), 'M A P sensor')
  assert.equal(speakable('a road map'), 'a road map')
})

test('speech text: a list number is not a sentence, and a decimal is not a list', () => {
  assert.equal(isListMarker('1. '), true)
  assert.equal(isListMarker('12) '), true)
  assert.equal(isListMarker('Fit the 1. '), false)
  assert.equal(isListMarker('Done. '), false)
})

test('a sentence split for the voice keeps every word, at clause ends where it can', async () => {
  const { chunkForVoice } = await import('./speechText.ts')
  assert.deepEqual(chunkForVoice('Short.'), ['Short.'])
  const text = 'The oil pressure at idle is low for this engine, so before you road test it, check the oil level, the filter and the sender, and replace anything that looks worn or has been leaking for a while.'
  const parts = chunkForVoice(text)
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 120))
  assert.equal(parts.join(' '), text)
  assert.ok(parts[0].endsWith(','), parts[0])
  const unbroken = 'x'.repeat(300)
  assert.equal(chunkForVoice(unbroken).join(''), unbroken)
})

test('pronunciation: fault codes', async () => {
  const { speakable } = await import('./speechText.ts')
  assert.equal(speakable('P0301'), 'P zero three zero one')
  assert.equal(speakable('Stored: P0301 and U0100.'), 'Stored: P zero three zero one and U zero one zero zero.')
})

test('pronunciation: registrations, the stored value untouched', async () => {
  const { speakable } = await import('./speechText.ts')
  const plate = 'GK53 UJL'
  assert.equal(speakable(plate), 'G K five three, U J L')
  assert.equal(speakable('GK53UJL'), 'G K five three, U J L')
  assert.equal(plate, 'GK53 UJL')
})

test('pronunciation: units and numbers in words', async () => {
  const { speakable } = await import('./speechText.ts')
  assert.equal(speakable('12.6 V'), 'twelve point six volts')
  assert.equal(speakable('2,500 RPM'), 'two thousand five hundred R P M')
  assert.equal(speakable('2500 rpm'), 'two thousand five hundred R P M')
  assert.equal(speakable('90 °C'), 'ninety degrees Celsius')
  assert.equal(speakable('-5°C'), 'minus five degrees Celsius')
  assert.equal(speakable('45 Nm'), 'forty five newton metres')
  assert.equal(speakable('0.4 bar'), 'zero point four bar')
  assert.equal(speakable('85%'), 'eighty five percent')
  assert.equal(speakable('2,005 rpm'), 'two thousand and five R P M')
})

test('pronunciation: number words', async () => {
  const { numberWords } = await import('./speechText.ts')
  assert.equal(numberWords('0'), 'zero')
  assert.equal(numberWords('13'), 'thirteen')
  assert.equal(numberWords('105'), 'one hundred and five')
  assert.equal(numberWords('1,250,000'), 'one million two hundred and fifty thousand')
  assert.equal(numberWords('12.65'), 'twelve point six five')
  assert.equal(numberWords('abc'), 'abc')
})

test('speech chunking: short sentences go whole', async () => {
  const { voicePieces } = await import('./speechText.ts')
  assert.deepEqual(voicePieces('The battery voltage is 12.6 V.'), ['The battery voltage is twelve point six volts.'])
})

test('speech chunking: long sentences split at clauses, never inside a code, plate or measurement', async () => {
  const { voicePieces, VOICE_CHUNK_CHARS } = await import('./speechText.ts')
  const text =
    'The scan for GK53 UJL shows P0301 and P0302 stored, the coolant was at 90 °C and the battery read 12.6 V at idle, which is fine, but the misfire counter on cylinder one is climbing and that needs checking before anything else.'
  const pieces = voicePieces(text)
  assert.ok(pieces.length >= 2)
  for (const p of pieces) assert.ok(p.length <= VOICE_CHUNK_CHARS, p)
  const joined = pieces.join(' | ')
  for (const whole of ['G K five three, U J L', 'P zero three zero one', 'ninety degrees Celsius', 'twelve point six volts']) {
    assert.ok(pieces.some((p) => p.includes(whole)), `${whole} kept whole: ${joined}`)
  }
  // Every piece but the last ends where a speaker would breathe.
  for (const p of pieces.slice(0, -1)) assert.match(p, /[,;:.]$|\s(?:and|but|which)$/, p)
})

test('speech chunking: prefers a sentence or clause break over a word break', async () => {
  const { voicePieces } = await import('./speechText.ts')
  const text = 'Check the coil pack on cylinder one first; if that is fine, swap the plug with cylinder two and see whether the misfire follows it to the other side.'
  const pieces = voicePieces(text)
  assert.ok(pieces[0].endsWith(';') || pieces[0].endsWith(','), pieces.join(' | '))
})

test('speech chunking: an unbroken run still comes out whole, in order', async () => {
  const { voicePieces } = await import('./speechText.ts')
  const run = 'word '.repeat(80).trim()
  assert.equal(voicePieces(run).join(' '), run)
})
