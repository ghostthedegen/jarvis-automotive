import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { REGISTRY } from './registry.ts'
import { itemsFromText, resolveItem, resolveRequest, summarise } from './resolve.ts'
import { parseVisualRequest, type ImageEntry, type VisualItem } from './types.ts'

const item = (component: string, extra: Partial<VisualItem> = {}): VisualItem => ({
  component,
  visualType: 'any',
  relevance: undefined,
  searchTerms: [],
  oemPartNumber: undefined,
  applicability: 'generic',
  confidence: 'medium',
  ...extra,
})

const BMW = { make: 'BMW', model: '320d', year: 2015, engine: 'N47' }

describe('matching the component that was discussed', () => {
  test('a turbocharger explanation shows the turbocharger', () => {
    assert.equal(resolveItem(item('Turbocharger'), REGISTRY).image?.id, 'turbocharger-generic')
    assert.equal(resolveItem(item('turbo'), REGISTRY).image?.id, 'turbocharger-generic')
  })

  test('moving on to the EGR valve shows the EGR valve, not the turbo', () => {
    const turbo = parseVisualRequest({ topic: 'P0299', items: [{ component: 'turbocharger' }] })!
    const egr = parseVisualRequest({ topic: 'P0401', items: [{ component: 'EGR valve' }] })!
    assert.deepEqual(resolveRequest(turbo, REGISTRY, 'a').visuals.map((v) => v.image?.id), ['turbocharger-generic'])
    assert.deepEqual(resolveRequest(egr, REGISTRY, 'b').visuals.map((v) => v.image?.id), ['egr-valve-generic'])
  })

  test('the longest phrase wins: an EGR cooler is not an EGR valve', () => {
    assert.equal(resolveItem(item('EGR cooler'), REGISTRY).image?.id, 'egr-cooler-generic')
    assert.equal(resolveItem(item('EGR'), REGISTRY).image?.id, 'egr-valve-generic')
    assert.equal(resolveItem(item('turbo actuator'), REGISTRY).image?.id, 'vnt-actuator-generic')
  })

  test('search terms can carry the match when the component name is loose', () => {
    const r = resolveItem(item('Charge air system', { searchTerms: ['intercooler', 'boost hose'] }), REGISTRY)
    assert.equal(r.image?.id, 'intercooler-boost-hoses-generic')
  })

  test('a search term that only contains an alias does not match (found against the live model)', () => {
    // Claude asked for the boost control solenoid with these terms, and the
    // "turbo actuator" inside the first one put the VNT actuator on screen
    // captioned as the solenoid.
    for (const searchTerms of [['turbo actuator solenoid', 'boost pressure control valve', 'N75 valve'], ['vacuum solenoid', 'boost actuator']]) {
      assert.equal(resolveItem(item('Boost control solenoid', { searchTerms }), REGISTRY).image, null, searchTerms.join())
    }
  })

  test('the closest picture is labelled as the closest, not as what was asked for', () => {
    const r = resolveItem(item('EGR valve position sensor and connector'), REGISTRY)
    assert.equal(r.image?.id, 'egr-valve-generic')
    assert.ok(r.notes.some((n) => /Closest available picture: egr valve — not the egr valve position sensor and connector itself/.test(n)), r.notes.join('|'))
    const text = summarise(resolveRequest({ topic: 't', items: [r.item] }, REGISTRY, 'x'))
    assert.match(text, /no picture of it; the closest picture shown is the EGR valve/)
    assert.equal(resolveItem(item('egr valve'), REGISTRY).notes.some((n) => /Closest/.test(n)), false)
  })

  test('tags alone never pull in a picture', () => {
    // "boost" is a tag on four entries and an alias on none.
    assert.equal(resolveItem(item('boost'), REGISTRY).image, null)
  })

  test('the P0299 set covers what exists and says what does not', () => {
    const req = parseVisualRequest({
      topic: 'P0299 underboost',
      vehicle: BMW,
      items: [
        { component: 'Turbocharger' },
        { component: 'Boost hoses' },
        { component: 'Boost pressure sensor' },
        { component: 'Boost control solenoid' },
      ],
    })!
    const set = resolveRequest(req, REGISTRY, 's1')
    assert.deepEqual(
      set.visuals.map((v) => v.image?.id ?? null),
      ['turbocharger-generic', 'intercooler-boost-hoses-generic', 'boost-pressure-sensor-generic', null],
    )
    assert.match(set.visuals[3].notes[0], /No suitable image of the boost control solenoid/)
  })

  test('one picture is shown once', () => {
    const req = parseVisualRequest({ topic: 't', items: [{ component: 'turbo' }, { component: 'turbocharger' }] })!
    assert.equal(resolveRequest(req, REGISTRY, 'x').visuals.length, 1)
  })
})

