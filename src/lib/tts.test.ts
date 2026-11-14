import { test, describe, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Speech output against a fake speechSynthesis and a fake voice engine: one
 * voice, spoken in order, and nothing leaving the PC.
 */

const engine = { available: false, failed: false, result: null as string | null, spoken: [] as string[], speeds: [] as Array<number | undefined>, rendered: [] as string[], cancelled: 0, resolvers: [] as Array<(u: string | null) => void>, manual: false }
mock.module('./voiceEngine.ts', {
  namedExports: {
    isAvailable: () => engine.available && !engine.failed,
    hasFailed: () => engine.failed,
    warm() {},
    speak(text: string, speed?: number) {
      engine.spoken.push(text)
      engine.speeds.push(speed)
      const audio = engine.manual ? new Promise<string | null>((r) => engine.resolvers.push(r)) : Promise.resolve(engine.result)
      return { audio, cancel: () => void engine.cancelled++, ms: () => 5 }
    },
    async render(text: string) {
      engine.rendered.push(text)
      return engine.result ? new Blob([text], { type: 'audio/wav' }) : null
    },
  },
})

type FakeVoice = { name: string; lang: string; localService: boolean; default: boolean; voiceURI: string }
const voice = (name: string, lang = 'en-GB', localService = true): FakeVoice => ({ name, lang, localService, default: false, voiceURI: name })

class FakeUtterance {
  voice: FakeVoice | null = null
  lang = ''
  rate = 1
  pitch = 1
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((e: { error: string }) => void) | null = null
  text: string
  constructor(text: string) {
    this.text = text
  }
}

const synth = {
  voices: [] as FakeVoice[],
  spoken: [] as FakeUtterance[],
  pauses: 0,
  cancels: 0,
  silent: false,
  getVoices: () => synth.voices,
  addEventListener() {},
  removeEventListener() {},
  resume() {},
  cancel() {
    synth.cancels++
  },
  pause() {
    synth.pauses++
  },
  speak(u: FakeUtterance) {
    synth.spoken.push(u)
    if (synth.silent) {
      queueMicrotask(() => u.onerror?.({ error: 'synthesis-failed' }))
      return
    }
    queueMicrotask(() => {
      u.onstart?.()
      queueMicrotask(() => u.onend?.())
    })
  },
}

const originalSpeak = synth.speak
const store = new Map<string, string>()
const g = globalThis as unknown as Record<string, unknown>
g.speechSynthesis = synth
g.SpeechSynthesisUtterance = FakeUtterance
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
}
g.requestAnimationFrame = () => 0
g.cancelAnimationFrame = () => {}

const fetched: string[] = []
g.fetch = async (url: string) => {
  fetched.push(String(url))
  return new Response(null, { status: 500 })
}

const tts = await import('./tts.ts')
const { PAUSE, PAUSE_JITTER_MS, speedFor } = await import('./delivery.ts')

const GEORGE = 'Microsoft George - English (United Kingdom)'
const DAVID = 'Microsoft David - English (United States)'

const speak = async (text: string, hooks = {}) => {
  const s = tts.createSpeaker(hooks)
  s.push(text)
  await s.end()
}

class FakeAudio {
  static all: FakeAudio[] = []
  static auto = true
  url: string
  onplaying: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  onpause: (() => void) | null = null
  ended = false
  constructor(url: string) {
    this.url = url
    FakeAudio.all.push(this)
  }
  play() {
    this.onplaying?.()
    if (FakeAudio.auto) queueMicrotask(() => this.finish())
    return Promise.resolve()
  }
  finish() {
    this.ended = true
    this.onended?.()
  }
  pause() {
    this.onpause?.()
  }
}
g.Audio = FakeAudio
URL.revokeObjectURL = () => {}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

