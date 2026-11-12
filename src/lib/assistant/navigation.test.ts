import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AREAS, AUTO_MENU, areaAfter, isCurrent, matchNavCommand, OVERVIEW, routeFor, viewOf, type Workspaces } from './navigation'
import { AUTOMOTIVE_PANELS, deckShown, panelsFor } from './layout'
import { matchDisplayCommand, squash } from './displayCommands'

const nav = (s: string) => matchNavCommand(squash(s))

test('voice navigation between the four areas', () => {
  assert.deepEqual(nav('Open Automotive'), { area: 'automotive' })
  assert.deepEqual(nav('open the automotive workspace'), { area: 'automotive' })
  assert.deepEqual(nav('take me to the workshop'), { area: 'automotive' })
  assert.deepEqual(nav('Return home'), { area: 'home' })
  assert.deepEqual(nav('go home'), { area: 'home' })
  assert.deepEqual(nav('back to the home screen'), { area: 'home' })
  assert.deepEqual(nav('Open settings'), { area: 'settings' })
  assert.deepEqual(nav('can you open my settings please'), { area: 'settings' })
  assert.deepEqual(nav('open the library'), { area: 'library' })
  assert.deepEqual(nav('show me the conversation history'), { area: 'library' })
})

test('voice navigation inside Automotive', () => {
  assert.deepEqual(nav('Show vehicle diagnostics'), { area: 'automotive', view: { kind: 'scan', tab: 'findings' } })
  assert.deepEqual(nav('open live data'), { area: 'automotive', view: { kind: 'scan', tab: 'live' } })
  assert.deepEqual(nav('show the scan imports'), { area: 'automotive', view: { kind: 'scan', tab: 'cases' } })
  assert.deepEqual(nav('open the scan report'), { area: 'automotive', view: { kind: 'scan', tab: 'report' } })
  assert.deepEqual(nav('show registrations'), { area: 'automotive', view: { kind: 'records', tab: 'vehicles' } })
  assert.deepEqual(nav('open receipts'), { area: 'automotive', view: { kind: 'records', tab: 'receipt' } })
})

test('ordinary questions and other commands are not navigation', () => {
  for (const s of [
    'what is the weather like at home',
    'open my last report',
    'open garage records',
    'open customers',
    'show it again',
    'how do I get home quickly',
    'open the bonnet',
    'show me the chart',
  ]) {
    assert.equal(nav(s), null, s)
  }
})

test('navigation reaches the display command layer, which keeps its own commands', () => {
  assert.deepEqual(matchDisplayCommand('Open Automotive'), { kind: 'navigate', area: 'automotive' })
  assert.deepEqual(matchDisplayCommand('Return home.'), { kind: 'navigate', area: 'home' })
  assert.deepEqual(matchDisplayCommand('open my last report'), { kind: 'open', which: 'last', target: 'report' })
  assert.deepEqual(matchDisplayCommand('show it on screen'), { kind: 'show' })
  assert.deepEqual(matchDisplayCommand('maximise that chart'), { kind: 'maximise', target: 'chart' })
  assert.deepEqual(matchDisplayCommand('close the report'), { kind: 'close' })
  assert.deepEqual(matchDisplayCommand('go to sleep'), { kind: 'sleep' })
  // Open Garage Records stays a Garage Records command.
  assert.equal(matchDisplayCommand('open garage records'), null)
})

test('"done" ticks a step only while walking through', () => {
  assert.deepEqual(matchDisplayCommand('done', { walking: true }), { kind: 'walk', step: 'done' })
  assert.deepEqual(matchDisplayCommand("that's done", { walking: true }), { kind: 'walk', step: 'done' })
  assert.deepEqual(matchDisplayCommand('tick it off', { walking: true }), { kind: 'walk', step: 'done' })
  assert.equal(matchDisplayCommand('done', { walking: false }), null)
})

