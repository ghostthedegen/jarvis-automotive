import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const { createVoice } = require('./lib/voice.cjs')

function fakeEngine() {
  const handlers = {}
  const engine = {
    sent: [],
    killed: 0,
    on: (n, f) => (handlers[n] = f),
    postMessage: (m) => engine.sent.push(m),
    kill: () => void engine.killed++,
    reply: (m) => handlers.message(m),
    exit: (c) => handlers.exit(c),
  }
  return engine
}

function setup(over = {}) {
  const timers = []
  const engine = fakeEngine()
  let forks = 0
  const voice = createVoice({
    fork: () => (forks++, engine),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: (id) => {
      if (timers[id - 1]) timers[id - 1].fn = null
    },
    ...over,
  })
  return { voice, engine, timers, forks: () => forks, fire: () => timers.filter((t) => t.fn).at(-1)?.fn() }
}

describe('the voice engine controller', () => {
  test('starts one engine, once, and passes the sentence on', async () => {
    const { voice, engine, forks } = setup()
    voice.warm()
    voice.warm()
    assert.equal(forks(), 1)
    engine.reply({ type: 'ready', loadMs: 10 })
    const p = voice.speak(1, 'Hello.')
    assert.deepEqual(engine.sent.at(-1), { type: 'speak', id: 1, text: 'Hello.' })
    const samples = new Float32Array(4)
    engine.reply({ type: 'audio', id: 1, samples, ms: 7 })
    assert.deepEqual(await p, { ok: true, samples, ms: 7 })
  })

  test('a sentence asked for during loading waits, and starts the engine if needed', async () => {
    const { voice, engine, forks } = setup()
    const p = voice.speak(1, 'Early.')
    assert.equal(forks(), 1)
    assert.equal(voice.state().status, 'loading')
    engine.reply({ type: 'ready', loadMs: 10 })
    engine.reply({ type: 'cancelled', id: 1 })
    assert.equal((await p).reason, 'cancelled')
  })

  test('cancel reaches the engine; a cancelled sentence does not count as a failure', async () => {
    const { voice, engine } = setup()
    voice.warm()
    engine.reply({ type: 'ready', loadMs: 1 })
    const p = voice.speak(5, 'Stop me.')
    voice.cancel(5)
    assert.deepEqual(engine.sent.at(-1), { type: 'cancel', id: 5 })
    engine.reply({ type: 'cancelled', id: 5 })
    assert.equal((await p).reason, 'cancelled')
    assert.equal(voice.state().status, 'ready')
  })

  test('a failure is permanent for this run and is not retried', async () => {
    const { voice, engine, forks } = setup()
    voice.warm()
    engine.reply({ type: 'ready', loadMs: 1 })
    const a = voice.speak(1, 'One.')
    const b = voice.speak(2, 'Two.')
    engine.reply({ type: 'failed', id: 1, message: 'nope' })
    assert.equal((await a).reason, 'failed')
    assert.equal((await b).reason, 'failed')
    assert.equal(engine.killed, 1)
    assert.equal((await voice.speak(3, 'Three.')).reason, 'failed')
    assert.equal(forks(), 1, 'never restarted, so two voices cannot alternate')
  })

  test('an engine that dies or hangs fails over rather than waiting forever', async () => {
    const dead = setup()
    const p = dead.voice.speak(1, 'Hello.')
    dead.engine.exit(9)
    assert.equal((await p).reason, 'failed')
    const hung = setup()
    hung.voice.warm()
    hung.engine.reply({ type: 'ready', loadMs: 1 })
    const q = hung.voice.speak(1, 'Hello.')
    hung.fire()
    assert.equal((await q).reason, 'failed')
    assert.equal(hung.engine.killed, 1)
  })

  test('a build without the voice files fails over at once', async () => {
    const { voice } = setup({ fork: () => null })
    assert.equal((await voice.speak(1, 'Hello.')).reason, 'failed')
    assert.equal(voice.state().status, 'failed')
  })

  test('stop kills the engine, settles waiting sentences, and is not a failure', async () => {
    const { voice, engine } = setup()
    voice.warm()
    engine.reply({ type: 'ready', loadMs: 1 })
    const p = voice.speak(1, 'Hello.')
    voice.stop()
    assert.equal((await p).reason, 'cancelled')
    assert.equal(engine.killed, 1)
    engine.exit(0)
    assert.equal(voice.state().status, 'stopped')
    assert.equal((await voice.speak(2, 'Late.')).reason, 'cancelled')
  })

  test('refuses malformed requests without harming the engine', async () => {
    const { voice, engine, forks } = setup()
    assert.equal((await voice.speak('1', 'x')).reason, 'rejected')
    assert.equal((await voice.speak(1, '   ')).reason, 'rejected')
    assert.equal((await voice.speak(1, 'x'.repeat(601))).reason, 'rejected')
    assert.equal(forks(), 0)
    voice.cancel('all')
    assert.equal(engine.sent.length, 0)
  })

  test('the controller logs no spoken text', async () => {
    const lines = []
    const { voice, engine } = setup({ log: (l, m) => lines.push(m) })
    voice.warm()
    engine.reply({ type: 'ready', loadMs: 1 })
    const p = voice.speak(1, 'Private customer name.')
    engine.reply({ type: 'failed', id: 1, message: 'bad' })
    await p
    assert.ok(lines.length > 0)
    assert.ok(lines.every((l) => !l.includes('Private')))
  })
})

describe('what ships', () => {
  const source = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')

  test('the engine cuts itself off the network before loading anything', () => {
    const s = source('./voice-engine/engine.cjs')
    assert.ok(s.indexOf('net.Socket.prototype.connect = refuse') < s.indexOf("require('kokoro-js')"))
    assert.match(s, /globalThis\.fetch = async \(\) => refuse\(\)/)
    assert.match(s, /allowRemoteModels = false/)
    assert.doesNotMatch(s, /console\.(log|info|warn|error)/)
  })

  test('one speaker, fixed in the engine', () => {
    assert.match(source('./voice-engine/engine.cjs'), /const VOICE = 'bm_george'/)
    assert.match(source('../electron-builder.yml'), /desktop\/voices\/bm_george\.bin/)
  })

  test('the model is pinned by revision and hash, and the licences go with it', () => {
    const s = source('./scripts/bundle-voice.mjs')
    assert.match(s, /const REV = '[0-9a-f]{40}'/)
    assert.match(s, /'onnx\/model\.onnx': '[0-9a-f]{64}'/)
    assert.match(s, /eSpeak-NG-COPYING/)
    assert.match(s, /THIRD-PARTY-NOTICES/)
  })

  test('the old unlicensed recording is neither played nor packaged', () => {
    assert.doesNotMatch(source('../src/lib/music.ts'), /boot-music\.mp3|playBoot/)
    assert.match(source('../electron-builder.yml'), /!dist\/audio\/boot-music\.mp3/)
  })

  test('going to the tray ends the turn before cancelling its speech', () => {
    const s = source('../src/App.tsx')
    const hide = s.indexOf('window hidden to the tray')
    const epoch = s.indexOf('audioEpoch.current++', hide)
    assert.ok(epoch > hide && epoch < s.indexOf('cancelAllSpeech()', hide))
  })

  test('the page has no route to a cloud voice', () => {
    const s = source('../src/lib/tts.ts')
    assert.doesNotMatch(s, /elevenlabs|fetch\(/i)
    assert.doesNotMatch(s, /localStorage/)
    assert.doesNotMatch(source('../src/ui/VoiceOutput.tsx'), /select|range|Pitch|Speed|Use this voice/)
  })
})
