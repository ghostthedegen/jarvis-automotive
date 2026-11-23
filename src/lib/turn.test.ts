import { test, describe, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import {
  ENDPOINT_DEFAULTS,
  WAKE,
  afterWake,
  wakePattern,
  standbyWake,
  afterInterrupt,
  isInterrupt,
  looksUnfinished,
  makeAssembler,
  normaliseSettings,
  type EndpointSettings,
} from './turn.ts'

/**
 * The assembler under a fake clock. `sent` collects every turn it emits, so a
 * premature submission shows up as an extra, truncated entry.
 */
function rig(overrides: Partial<EndpointSettings> = {}) {
  let settings: EndpointSettings = { ...ENDPOINT_DEFAULTS, ...overrides }
  const sent: string[] = []
  const partials: string[] = []
  const a = makeAssembler({
    emit: (t) => sent.push(t),
    partial: (t) => partials.push(t),
    settings: () => settings,
  })
  return {
    a,
    sent,
    partials,
    set: (p: Partial<EndpointSettings>) => (settings = { ...settings, ...p }),
  }
}

const quiet = (ms: number) => ({ active: false, quietForMs: ms })
const talking = { active: true, quietForMs: 0 }

describe('assembler: premature submission', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
  afterEach(() => mock.timers.reset())

  test('an unfinished clause waits through a thinking pause', () => {
    const { a, sent } = rig()
    a.feed("what's the weather in", quiet(700))
    // Well past the old 900ms + 1600ms window measured from the transcript.
    mock.timers.tick(2000)
    assert.deepEqual(sent, [])
    a.activity()
    a.feed('London tomorrow', quiet(700))
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.deepEqual(sent, ["what's the weather in London tomorrow"])
  })

  test('a transcriber full stop is not treated as the speaker finishing', () => {
    // Scribe punctuates every segment. This used to send immediately.
    const { a, sent } = rig()
    a.feed("What's the weather in London.", quiet(650))
    assert.deepEqual(sent, [], 'sent with only 650ms of silence')
    mock.timers.tick(300)
    a.activity() // they carry on
    mock.timers.tick(5000) // and speak for a while
    a.feed('And what about Paris?', quiet(650))
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.deepEqual(sent, ["What's the weather in London. And what about Paris?"])
  })

  test('speech resuming cancels a pending send', () => {
    // The browser engine never told the assembler about new speech, so a hold
    // timer set during the pause went off in the middle of the second half.
    const { a, sent } = rig()
    a.feed('remind me to call the garage', quiet(700))
    mock.timers.tick(300) // timer would fire at +500ms
    a.activity()
    mock.timers.tick(10_000) // a long second clause
    assert.deepEqual(sent, [])
    a.feed('about the brake pads on Thursday', quiet(700))
    mock.timers.tick(500)
    assert.deepEqual(sent, ['remind me to call the garage about the brake pads on Thursday'])
  })

  test('a transcript arriving while the user is still speaking decides nothing', () => {
    const { a, sent } = rig()
    a.feed('Compare the torque figures.', talking)
    mock.timers.tick(15_000)
    assert.deepEqual(sent, [])
    a.feed('for both engines', quiet(1200))
    assert.deepEqual(sent, ['Compare the torque figures. for both engines'])
  })

  test('there is no overall ceiling that cuts off a long, paused question', () => {
    // The old MAX_HOLD_MS was measured from the FIRST fragment, so any
    // question with pauses adding up to six seconds was sent mid-sentence.
    const { a, sent } = rig()
    const parts = ['I need the service history', 'for the blue van', 'and the', 'tyre pressures']
    for (const p of parts) {
      a.feed(p, quiet(700))
      mock.timers.tick(400)
      a.activity()
      mock.timers.tick(3000)
    }
    assert.deepEqual(sent, [])
    mock.timers.tick(30_000) // only the stuck-detector safety net remains
    assert.equal(sent.length, 1)
  })

  test('push-to-talk never sends on silence, only on finish', () => {
    const { a, sent } = rig({ inputMode: 'push' })
    a.feed('Read me the fault codes.', quiet(5000))
    mock.timers.tick(60_000)
    assert.deepEqual(sent, [])
    a.feed('All of them.', quiet(5000))
    a.flush()
    assert.deepEqual(sent, ['Read me the fault codes. All of them.'])
  })

  test('an empty segment (a cough) lets a finished sentence go', () => {
    const { a, sent } = rig()
    a.feed('What time is it in Tokyo?', quiet(400))
    a.activity() // cough
    a.settle(1300) // transcribed to nothing, and the room is quiet again
    assert.deepEqual(sent, ['What time is it in Tokyo?'])
  })

  test('cancel discards held words', () => {
    const { a, sent } = rig()
    a.feed('open the', quiet(700))
    a.cancel()
    mock.timers.tick(20_000)
    assert.deepEqual(sent, [])
    assert.equal(a.held(), '')
  })
})

