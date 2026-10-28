import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseInputEngine, type InputPreference } from './inputEngine.ts'
import { cleanTranscript } from './whisperText.ts'

const pick = (preference: InputPreference, o: { scribe?: boolean; browser?: boolean; desktop?: boolean }) =>
  chooseInputEngine({
    preference,
    scribe: o.scribe ?? false,
    browserRecognition: o.browser ?? true,
    desktop: o.desktop ?? false,
  })

test('auto: Scribe whenever the bridge has a key, browser or desktop', () => {
  assert.equal(pick('auto', { scribe: true }), 'scribe')
  assert.equal(pick('auto', { scribe: true, desktop: true }), 'scribe')
})

test('auto: Chrome keeps its own recognition when nothing is configured', () => {
  assert.equal(pick('auto', {}), 'browser')
})

test('auto: the desktop app never picks the browser engine, which Electron cannot run', () => {
  // Electron defines webkitSpeechRecognition, so its presence proves nothing.
  assert.equal(pick('auto', { desktop: true, browser: true }), 'local')
})

test('auto: no recogniser at all falls back to local, not to silence', () => {
  assert.equal(pick('auto', { browser: false }), 'local')
})

test('an explicit choice is honoured when it can work, and ignored when it cannot', () => {
  assert.equal(pick('local', { scribe: true }), 'local')
  assert.equal(pick('browser', { desktop: true }), 'browser')
  assert.equal(pick('scribe', { scribe: false }), 'browser')
  assert.equal(pick('scribe', { scribe: false, desktop: true }), 'local')
  assert.equal(pick('browser', { browser: false }), 'local')
})

test("Whisper's subtitle phantoms are dropped only when they are the whole transcript", () => {
  assert.equal(cleanTranscript(' Thank you.'), '')
  assert.equal(cleanTranscript('[BLANK_AUDIO]'), '')
  assert.equal(cleanTranscript(' (upbeat music)'), '')
  assert.equal(cleanTranscript(' you'), '')
  assert.equal(cleanTranscript(' Hey Jarvis, thank you.'), 'Hey Jarvis, thank you.')
  assert.equal(cleanTranscript(' [coughs] Hi Jarvis'), 'Hi Jarvis')
  assert.equal(cleanTranscript(' What does P0301 mean?'), 'What does P0301 mean?')
})
