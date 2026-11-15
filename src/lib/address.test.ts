import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coerceProfile, type OwnerProfile } from './owner.ts'
import {
  LONG_IDLE_MS,
  addresses,
  attentionLines,
  createAddresser,
  greetingLine,
  insertName,
  momentOf,
  speechSamples,
  stripAddress,
} from './address.ts'

/** The local test profile: Tam, the owner, name used naturally, formal off. */
const TAM = coerceProfile({ preferredName: 'Tam', nameFrequency: 'naturally' })

function session(p: OwnerProfile = TAM) {
  let now = 1_000_000
  const a = createAddresser(() => p, () => now)
  return { a, wait: (ms: number) => void (now += ms) }
}

const count = (text: string, word: string) => (text.match(new RegExp(`\\b${word}\\b`, 'gi')) ?? []).length

test('address: startup greeting uses the name', () => {
  assert.equal(greetingLine(TAM, 9), 'Good morning, Tam. JARVIS is ready.')
  assert.equal(greetingLine(TAM, 15), 'Good afternoon, Tam. JARVIS is ready.')
  assert.equal(greetingLine(TAM, 20), 'Good evening, Tam. JARVIS is ready.')
  assert.equal(greetingLine(coerceProfile({}), 9), 'Good morning. JARVIS is ready.')
  assert.equal(greetingLine(coerceProfile({ preferredName: 'Tam', formalAddress: true }), 9), 'Good morning, sir. JARVIS is ready.')
})

test('address: "sir" and "boss" are removed when formal address is off', () => {
  assert.equal(stripAddress('Saved, sir.'), 'Saved.')
  assert.equal(stripAddress('Yes, sir?'), 'Yes?')
  assert.equal(stripAddress('Sir?'), 'Yes?')
  assert.equal(stripAddress('Sir, the battery is at eleven percent.'), 'The battery is at eleven percent.')
  assert.equal(stripAddress('Actually, sir, the figure is lower.'), 'Actually, the figure is lower.')
  assert.equal(stripAddress('Got it boss.'), 'Got it.')
  assert.equal(stripAddress('Certainly, sir. Three codes are stored, boss.'), 'Certainly. Three codes are stored.')
  assert.equal(stripAddress("I didn't catch that registration clearly, sir — I heard \"gk\"."), 'I didn\'t catch that registration clearly — I heard "gk".'.replace(' — ', ' — '))
})

test('address: words that are part of the sentence are left alone', () => {
  assert.equal(stripAddress('Sir Isaac Newton wrote it.'), 'Sir Isaac Newton wrote it.')
  assert.equal(stripAddress("I'll tell the boss."), "I'll tell the boss.")
  assert.equal(stripAddress("Tam's car is booked in.", ['Tam']), "Tam's car is booked in.")
  assert.equal(stripAddress('Call Tam tomorrow.', ['Tam']), 'Call Tam tomorrow.')
})

test('address: formal address keeps "sir" and still drops "boss"', () => {
  assert.equal(stripAddress('Saved, sir.', [], 'sir'), 'Saved, sir.')
  assert.equal(stripAddress('Sir?', [], 'sir'), 'Sir?')
  assert.equal(stripAddress('Got it boss.', [], 'sir'), 'Got it.')
  assert.ok(addresses('Sir?', 'sir'))
})

test('address: the name goes where a person would put it', () => {
  assert.equal(insertName('On it. I’m checking the scan now.', 'Tam', 'ack'), 'On it, Tam. I’m checking the scan now.')
  assert.equal(insertName('You’re right—I misheard the registration.', 'Tam', 'correction'), 'You’re right, Tam—I misheard the registration.')
  assert.equal(insertName('Stop the engine.', 'Tam', 'warning'), 'Tam, stop the engine.')
  assert.equal(insertName('P0301 is stored.', 'Tam', 'warning'), 'Tam, P0301 is stored.')
  assert.equal(insertName('Yes?', 'Tam', 'ack'), 'Yes, Tam?')
  assert.equal(insertName('The battery is at 12.6 V and holding steady.', 'Tam', 'routine'), 'The battery is at 12.6 V and holding steady, Tam.')
  assert.equal(
    insertName('The battery voltage is within range for a car that has been standing for a week.', 'Tam', 'routine'),
    'The battery voltage is within range for a car that has been standing for a week.',
    'no natural place: left alone',
  )
})

test('address: what kind of moment a reply opens with', () => {
  assert.equal(momentOf('Stop the engine. Oil pressure is too low.'), 'warning')
  assert.equal(momentOf('The brakes have failed the test. Do not drive it.'), 'warning')
  assert.equal(momentOf('Actually, P0299 is underboost.'), 'correction')
  assert.equal(momentOf('You’re right—I misheard.'), 'correction')
  assert.equal(momentOf('Do you mean the Golf or the Polo?'), 'clarify')
  assert.equal(momentOf('I’ve got it. Three stored faults.'), 'completion')
  assert.equal(momentOf('The battery voltage is within range.'), 'routine')
})

test('address: a simple answer does not get the name', () => {
  const { a } = session()
  a.line('Good morning. JARVIS is ready.', 'greeting')
  a.beginTurn()
  assert.equal(a.opening('The battery voltage is within range.'), 'The battery voltage is within range.')
})

