import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')

test('App: the research intent runs after garage commands and before display commands, and uses the public speaker like answerDisplay', () => {
  const app = read('App.tsx')
  const garage = app.indexOf('const garageCmd = matchGarageCommand')
  const research = app.indexOf('matchResearchIntent(said, researchCtx())')
  const display = app.indexOf('const display = garageCmd ? null : matchDisplayCommand')
  assert.ok(garage > 0 && garage < research && research < display, 'order: garage, research, display')
  assert.ok(app.includes('garageCmd ? null : matchResearchIntent'), 'a pending garage confirmation keeps priority')
  const block = app.slice(app.indexOf('const sayResearch'), app.indexOf('const runResearch'))
  assert.ok(block.includes('createSpeaker()') && block.includes('addresser.opening(text)') && block.includes('spk.end()'))
  assert.ok(block.includes('inTray.current'), 'nothing is spoken while the window is hidden')
})

test('App: the card and workspace are mounted beside the HUD, and the research walk is cut off with the rest', () => {
  const app = read('App.tsx')
  assert.ok(app.includes('<ResearchCard />') && app.includes('<ResearchWorkspace />'))
  assert.ok((app.match(/researchWalker\.current\.interrupted\(\)/g) ?? []).length >= 3)
  assert.ok(app.includes("researchWalker.current.stop()"))
})

test('Shell: the core makes way when the research workspace is open, without a conditional hook', () => {
  const shell = read('ui/Shell.tsx')
  assert.ok(shell.includes('const researchOpen = useResearch((s) => s.workspaceOpen)'))
  assert.ok(shell.includes('|| researchOpen'))
})

test('bridge client: one extra export pair and a single research branch', () => {
  const bridge = read('lib/bridge.ts')
  assert.ok(bridge.includes('export function watchResearch'))
  assert.ok(bridge.includes('export async function sendFrame'))
  assert.equal((bridge.match(/startsWith\('research\.'\)/g) ?? []).length, 1)
})

test('the research stylesheet is loaded by the app entry, not by the components (so tests need no CSS loader)', () => {
  assert.ok(read('main.tsx').includes("import './ui/research/research.css'"))
  assert.ok(!/\.css'/.test(read('ui/research/ResearchCard.tsx')))
})

test('presentation routes compact and workspace reports only from the present command', () => {
  const app = read('App.tsx')
  const present = app.slice(app.indexOf("case 'present':"), app.indexOf("case 'decline':"))
  // The routing itself lives in completion.ts (presentReport) and is called only from the present command.
  assert.ok(present.includes('presentReport(r.report'))
  assert.ok(present.includes('showCompact: compactResearch'))
  assert.ok(present.includes("openWorkspace: () => d({ t: 'present' })"))
  assert.ok(read('lib/research/completion.ts').includes("selectPresentation(report) === 'compact'"))
  const hooks = app.slice(app.indexOf('setResearchHooks({'), app.indexOf('setResearchCommandHandler(', app.indexOf('setResearchHooks({')))
  assert.ok(hooks.includes('announceReady(report'))
  assert.ok(!hooks.includes('compactResearch') && !hooks.includes("t: 'present'"))
})