describe('assembler: long questions', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
  afterEach(() => mock.timers.reset())

  test('a long question in many segments arrives as one turn', () => {
    const { a, sent, partials } = rig()
    const segments = [
      'Jarvis I want you to look up',
      'the recommended oil change interval',
      'for a twenty nineteen diesel transit',
      'that mostly does short urban trips',
      'and then tell me whether',
      "I'm overdue given it's done eleven thousand miles since the last one",
    ]
    for (const s of segments) {
      a.feed(s, quiet(700))
      // A natural breath between phrases, under the end-of-sentence window.
      mock.timers.tick(300)
      a.activity()
      mock.timers.tick(2500)
    }
    assert.equal(sent.length, 0)
    a.settle(ENDPOINT_DEFAULTS.endSilenceMs)
    assert.equal(sent.length, 1)
    assert.equal(sent[0], segments.join(' '))
    assert.equal(sent[0].split(' ').length > 40, true)
    // The caption grew with the sentence rather than showing one fragment.
    assert.equal(partials.at(-1), segments.join(' '))
  })

  test('a completed question still goes promptly', () => {
    const { a, sent } = rig()
    a.feed('What is the tyre pressure for the front axle?', quiet(700))
    mock.timers.tick(ENDPOINT_DEFAULTS.endSilenceMs - 700 - 1)
    assert.deepEqual(sent, [])
    mock.timers.tick(1)
    assert.equal(sent.length, 1)
  })

  test('silence already elapsed counts toward the wait', () => {
    const { a, sent } = rig()
    a.feed('Show me the wiring diagram for the alternator.', quiet(1500))
    assert.equal(sent.length, 1)
  })

  test('settings changes apply to the next decision', () => {
    const r = rig()
    r.set({ endSilenceMs: 3000 })
    r.a.feed('Show me the wiring diagram for the alternator.', quiet(1500))
    mock.timers.tick(1499)
    assert.deepEqual(r.sent, [])
    mock.timers.tick(1)
    assert.equal(r.sent.length, 1)
  })
})

describe('looksUnfinished', () => {
  for (const t of [
    'what is the weather in',
    'tell me about the',
    'and',
    'find the cheapest,',
    'what about...',
    'check the brakes and…',
    'What is the weather in.', // punctuated by the transcriber
    'look up the um',
    'hello there', // two words
    // A registration still being read out.
    'add James Wilson, phone 07700 900123, number plate',
    'add number plate GK53',
    'his registration is G K five three',
    'add reg G K',
  ]) {
    test(`unfinished: "${t}"`, () => assert.equal(looksUnfinished(t), true))
  }
  for (const t of [
    'what is the weather in London',
    'What time is it?',
    'stop',
    'never mind',
    'read me the last three fault codes',
    'add James Wilson, phone 07700 900123, number plate GK53 UJL.',
    'his registration is G K five three U J L',
    'add reg BMW 320',
  ]) {
    test(`finished: "${t}"`, () => assert.equal(looksUnfinished(t), false))
  }
})