describe('one voice', () => {
  beforeEach(() => {
    store.clear()
    synth.voices = [voice(DAVID, 'en-US'), voice(GEORGE)]
    synth.spoken = []
    synth.pauses = 0
    synth.cancels = 0
    synth.silent = false
    fetched.length = 0
    engine.available = true
    engine.failed = false
    engine.result = 'blob:one'
    engine.spoken = []
    engine.speeds = []
    engine.cancelled = 0
    engine.resolvers = []
    engine.manual = false
    FakeAudio.all = []
    FakeAudio.auto = true
    tts.diag.maxPlaying = 0
  })

  test('every sentence goes to the engine and nothing leaves the PC', async () => {
    await speak('Hello there. Second sentence. ')
    assert.deepEqual(engine.spoken, ['Hello there.', 'Second sentence.'])
    assert.equal(FakeAudio.all.length, 2)
    assert.equal(synth.spoken.length, 0)
    assert.deepEqual(fetched, [])
  })

  test('there is one voice, and a stale saved choice cannot change it', async () => {
    store.set('jarvis.voice', DAVID)
    store.set('jarvis.voice.delivery', JSON.stringify({ rate: 1.59, pitch: 0.79 }))
    store.set('jarvis.voice.cloud', '1')
    assert.equal(tts.currentVoiceName(), 'JARVIS Voice')
    await speak('Hello there. ')
    assert.deepEqual(engine.spoken, ['Hello there.'])
    assert.deepEqual(fetched, [])
    engine.failed = true
    await speak('Fallback now. ')
    assert.equal(synth.spoken[0].voice?.name, GEORGE)
    assert.equal(synth.spoken[0].rate, 1)
    assert.equal(synth.spoken[0].pitch, 1)
    assert.deepEqual(fetched, [])
  })

  test('a long sentence reaches the engine whole, in clauses', async () => {
    const long = `${'word '.repeat(60).trim()}.`
    await speak(`${long} `)
    assert.ok(engine.spoken.length > 1)
    assert.ok(engine.spoken.every((t) => t.length <= 120))
    assert.equal(engine.spoken.join(' '), tts.speakableForTest(long))
  })

  test('when the engine fails the sentence is still spoken, by the Windows voice', async () => {
    engine.result = null
    engine.manual = false
    await speak('Still heard. ')
    assert.equal(synth.spoken.length, 1)
    assert.equal(synth.spoken[0].voice?.name, GEORGE)
    assert.equal(tts.usingFallbackVoice(), false, 'the failure state belongs to the engine module')
  })

  test('two speakers never sound at once', async () => {
    FakeAudio.auto = false
    const a = tts.createSpeaker()
    const b = tts.createSpeaker()
    a.push('First speaker. ')
    b.push('Second speaker. ')
    await flush()
    assert.equal(FakeAudio.all.length, 1, 'the second waits its turn')
    FakeAudio.all[0].finish()
    await flush()
    assert.equal(FakeAudio.all.length, 2)
    FakeAudio.all[1].finish()
    await a.end()
    await b.end()
    assert.equal(tts.diag.maxPlaying, 1)
  })

  test('cancelling during generation: the old sentence never plays and the engine is told', async () => {
    engine.manual = true
    const s = tts.createSpeaker()
    s.push('Cancel me. And me. ')
    await flush()
    assert.equal(engine.spoken.length, 2, 'both generating, in order')
    s.cancel()
    assert.ok(engine.cancelled >= 2)
    engine.resolvers.forEach((r) => r('blob:late'))
    await flush()
    assert.equal(FakeAudio.all.length, 0)
    assert.equal(synth.spoken.length, 0, 'and it is not rescued by another voice')
  })

  test('once the engine has failed, audio it already made is not played', async () => {
    FakeAudio.auto = false
    const a = tts.createSpeaker()
    const b = tts.createSpeaker()
    a.push('First voice. ')
    b.push('Waiting behind. ')
    await flush()
    assert.equal(FakeAudio.all.length, 1)
    engine.failed = true
    FakeAudio.all[0].finish()
    await a.end()
    await b.end()
    assert.equal(FakeAudio.all.length, 1, 'the retained audio never played')
    assert.equal(synth.spoken.length, 1)
    assert.equal(synth.spoken[0].voice?.name, GEORGE)
  })

  test('waiting for the model is not being audible, and cancelling does not wait for it', async () => {
    engine.manual = true
    FakeAudio.auto = false
    const s = tts.createSpeaker()
    s.push('Long sentence being generated. ')
    await flush()
    // Polled: the wall clock can step on this machine, and the tail is wall-clock.
    for (let i = 0; i < 300 && tts.audible(); i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(tts.audible(), false, 'silent generation leaves the person free to speak')
    assert.equal(tts.speakingSince(), 0, 'and he is not yet speaking')
    s.cancel()
    await s.end()
    assert.equal(tts.audible(), false)
    assert.equal(tts.speakingSince(), 0)
    engine.resolvers.forEach((r) => r('blob:late'))
    await flush()
    assert.equal(FakeAudio.all.length, 0, 'the late result stays unplayed')
    engine.manual = false
    engine.resolvers = []
    const t = tts.createSpeaker()
    t.push('Now it plays. ')
    await flush()
    assert.equal(tts.audible(), true, 'and sound does count')
    FakeAudio.all[0].finish()
    await t.end()
  })

  test('a cancelled speaker in the line lets the next one through', async () => {
    FakeAudio.auto = false
    const a = tts.createSpeaker()
    const b = tts.createSpeaker()
    const c = tts.createSpeaker()
    a.push('One. ')
    b.push('Two. ')
    c.push('Three. ')
    await flush()
    b.cancel()
    a.cancel()
    await flush()
    assert.equal(FakeAudio.all.length, 2, 'the third is now playing')
    FakeAudio.all[1].finish()
    await c.end()
  })

  test('the preview says the five fixed lines and stops cleanly', async () => {
    await tts.previewVoice()
    // The first and last lines are two sentences each.
    assert.equal(engine.spoken.length, 7)
    assert.match(engine.spoken[2], /P zero three zero one/)
    assert.deepEqual(fetched, [])
  })

  test('the intro plays its recording in the queue and can be cancelled like speech', async () => {
    FakeAudio.auto = false
    tts.playIntro()
    await flush()
    assert.match(FakeAudio.all[0].url, /^\/audio\/intro-(morning|afternoon|evening)\.wav$/)
    assert.equal(engine.spoken.length, 0)
    tts.cancelAllSpeech()
    await flush()
    assert.equal(tts.speakingNow().includes('JARVIS systems'), true, 'the echo guard still knows what was said')
  })

  test('with formal address, every reply to his name plays at once from its recording', async () => {
    const { attention } = await import('./fillers.ts')
    tts.setAddressing('sir', [])
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) seen.add(attention())
    assert.equal(seen.size, 5)
    for (const phrase of seen) {
      FakeAudio.all = []
      const s = tts.createSpeaker()
      s.say(phrase)
      await s.end()
      assert.match(FakeAudio.all[0].url, /^\/audio\/say-[a-z-]+\.wav$/, phrase)
    }
    tts.setAddressing('', [])
    assert.equal(engine.spoken.length, 0, 'nothing generated, so the question is not talked over')
  })

  test('a recorded reply is not used once the engine has failed', async () => {
    engine.failed = true
    const s = tts.createSpeaker()
    s.say('Yes, sir?')
    await s.end()
    assert.equal(FakeAudio.all.length, 0)
    assert.equal(synth.spoken[0].voice?.name, GEORGE)
  })

  test('the intro follows the time of day', () => {
    assert.match(tts.introLine(9).text, /^Good morning/)
    assert.match(tts.introLine(14).text, /^Good afternoon/)
    assert.match(tts.introLine(21).text, /^Good evening/)
  })

  test('voice off: the intro and speech stay silent', async () => {
    tts.setVoiceOutput(false)
    tts.playIntro()
    await speak('Silent. ')
    tts.setVoiceOutput(true)
    assert.equal(FakeAudio.all.length, 0)
    assert.equal(engine.spoken.length, 0)
  })
})

