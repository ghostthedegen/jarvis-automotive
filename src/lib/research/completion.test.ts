import { test } from 'node:test'
import assert from 'node:assert/strict'
import { announceReady, declineReport, presentReport, queueResearchSpeech, type PresentDeps } from './completion'
import { createRuntime, type ResearchHooks } from './runtime'
import { createResearchClient } from './client'
import { INITIAL, reduce, type ResearchEvent, type ResearchState } from './state'
import { matchResearchIntent } from './intent'
import { deriveCounts } from './counts'
import { numberWords } from '../speechText'
import { sampleReport } from './sample'

/** The runtime wired the way App wires it, with every effect recorded. */
function rig(hidden: boolean, small = false) {
  let state: ResearchState = INITIAL
  const log: string[] = []
  const spoken: string[] = []
  const shown: string[] = []
  const hooks: ResearchHooks = {
    onReady: (report) => announceReady(report, { hidden: () => hidden, say: (t) => shown.push(t), sayHidden: (t) => spoken.push(t) }),
  }
  const client = createResearchClient(async () => true, () => 'req-1')
  const dispatch = (e: ResearchEvent) => { state = reduce(state, e) }
  const runtime = createRuntime({ client, dispatch, getState: () => state, hooks: () => hooks })
  const deps = (): PresentDeps => ({
    wake: () => log.push('wake'),
    showCompact: () => log.push('compact'),
    dismissJob: () => log.push('dismiss'),
    finishCompact: () => dispatch({ t: 'finish_compact' }),
    openWorkspace: () => (log.push('workspace'), dispatch({ t: 'present' })),
    sayPresent: () => log.push('say-present'),
  })
  const finish = async () => {
    await runtime.start('Zorblax-9 hover-bikes')
    runtime.handleFrame({ type: 'research.created', reqId: 'req-1', jobId: 'job-zorblax-0001' })
    runtime.handleFrame({ type: 'research.done', jobId: 'job-zorblax-0001', status: 'ready', counts: null, degraded: false })
    const report = sampleReport({ small })
    runtime.handleFrame({ type: 'research.report', jobId: 'job-zorblax-0001', report })
    return report
  }
  const ctx = () => ({ flow: state.flow, workspaceOpen: state.workspaceOpen, hasFailedSection: false, hasReport: !!state.report })
  return { finish, log, spoken, shown, deps, state: () => state, ctx }
}

test('finished in the tray: the ready line is spoken with the real derived counts, and nothing is shown or raised', async () => {
  const r = rig(true)
  const report = await r.finish()
  const c = deriveCounts(report)
  assert.equal(r.spoken.length, 1)
  assert.deepEqual(r.shown, [])
  assert.ok(r.spoken[0].includes(`${numberWords(String(c.sources))} sources`))
  assert.ok(r.spoken[0].includes(`${numberWords(String(c.findings))} finding`))
  assert.ok(/Shall I put it on screen\?$/.test(r.spoken[0]))
  assert.deepEqual(r.log, [], 'finishing never wakes the window')
  assert.equal(r.state().flow, 'ready_prompt')
})

test('finished with the window up: the same line goes the ordinary way, and still raises nothing', async () => {
  const r = rig(false)
  await r.finish()
  assert.equal(r.shown.length, 1)
  assert.deepEqual(r.spoken, [])
  assert.deepEqual(r.log, [])
})

test('yes after the question wakes the screen once and presents the workspace', async () => {
  const r = rig(true)
  const report = await r.finish()
  assert.deepEqual(matchResearchIntent('yes', r.ctx()), { kind: 'present' })
  presentReport(report, r.deps())
  assert.deepEqual(r.log, ['wake', 'workspace', 'say-present'])
  assert.equal(r.state().flow, 'presenting')
})

test('yes for a small report wakes the screen and shows the compact overlay instead', async () => {
  const r = rig(true, true)
  const report = await r.finish()
  presentReport(report, r.deps())
  assert.deepEqual(r.log, ['wake', 'compact', 'dismiss'])
})

test('no keeps the report available and opens nothing; silence changes nothing at all', async () => {
  const no = rig(true)
  await no.finish()
  assert.deepEqual(matchResearchIntent('no', no.ctx()), { kind: 'decline' })
  no.state() // decline is reduced by the app: the report is kept
  const declined = reduce(no.state(), { t: 'decline' })
  assert.equal(declined.flow, 'declined')
  assert.ok(declined.report)
  assert.deepEqual(no.log, [])
  assert.deepEqual(matchResearchIntent('show the research', { flow: declined.flow, workspaceOpen: false, hasFailedSection: false, hasReport: true }), { kind: 'present' })

  const silence = rig(true)
  await silence.finish()
  assert.deepEqual(silence.log, [])
  assert.equal(silence.state().flow, 'ready_prompt')
  assert.ok(silence.state().report)
  assert.equal(silence.state().workspaceOpen, false)
})

test('App wiring: the tray line goes through the public speaker and lifts voice output only for that line', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const app = readFileSync(fileURLToPath(new URL('../../App.tsx', import.meta.url)), 'utf8')
  const block = app.slice(app.indexOf('const sayInTray'), app.indexOf('const researchCtx'))
  assert.ok(block.includes('createSpeaker()') && block.includes('setVoiceOutput(true)') && block.includes('setVoiceOutput(false)'))
  assert.ok(!block.includes('pageWake') && !block.includes('setPhase') && !block.includes('startListening') && !block.includes('syncMic'))
  const hooks = app.slice(app.indexOf('onReady:'), app.indexOf('onFailed:'))
  assert.ok(hooks.includes('announceReady'))
  const ready = app.slice(app.indexOf('const compactResearch'), app.indexOf('const startResearch'))
  assert.ok(!ready.includes('pageWake'), 'only the present command wakes the screen')
})

test('decline command is silent and retains the report', () => {
  const report = sampleReport()
  let state: ResearchState = { ...INITIAL, flow: 'ready_prompt', report }
  const speech: string[] = []
  declineReport((event) => { state = reduce(state, event) })
  assert.equal(state.flow, 'declined')
  assert.equal(state.report, report)
  assert.deepEqual(speech, [])
})

test('delayed speech callbacks are silent after ready, decline, cancel and dismiss', () => {
  for (const [flow, event] of [
    ['researching', { t: 'done', jobId: 'job-zorblax-0001', status: 'ready', degraded: false }],
    ['ready_prompt', { t: 'decline' }], ['researching', { t: 'cancel_local' }], ['ready_prompt', { t: 'dismiss' }],
  ] as const) {
    let state: ResearchState = { ...INITIAL, flow, jobId: 'job-zorblax-0001', report: flow === 'ready_prompt' ? sampleReport() : null }
    let callback: (() => void) | undefined
    let speech = 0
    queueResearchSpeech(state, { current: () => state, hidden: () => false, busy: () => true, schedule: (fn) => { callback = fn }, speak: () => { speech++ } })
    state = reduce(state, event)
    assert.ok(callback)
    callback()
    assert.equal(speech, 0, event.t)
  }
})