describe('normaliseSettings', () => {
  test('defaults for garbage', () => {
    assert.deepEqual(normaliseSettings(null), ENDPOINT_DEFAULTS)
    assert.deepEqual(normaliseSettings('x'), ENDPOINT_DEFAULTS)
    assert.deepEqual(normaliseSettings({ endSilenceMs: 'slow' }), ENDPOINT_DEFAULTS)
  })
  test('clamps to limits', () => {
    const s = normaliseSettings({ endSilenceMs: 1, continueSilenceMs: 999_999 })
    assert.equal(s.endSilenceMs, 500)
    assert.equal(s.continueSilenceMs, 8000)
  })
  test('the unfinished wait is never shorter than the finished one', () => {
    const s = normaliseSettings({ endSilenceMs: 3500, continueSilenceMs: 1000 })
    assert.equal(s.continueSilenceMs, 3500)
  })
  test('input mode', () => {
    assert.equal(normaliseSettings({ inputMode: 'push' }).inputMode, 'push')
    assert.equal(normaliseSettings({ inputMode: 'walkie' }).inputMode, 'auto')
  })
})

describe('wake word', () => {
  test('"Hi job is", as the on-device recogniser hears "Hi Jarvis", wakes only after the greeting', () => {
    assert.equal(WAKE.test('Hi job is'), true)
    assert.equal(afterWake("Hi job is James Wilson's car registration is BD51 SMR"), "James Wilson's car registration is BD51 SMR")
    for (const t of ['the job is done', 'Hi, the job is done', 'that job is finished']) {
      assert.equal(WAKE.test(t), false, t)
      assert.equal(wakePattern(true).test(t), false, t)
    }
  })
  test('strips the name and keeps the command', () => {
    assert.equal(afterWake("Hey Jarvis, what's the weather"), "what's the weather")
    assert.equal(afterWake('hi travis open the camera'), 'open the camera')
    assert.equal(afterWake('hey jarvis'), '')
  })

  test('"Hey Jarvis" and "Hi Jarvis" wake him; the bare name does not', () => {
    for (const said of ['Hey Jarvis', 'hi jarvis', 'Hey, Jarvis', 'hi travis', 'so hey jarvis what is P0299']) {
      assert.ok(WAKE.test(said), said)
    }
    for (const said of ['Jarvis', 'jarvis open the camera', 'ask Jarvis about it', 'ok jarvis', 'yo jarvis', "they Jarvis'd it"]) {
      assert.ok(!WAKE.test(said), said)
    }
  })

  test('a possessive never wakes him, in either configuration (Codex review)', () => {
    for (const pattern of [WAKE, wakePattern(true)]) {
      for (const said of ["Hi Jarvis's car needs repairs", 'Hi Jarvis’s car needs repairs', "hey jarvis's job", 'Jarvis’s']) {
        assert.ok(!pattern.test(said), `${pattern} ${said}`)
        assert.equal(afterWake(said, pattern), '')
      }
    }
  })

  test('the bare name wakes him only when switched on', () => {
    const bare = wakePattern(true)
    assert.ok(bare.test('Jarvis'))
    assert.equal(afterWake('jarvis open the camera', bare), 'open the camera')
  })
})