describe('the Windows fallback', () => {
  beforeEach(() => {
    store.clear()
    synth.voices = [voice(DAVID, 'en-US'), voice(GEORGE)]
    synth.spoken = []
    synth.pauses = 0
    synth.cancels = 0
    synth.silent = false
    fetched.length = 0
    engine.available = false
    tts.resetVoiceForTest()
  })

  test('an online voice is never chosen', async () => {
    synth.voices = [voice('Google UK English Male', 'en-GB', false), voice(DAVID, 'en-US')]
    tts.resetVoiceForTest()
    await speak('Hello there. ')
    assert.equal(synth.spoken[0].voice?.name, DAVID)
  })

  test('with only online voices nothing is spoken, rather than letting the browser pick', async () => {
    synth.voices = [voice('Google UK English Male', 'en-GB', false)]
    tts.resetVoiceForTest()
    await speak('Private customer note. ')
    assert.equal(synth.spoken.length, 0)
    assert.equal(tts.diag.lastError, 'no-offline-voice')
  })

  test('the voice runs at its natural rate and pitch', async () => {
    await speak('Hello there. ')
    assert.equal(synth.spoken[0].rate, 1)
    assert.equal(synth.spoken[0].pitch, 1)
  })

  test('cancelling a sentence that never started does not bring it back', async () => {
    const t = mock.timers
    synth.speak = function (u: FakeUtterance) {
      synth.spoken.push(u) // accepted and never started, and no event on cancel either
    } as typeof synth.speak
    t.enable({ apis: ['setTimeout'] })
    try {
      const s = tts.createSpeaker()
      s.push('Never heard. ')
      await new Promise<void>((r) => queueMicrotask(() => queueMicrotask(() => queueMicrotask(r))))
      assert.equal(synth.spoken.length, 1)
      s.cancel()
      synth.cancels = 0
      t.tick(10_000)
      assert.equal(synth.spoken.length, 1, 'not spoken again')
      assert.equal(synth.cancels, 0, 'and nothing newer was cancelled by its watchdog')
    } finally {
      t.reset()
      synth.speak = originalSpeak
    }
  })

  test('list items are spoken whole, with no stray numbers', async () => {
    await speak('Steps:\n1. Check the fuse\n2. Check the relay\n')
    assert.deepEqual(synth.spoken.map((u) => u.text), ['Steps:', '1. Check the fuse.', '2. Check the relay.'])
  })

  test('workshop terms reach the voice in spoken form', async () => {
    await speak('Code P0401 at 2.5mm. ')
    assert.equal(synth.spoken[0].text, 'Code P zero four zero one at two point five millimetres.')
  })

  test('a local voice is not paused mid-word by the keepalive', async () => {
    const t = mock.timers
    t.enable({ apis: ['setInterval', 'setTimeout'] })
    try {
      synth.speak = function (this: typeof synth, u: FakeUtterance) {
        synth.spoken.push(u)
        queueMicrotask(() => u.onstart?.())
      } as typeof synth.speak
      const s = tts.createSpeaker()
      s.push('A long sentence. ')
      await new Promise<void>((r) => queueMicrotask(() => queueMicrotask(r)))
      t.tick(20_000)
      assert.equal(synth.pauses, 0)
      s.cancel()
    } finally {
      t.reset()
      synth.speak = originalSpeak
    }
  })

})

