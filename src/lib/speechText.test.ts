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

test('speech text: measurements use the full unit', () => {
  assert.equal(speakable('Pads at 2.5mm.'), 'Pads at 2.5 millimetres.')
  assert.equal(speakable('12.4V at the battery'), '12.4 volts at the battery')
  assert.equal(speakable('torque to 110 Nm'), 'torque to 110 newton metres')
  assert.equal(speakable('Coolant at 92°C'), 'Coolant at 92 degrees Celsius')
  assert.equal(speakable('boost of 18 psi'), 'boost of 18 P S I')
  assert.equal(speakable('idle at 850 rpm'), 'idle at 850 R P M')
  assert.equal(speakable('MAF reads 4.2 g/s'), 'M A F reads 4.2 grams per second')
  assert.equal(speakable('1 V'), '1 volt')
})

test('speech text: a hyphenated range before a unit is read as a range', () => {
  assert.equal(speakable('Set it to 10-15 psi'), 'Set it to 10 to 15 P S I')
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