test('address: the name is used naturally — warnings, corrections, now and then — not every line', () => {
  const { a } = session()
  assert.match(a.line('Good morning. JARVIS is ready.', 'greeting'), /Tam/)
  const replies: string[] = []
  const lines = [
    'The battery voltage is within range.',
    'Three codes are stored.',
    'You’re right—I misheard the registration.',
    'Coolant is at 90 °C.',
    'The scan is open.',
    'The report is ready.',
    'P0301 is a misfire on cylinder one.',
    'The plug gap is fine.',
    'The coil reads normal.',
    'The injector is next.',
    'That one is clear.',
    'Stop the engine. Oil pressure is low.',
  ]
  for (const l of lines) {
    a.beginTurn()
    replies.push(a.opening(l))
  }
  const named = replies.filter((r) => /Tam/.test(r))
  assert.ok(named.length >= 2 && named.length <= 4, `named ${named.length} of ${replies.length}: ${named.join(' | ')}`)
  assert.ok(replies[2].startsWith('You’re right, Tam'), 'the correction gets the name')
  assert.ok(replies[11].startsWith('Tam, stop the engine'), 'the warning gets the name')
  assert.equal(replies[0], lines[0], 'the first plain answer after the greeting does not')
  // Never two replies in a row.
  for (let i = 1; i < replies.length; i++) assert.ok(!(/Tam/.test(replies[i]) && /Tam/.test(replies[i - 1])), `replies ${i - 1} and ${i}`)
})

test('address: never more than once in a reply, whatever came in', () => {
  const { a } = session()
  a.beginTurn()
  const out = a.line('Tam, stop. Sir, the oil, Tam. Boss, now, Tam.', 'warning')
  assert.equal(count(out, 'Tam'), 1, out)
  assert.equal(count(out, 'sir'), 0)
  assert.equal(count(out, 'boss'), 0)
})

test('address: the first reply after a long break uses the name again', () => {
  const { a, wait } = session()
  a.line('Good morning. JARVIS is ready.', 'greeting')
  a.beginTurn()
  a.opening('Three codes are stored.')
  wait(LONG_IDLE_MS + 1000)
  a.beginTurn()
  assert.equal(a.opening('The scan is still open.'), 'The scan is still open, Tam.')
  a.beginTurn()
  assert.equal(a.opening('The coil reads normal.'), 'The coil reads normal.')
})

test('address: frequency changes how often, never how many times per line', () => {
  const run = (nameFrequency: OwnerProfile['nameFrequency']) => {
    const { a } = session(coerceProfile({ preferredName: 'Tam', nameFrequency }))
    let n = 0
    for (let i = 0; i < 24; i++) {
      a.beginTurn()
      const out = a.opening(i % 6 === 5 ? 'Actually, that is the other sensor.' : 'The reading is normal.')
      assert.ok(count(out, 'Tam') <= 1)
      if (/Tam/.test(out)) n++
    }
    return n
  }
  const rarely = run('rarely')
  const naturally = run('naturally')
  const frequently = run('frequently')
  assert.equal(rarely, 0, 'rarely: greetings and warnings only')
  assert.ok(naturally > rarely && frequently > naturally, `${rarely} < ${naturally} < ${frequently}`)
})

test('address: with no name nobody is addressed, and nothing is invented', () => {
  const { a } = session(coerceProfile({}))
  a.beginTurn()
  assert.equal(a.line('Stop the engine, sir.', 'warning'), 'Stop the engine.')
  assert.equal(a.line('Good morning. JARVIS is ready.', 'greeting'), 'Good morning. JARVIS is ready.')
})

test('address: replies to his name never say sir unless formal', () => {
  for (const l of attentionLines(TAM)) assert.doesNotMatch(l, /\bsir\b/i)
  assert.ok(attentionLines(coerceProfile({ formalAddress: true })).includes('Yes, sir?'))
})

test('address: the speech samples cover the seven moments and say the name sparingly', () => {
  const samples = speechSamples(TAM, 9)
  assert.equal(samples[0].text, 'Good morning, Tam. JARVIS is ready.')
  const labels = samples.map((s) => s.label)
  for (const l of ['Greeting', 'Direct answer', 'Fault code', 'Registration', 'Longer task', 'Task complete', 'Correction', 'Urgent warning']) assert.ok(labels.includes(l), l)
  for (const s of samples) {
    assert.ok(count(s.text, 'Tam') <= 1, s.text)
    assert.doesNotMatch(s.text, /\bsir\b|\bboss\b/i)
  }
  assert.doesNotMatch(samples.find((s) => s.label === 'Direct answer')!.text, /Tam/)
  assert.match(samples.find((s) => s.label === 'Urgent warning')!.text, /^Tam, stop the engine\./)
})

test('address: a line that names twice keeps only the first', async () => {
  const { addressOnce } = await import('./address.ts')
  assert.equal(addressOnce('Tam, stop, Tam.', 'Tam', ['Tam']), 'Tam, stop.')
  assert.equal(addressOnce('On it, Tam. Done, Tam, sir.', 'Tam', ['Tam']), 'On it, Tam. Done.')
  assert.equal(addressOnce('You’re right, Tam—I misheard.', 'Tam', ['Tam']), 'You’re right, Tam—I misheard.')
})

test('address: two warnings in a row do not both use the name', () => {
  const { a } = session()
  a.beginTurn()
  a.beginTurn()
  assert.match(a.opening('Stop the engine.'), /^Tam, /)
  a.beginTurn()
  assert.doesNotMatch(a.opening('Don’t drive it yet.'), /Tam/)
})

test('address: names are redacted from anything kept outside the conversation', async () => {
  const { redactNames } = await import('./address.ts')
  assert.equal(redactNames('Good morning, Tam. JARVIS is ready.', ['Tam']), 'Good morning, [name]. JARVIS is ready.')
  // Names outside plain English letters are redacted too, and only as whole words.
  assert.equal(redactNames('Bonjour, Élodie.', ['Élodie']), 'Bonjour, [name].')
  assert.equal(redactNames('Yes, 李.', ['李']), 'Yes, [name].')
  assert.equal(redactNames('Tamsin and Tam.', ['Tam']), 'Tamsin and [name].')
})