describe('natural speech for the owner', () => {
  beforeEach(() => {
    store.clear()
    synth.voices = [voice(DAVID, 'en-US'), voice(GEORGE)]
    synth.spoken = []
    engine.available = true
    engine.failed = false
    engine.result = 'blob:one'
    engine.spoken = []
    engine.speeds = []
    engine.rendered = []
    engine.cancelled = 0
    engine.resolvers = []
    engine.manual = false
    FakeAudio.all = []
    FakeAudio.auto = true
    tts.setAddressing('Tam', ['Tam'])
  })

  const names = (texts: string[]) => texts.join(' ').match(/\bTam\b/g)?.length ?? 0

  test('"sir" and "boss" are never spoken when formal address is off', async () => {
    tts.setAddressing('', [])
    await speak('Saved, sir. Sir, the battery is low. Noted boss. ')
    assert.deepEqual(engine.spoken, ['Saved.', 'The battery is low.', 'Noted.'])
  })

  test('the name is said once per reply, however often it was written', async () => {
    const s = tts.createSpeaker()
    s.say('On it, Tam.')
    s.push('You’re right, Tam, I misheard. Tam, it is GK53 UJL. Done, Tam. ')
    await s.end()
    assert.equal(names(engine.spoken), 1, engine.spoken.join(' | '))
    assert.equal(engine.spoken[0], 'On it, Tam.')
  })

  test('the opening hook places the name on the first sentence only', async () => {
    let calls = 0
    const s = tts.createSpeaker({ opening: (t) => (calls++, `${t.trim().replace(/\.$/, '')}, Tam. `) })
    s.push('I’ve got it. Three stored faults. ')
    await s.end()
    assert.equal(calls, 1)
    assert.deepEqual(engine.spoken, ['I’ve got it, Tam.', 'Three stored faults.'])
  })

  test('an acknowledgement that used the name stops the answer using it again', async () => {
    let calls = 0
    const s = tts.createSpeaker({ opening: (t) => (calls++, `Tam, ${t}`) })
    s.say('On it, Tam.')
    s.push('Three stored faults. ')
    await s.end()
    assert.equal(calls, 0)
    assert.equal(names(engine.spoken), 1)
  })

  test('a short beat after an acknowledgement, a longer one before a warning', async () => {
    // This speaker's own sounds, timed as they start, on a clock that never steps back.
    const at: number[] = []
    const s = tts.createSpeaker({ onSound: () => void at.push(performance.now()) })
    s.say('On it.')
    s.push('Three stored faults. Stop the engine, oil pressure is low. ')
    await s.end()
    assert.equal(at.length, 3)
    assert.ok(at[1] - at[0] >= PAUSE.afterAck - 5, `after the ack: ${at[1] - at[0]} ms`)
    assert.ok(at[2] - at[1] >= PAUSE.warning - PAUSE_JITTER_MS - 5, `before the warning: ${at[2] - at[1]} ms`)
  })

  test('a pause longer than the echo guard still counts as him talking', async () => {
    FakeAudio.auto = false
    const s = tts.createSpeaker()
    s.push('Three stored faults. So, swap the coil pack first. ')
    const done = s.end()
    await flush()
    FakeAudio.all[0].finish()
    await flush()
    await new Promise((r) => setTimeout(r, 450))
    assert.equal(FakeAudio.all.length, 1, 'the key point waits its pause')
    assert.ok(tts.audible(), 'held as audible past the 400 ms tail')
    await new Promise((r) => setTimeout(r, PAUSE.key))
    FakeAudio.all.at(-1)?.finish()
    await done
  })

  test('a fixed filler plays its recording; the engine is not asked', async () => {
    const s = tts.createSpeaker()
    s.say('Checking.')
    s.push('Three stored faults. ')
    await s.end()
    assert.deepEqual(engine.spoken, ['Three stored faults.'])
    assert.equal(FakeAudio.all[0].url, '/audio/say-checking.wav')
  })

  test('after the engine has failed, a recording is said by the Windows voice instead', async () => {
    engine.failed = true
    const s = tts.createSpeaker()
    s.recorded('/audio/intro-morning.wav', 'Good morning, sir. JARVIS systems are online.')
    s.say('Checking.')
    await s.end()
    assert.equal(FakeAudio.all.length, 0, 'no recording played')
    assert.deepEqual(synth.spoken.map((u: { text: string }) => u.text), ['Good morning, sir. JARVIS systems are online.', 'Checking.'])
  })

  test('each piece is asked for at Voice 3B\'s pace for its kind of sentence', async () => {
    const s = tts.createSpeaker()
    s.say('One moment.')
    s.push('Battery voltage is twelve point six volts. Want me to put the report on screen? ')
    await s.end()
    assert.deepEqual(engine.speeds, [speedFor('ack', 0), speedFor('result', 1), speedFor('offer', 2)])
  })

  test('barge-in during a pause: the next line never plays and end() settles', async () => {
    FakeAudio.auto = false
    const s = tts.createSpeaker()
    s.say('On it.')
    s.push('Stop the engine now. ')
    const done = s.end()
    await flush()
    FakeAudio.all[0].finish()
    await flush()
    assert.ok(tts.audible(), 'still guarded during the pause')
    s.cancel()
    await done
    await new Promise((r) => setTimeout(r, PAUSE.warning + PAUSE_JITTER_MS + 50))
    assert.equal(FakeAudio.all.length, 1, 'the warning was not played after the cancel')
  })

  test('cancelling between the pieces of a long sentence stops the rest', async () => {
    FakeAudio.auto = false
    const s = tts.createSpeaker()
    s.push('The scan for GK53 UJL shows P0301 and P0302 stored, the coolant was at 90 °C and the battery read 12.6 V at idle, which is fine, but the misfire counter on cylinder one is climbing. ')
    const done = s.end()
    await flush()
    assert.ok(engine.spoken.length >= 2, 'a long sentence goes in pieces')
    FakeAudio.all[0].finish()
    await flush()
    s.cancel()
    await done
    const played = FakeAudio.all.length
    await flush()
    assert.equal(FakeAudio.all.length, played)
    assert.ok(played <= 2)
  })

  test('a long list is read to its third item, and the rest is said to be on screen', async () => {
    await speak('Three things to check:\n- the plug\n- the coil\n- the injector\n- the lead\n- the fuse\nStart with the plug.\n')
    assert.deepEqual(engine.spoken, ['Three things to check:', 'the plug.', 'the coil.', 'the injector.', 'And two more on screen.', 'Start with the plug.'])
  })

  test('reading it all out reads every item', async () => {
    const s = tts.createSpeaker({ fullLists: true })
    s.push('- a\n- b\n- c\n- d\n')
    await s.end()
    assert.equal(engine.spoken.length, 4)
  })

  test('a reply with the name in it is generated once and then starts at once', async () => {
    assert.equal(tts.phraseReady('Yes, Tam?'), false)
    await tts.primePhrases(['Yes, Tam?', 'Standing by.'])
    assert.deepEqual(engine.rendered, ['Yes, Tam?'], 'a recorded line is not generated again')
    assert.ok(tts.phraseReady('Yes, Tam?'))
    const s = tts.createSpeaker()
    s.say('Yes, Tam?')
    await s.end()
    assert.equal(engine.spoken.length, 0, 'played from what was kept')
    assert.match(FakeAudio.all[0].url, /^blob:/)
  })

  test('the greeting with the name is generated; without one the recording plays', async () => {
    tts.playIntro('Good morning, Tam. JARVIS is ready.')
    await flush()
    assert.deepEqual(engine.spoken, ['Good morning, Tam.', 'JARVIS is ready.'])
    // Voice 3B's sentence pause inside the greeting, then the line is free.
    await new Promise((r) => setTimeout(r, PAUSE.sentence + 50))
    FakeAudio.all = []
    tts.playIntro()
    await flush()
    assert.match(FakeAudio.all[0].url, /^\/audio\/intro-/)
  })

  test('what is spoken is the written answer in spoken form: one source, no second answer', async () => {
    tts.setAddressing('', [])
    const written = 'Battery is 12.6 V. P0301 is stored on GK53 UJL. Idle is 850 rpm.'
    await speak(`${written} `)
    const { speakable } = await import('./speechText.ts')
    assert.equal(engine.spoken.join(' '), speakable(written))
  })
})

describe('owner name privacy and the voice queue', () => {
  beforeEach(() => {
    engine.available = true
    engine.failed = false
    engine.result = 'blob:one'
    engine.spoken = []
    engine.speeds = []
    engine.rendered = []
    engine.manual = false
    FakeAudio.all = []
    FakeAudio.auto = true
    tts.setAddressing('Tam', ['Tam'])
  })

  test('the diagnostics never hold the owner’s name', async () => {
    await speak('Good morning, Tam. JARVIS is ready. ')
    assert.doesNotMatch(JSON.stringify(tts.diag), /\bTam\b/)
  })

  test('one reply that names twice says the name once', async () => {
    await speak('Tam, stop, Tam. ')
    assert.deepEqual(engine.spoken, ['Tam, stop.'])
  })

  test('kept phrases are generated only once nothing else is speaking', async () => {
    FakeAudio.auto = false
    const s = tts.createSpeaker()
    s.push('Good morning, Tam. ')
    const done = s.end()
    const primed = tts.primePhrases(['I’m here.'])
    await flush()
    assert.deepEqual(engine.rendered, [], 'the greeting goes first')
    FakeAudio.all[0].finish()
    await done
    await primed
    assert.deepEqual(engine.rendered, ['I’m here.'])
  })
})