describe('never claiming a picture is of this vehicle', () => {
  test('generic library images are labelled generic even for a named BMW', () => {
    const r = resolveItem(item('turbocharger', { applicability: 'vehicle_specific' }), REGISTRY, BMW)
    assert.equal(r.specificity, 'generic')
    assert.ok(r.notes.some((n) => /not the part fitted to the BMW 320d N47 2015/.test(n)), r.notes.join('|'))
    assert.ok(r.notes.some((n) => /vehicle-specific image is not available/.test(n)))
    assert.ok(r.notes.some((n) => /AI-generated/.test(n)))
  })

  const verified: ImageEntry = {
    ...REGISTRY[0],
    id: 'n47-turbo-photo',
    kind: 'photo',
    tier: 'mechanic_upload',
    generator: undefined,
    vehicle: { make: 'BMW', model: '320d', years: [2010, 2016], engine: 'N47D20', verifiedBy: 'workshop' },
  }

  test('a verified photo is preferred and labelled verified only for a matching vehicle', () => {
    const lib = [...REGISTRY, verified]
    const r = resolveItem(item('turbocharger'), lib, { ...BMW, engine: 'N47D20' })
    assert.equal(r.image?.id, 'n47-turbo-photo')
    assert.equal(r.specificity, 'vehicle_verified')
  })

  test("another car's verified photo is not shown at all", () => {
    const lib = [...REGISTRY, verified]
    for (const v of [
      { make: 'Audi', model: 'A4', year: 2015 },
      { make: 'BMW', model: '320d', year: 2019, engine: 'N47D20' }, // outside the years
      { make: 'BMW', model: '320d', engine: 'N47D20' }, // year unknown
      undefined,
    ]) {
      const r = resolveItem(item('turbocharger'), lib, v)
      assert.equal(r.image?.id, 'turbocharger-generic', JSON.stringify(v))
      assert.equal(r.specificity, 'generic')
    }
  })

  test('the summary given back to Claude says generic in so many words', () => {
    const req = parseVisualRequest({ topic: 't', vehicle: BMW, items: [{ component: 'turbo' }, { component: 'boost solenoid' }] })!
    const text = summarise(resolveRequest(req, REGISTRY, 'x'))
    assert.match(text, /generic illustration, NOT of this specific vehicle, AI-generated/)
    assert.match(text, /boost solenoid: NOT shown/)
  })

  test('a photo request answered by an illustration says so', () => {
    const r = resolveItem(item('EGR valve', { visualType: 'photo' }), REGISTRY)
    assert.ok(r.notes.includes('No photograph available; showing an illustration.'), r.notes.join('|'))
  })
})

describe('untrusted request metadata', () => {
  test('garbage and empty requests produce no pictures, not an error', () => {
    for (const raw of [null, undefined, 'turbo', 42, {}, { items: 'turbo' }, { items: [] }, { items: [{}] }, { items: [{ component: '' }] }]) {
      assert.equal(parseVisualRequest(raw), null, JSON.stringify(raw))
    }
  })

  test('a bad field costs that field, not the item', () => {
    const req = parseVisualRequest({
      topic: 'P0299',
      vehicle: { make: 'BMW', year: 'twenty fifteen', engine: 42 },
      items: [
        { component: 'turbo', visualType: 'hologram', confidence: 'fairly', searchTerms: 'boost', applicability: 7 },
        { nope: true },
        { component: 'x'.repeat(500) },
      ],
    })!
    assert.equal(req.items.length, 1)
    assert.deepEqual(
      { ...req.items[0] },
      { component: 'turbo', visualType: 'any', confidence: 'medium', searchTerms: [], applicability: 'generic' },
    )
    assert.equal(req.vehicle?.make, 'BMW')
    assert.equal(req.vehicle?.year, undefined)
    assert.equal(req.vehicle?.engine, undefined)
  })

  test('at most four items are kept', () => {
    const req = parseVisualRequest({ items: Array.from({ length: 9 }, (_, i) => ({ component: `part ${i}` })) })!
    assert.equal(req.items.length, 4)
    assert.equal(req.topic, 'part 0')
  })
})

describe('fallback matching from the conversation text', () => {
  test('finds plainly named components in order of mention', () => {
    const items = itemsFromText('Check the intercooler hoses first, then the turbocharger itself.', REGISTRY)
    assert.deepEqual(items.map((i) => i.component), ['Intercooler and boost hoses', 'Turbocharger'])
  })

  test('a name ended by punctuation or a plain verb counts', () => {
    assert.deepEqual(itemsFromText('Start at the EGR valve.', REGISTRY).map((i) => i.component), ['EGR valve'])
    assert.deepEqual(itemsFromText('the glow plugs are tired', REGISTRY).map((i) => i.component), ['Glow plug'])
    assert.deepEqual(itemsFromText('mass air flow sensor', REGISTRY).map((i) => i.component), ['Mass air flow sensor'])
  })

  test('ignores short ambiguous words and unrelated talk', () => {
    assert.deepEqual(itemsFromText('The weather in London is twelve degrees, sir.', REGISTRY), [])
    assert.deepEqual(itemsFromText('egr', REGISTRY), [])
  })

  test('an alias at the front of a longer part name is not that part (Codex review)', () => {
    assert.deepEqual(itemsFromText('Inspect the turbo actuator solenoid and EGR valve position sensor', REGISTRY), [])
    assert.deepEqual(itemsFromText('Check the turbo oil feed pipe.', REGISTRY), [])
    assert.deepEqual(itemsFromText('Check the mass air flow sensor ground wire', REGISTRY), [])
    assert.deepEqual(itemsFromText('Inspect the intercooler mounting bush', REGISTRY), [])
    // ...but a later, standalone mention still counts.
    const items = itemsFromText('Replace the turbocharger feed pipe, then check the turbocharger for shaft play.', REGISTRY)
    assert.deepEqual(items.map((i) => i.component), ['Turbocharger'])
  })

  test('the longer phrase that contains a shorter one wins', () => {
    const items = itemsFromText('Inspect the EGR cooler for coolant leaks.', REGISTRY)
    assert.deepEqual(items.map((i) => i.component), ['EGR cooler'])
  })
})