test('routeFor: only Automotive keeps a workspace open', () => {
  for (const a of AREAS) {
    if (a.id === 'automotive') continue
    assert.deepEqual(routeFor(a.id, { kind: 'scan', tab: 'live' }), { scan: null, records: null }, a.id)
  }
  assert.deepEqual(routeFor('automotive'), { scan: null, records: null })
  assert.deepEqual(routeFor('automotive', { kind: 'scan', tab: 'live' }), { scan: 'live', records: null })
  assert.deepEqual(routeFor('automotive', { kind: 'records', tab: 'purchases' }), { scan: null, records: 'purchases' })
})

const ws = (o: Partial<Workspaces> = {}): Workspaces => ({ scanOpen: false, scanTab: 'findings', recordsOpen: false, recordsTab: 'customers', ...o })

test('a workspace opening anywhere brings Automotive forward; closing one does not move the user', () => {
  assert.equal(areaAfter('home', ws(), ws({ recordsOpen: true })), 'automotive')
  assert.equal(areaAfter('library', ws(), ws({ scanOpen: true })), 'automotive')
  assert.equal(areaAfter('automotive', ws({ recordsOpen: true }), ws()), 'automotive')
  assert.equal(areaAfter('home', ws({ scanOpen: true }), ws({ scanOpen: true, scanTab: 'live' })), 'home')
  assert.equal(areaAfter('settings', ws(), ws()), 'settings')
})

test('the menu highlights the view on screen', () => {
  assert.deepEqual(viewOf(ws()), OVERVIEW)
  assert.deepEqual(viewOf(ws({ scanOpen: true, scanTab: 'review' })), { kind: 'scan', tab: 'review' })
  assert.deepEqual(viewOf(ws({ scanOpen: true, recordsOpen: true, recordsTab: 'activity' })), { kind: 'records', tab: 'activity' })
  const current = (now: ReturnType<typeof viewOf>) => AUTO_MENU.filter((e) => isCurrent(e.view, now)).map((e) => e.label)
  assert.deepEqual(current(OVERVIEW), ['Overview'])
  assert.deepEqual(current({ kind: 'scan', tab: 'review' }), ['Test Review'])
  assert.deepEqual(current({ kind: 'scan', tab: 'live' }), ['Live Data'])
  assert.deepEqual(current({ kind: 'records', tab: 'vehicles' }), ['Registrations'])
})

test('every garage tool is reachable from the Automotive menu', () => {
  const labels = AUTO_MENU.map((e) => e.label)
  for (const l of ['Overview', 'Vehicle Diagnostics', 'Live Data', 'Test Review', 'Scan Imports', 'Reports', 'Garage Records', 'Registrations', 'Purchases', 'Receipts', 'Activity']) {
    assert.ok(labels.includes(l), l)
  }
})

test('Home shows the assistant and nothing from the workshop', () => {
  for (const open of [{ scanOpen: false, recordsOpen: false }, { scanOpen: true, recordsOpen: true }]) {
    const home = panelsFor('home', open)
    for (const p of AUTOMOTIVE_PANELS) assert.equal(home.has(p), false, p)
  }
  assert.ok(panelsFor('automotive', { scanOpen: false, recordsOpen: false }).has('autoMenu'))
  assert.ok(panelsFor('automotive', { scanOpen: false, recordsOpen: false }).has('overview'))
  // An open workspace takes the main area: the overview makes way, the menu stays.
  const busy = panelsFor('automotive', { scanOpen: true, recordsOpen: false })
  assert.ok(busy.has('autoMenu'))
  assert.equal(busy.has('overview'), false)
})

test('idle Home has no panels at all: the core alone', () => {
  assert.equal(panelsFor('home', { scanOpen: false, recordsOpen: false }).size, 0)
})

test('the conversation deck is shown on Home and Automotive, not over a full page', () => {
  assert.equal(deckShown('home'), true)
  assert.equal(deckShown('automotive'), true)
  assert.equal(deckShown('library'), false)
  assert.equal(deckShown('settings'), false)
})