describe('standby wake from a transcribed segment', () => {
  test('the phrase, clearly, at the start wakes him and keeps the command', () => {
    for (const [said, rest] of [
      ['Hey Jarvis.', ''],
      ['hi jarvis', ''],
      ['Hey, Jarvis!', ''],
      ['  Hi Jarvis, add number plate GK53 UJL', 'add number plate GK53 UJL'],
      ["Um, hey Jarvis, what's the oil spec?", "what's the oil spec?"],
      ['Okay, hi Jarvis.', ''],
      ['“Hey Jarvis, open the camera.”', 'open the camera.”'],
      ['Um? Hey Jarvis', ''],
      ['Hey — Jarvis!', ''],
      ['Hi job is.', ''],
      ["Hi job is James Wilson's car", "James Wilson's car"],
    ]) {
      assert.equal(standbyWake(said), rest, said)
    }
  })

  test('partial, similar and passing mentions do not wake him', () => {
    for (const said of [
      'Jarvis.',
      'Okay Jarvis.',
      'Hey Travis.',
      'hi travis open the camera',
      'Hi Harvey.',
      'Hey Jarv.',
      "Hey, Java's.",
      'Hey.',
      'Hi there, is the Jaguar ready?',
      'Hi, the job is done.',
      'the job is done',
      "Hey, Jarvis's car is on the lift.",
      'I told the customer you just say hey Jarvis and it listens.',
      'The new system is called Jarvis, and hi Jarvis wakes it up.',
      'Right, so hey Jarvis is what you say.',
      'Hey Jarvisson.',
      'Hey Jarvis’ car is ready.',
      'Hey Jarvisʼs car',
      'Hey Jarvis-sounding voice',
      'Hey Jarvisé',
      'Okay Jarvis.',
      'Well, so hey Jarvis',
    ]) {
      assert.equal(standbyWake(said), null, said)
    }
  })

  test('the bare name wakes him from standby only when switched on, and still only at the start', () => {
    assert.equal(standbyWake('Jarvis, open the camera'), null)
    assert.equal(standbyWake('Jarvis, open the camera', true), 'open the camera')
    assert.equal(standbyWake('Hi job is', true), '')
    assert.equal(standbyWake('ask Jarvis about it', true), null)
    assert.equal(standbyWake('the job is done', true), null)
    assert.equal(standbyWake('Hey hey job is done', true), null)
    assert.equal(standbyWake("Jarvis's car", true), null)
  })
})

describe('interrupt phrase', () => {
  test('a possessive does not interrupt him, with either apostrophe', () => {
    for (const said of ["hi Jarvis's car needs repairs", 'hi Jarvis’s car needs repairs']) {
      assert.equal(isInterrupt(said, ''), false, said)
    }
    assert.equal(isInterrupt('hi Jarvis, stop', ''), true)
  })

  test('only "Hi Jarvis" interrupts', () => {
    for (const t of ['Hi Jarvis', 'hi, Jarvis.', 'Hi Jarvis what time is it', 'and then hi jarvis']) {
      assert.ok(isInterrupt(t), t)
    }
    for (const t of [
      'Hey Jarvis',
      'Jarvis',
      'ok Jarvis',
      'hi Travis',
      'hi Jarvis\'s car',
      'stop',
      'hi',
      'jarvis hi',
      'which is the high Jarvis',
      'shi jarvis',
    ]) {
      assert.equal(isInterrupt(t), false, t)
    }
  })

  test('not when he is saying the phrase himself', () => {
    assert.equal(isInterrupt('hi jarvis', 'You can say "Hi, Jarvis" to stop me.'), false)
    assert.ok(isInterrupt('hi jarvis', 'The forecast for London is dry.'))
  })

  test('what follows it is the start of the next question', () => {
    assert.equal(afterInterrupt('Hi Jarvis, what is the tyre pressure?'), 'what is the tyre pressure?')
    assert.equal(afterInterrupt('Hi Jarvis.'), '')
  })
})

describe('assembler: sound that is not the speaker', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
  afterEach(() => mock.timers.reset())

  test('a held command is sent the moment the speaker’s own silence is long enough, however often other sound calls activity()', () => {
    const { a, sent } = rig({ continueSilenceMs: 3000 })
    a.feed('what should the boost pressure be and', quiet(650))
    // Something else keeps opening the detector every 20 s: each start holds again.
    for (let i = 0; i < 4; i++) {
      mock.timers.tick(i ? 20_000 : 500)
      a.activity()
    }
    assert.deepEqual(sent, [], 'held while it keeps being extended, as before')
    // A rejection of that sound settles on the speaker's own silence (80 s): sent at once.
    a.settle(80_000)
    assert.deepEqual(sent, ['what should the boost pressure be and'])
  })
})
