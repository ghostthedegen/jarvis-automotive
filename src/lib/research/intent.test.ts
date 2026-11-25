import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchResearchIntent, squash, startTopic, type ResearchCtx } from './intent'

const ctx = (over: Partial<ResearchCtx> = {}): ResearchCtx => ({ flow: 'idle', workspaceOpen: false, hasFailedSection: false, hasReport: false, ...over })

test('research starts only from an explicit request', () => {
  const yes: [string, string][] = [
    ['research Zorblax-9 hover-bikes', 'Zorblax-9 hover-bikes'],
    ['Do some research on Nimbus quantum kettles', 'Nimbus quantum kettles'],
    ['do deep research into the best kettles for 2026.', 'the best kettles for 2026'],
    ['Can you please do research about hover-bikes?', 'hover-bikes'],
    ['put together a research report on Zorblax-9 hover-bikes', 'Zorblax-9 hover-bikes'],
    ['put together a report about quantum kettles', 'quantum kettles'],
    ['investigate the Nimbus kettle recalls', 'the Nimbus kettle recalls'],
  ]
  for (const [said, topic] of yes) assert.deepEqual(matchResearchIntent(said, ctx()), { kind: 'start', topic }, said)
})

test('sentences that merely mention research, and bare pronouns, do not start it', () => {
  for (const said of ['research shows that kettles boil', 'research is hard', 'research it', 'research this', 'what is research', 'yes', 'investigate', 'I did some research yesterday', 'write a report on the scan']) {
    assert.equal(matchResearchIntent(said, ctx()), null, said)
  }
})

test('a bare "yes" never starts anything, and is only a present request while the ready prompt is up', () => {
  assert.equal(matchResearchIntent('yes', ctx()), null)
  assert.equal(matchResearchIntent('yes', ctx({ flow: 'researching' })), null)
  assert.equal(matchResearchIntent('yes', ctx({ flow: 'presenting', workspaceOpen: true, hasReport: true })), null)
  assert.equal(matchResearchIntent('yes', ctx({ flow: 'declined', hasReport: true })), null)
  for (const said of ['yes', 'Yeah', 'sure', 'go ahead', 'please do', 'put it on screen', 'show it', 'present it', 'Yes please.']) {
    assert.deepEqual(matchResearchIntent(said, ctx({ flow: 'ready_prompt', hasReport: true })), { kind: 'present' }, said)
  }
  for (const said of ['no', 'not now', 'later', 'No thanks']) assert.deepEqual(matchResearchIntent(said, ctx({ flow: 'ready_prompt', hasReport: true })), { kind: 'decline' }, said)
})

test('a declined or closed report can be brought back by asking', () => {
  assert.deepEqual(matchResearchIntent('show it again', ctx({ flow: 'declined', hasReport: true })), { kind: 'present' })
  assert.deepEqual(matchResearchIntent('open the research', ctx({ flow: 'closed', hasReport: true })), { kind: 'present' })
  assert.equal(matchResearchIntent('open the research', ctx()), null)
})

test('cancel applies only while research is running, and only when it is clear what is meant', () => {
  assert.deepEqual(matchResearchIntent('cancel the research', ctx({ flow: 'researching' })), { kind: 'cancel' })
  assert.deepEqual(matchResearchIntent('cancel', ctx({ flow: 'researching' })), { kind: 'cancel' })
  assert.equal(matchResearchIntent('cancel', ctx()), null)
  assert.equal(matchResearchIntent('stop', ctx({ flow: 'researching' })), null)
  assert.equal(matchResearchIntent('research kettles', ctx({ flow: 'researching' })), null, 'no second job while one runs')
})

test('walk, next, previous, sources, close and retry apply only with the workspace open', () => {
  const open = ctx({ flow: 'presenting', workspaceOpen: true, hasReport: true, hasFailedSection: true })
  const cases: [string, string][] = [
    ['walk me through it', 'walk'], ['next', 'next'], ['previous', 'previous'], ['show the sources', 'sources'], ['hide the sources', 'hide_sources'],
    ['close the research', 'close'], ['retry that', 'retry'], ['expand', 'expand'],
  ]
  for (const [said, kind] of cases) {
    assert.deepEqual(matchResearchIntent(said, open), { kind }, said)
    assert.equal(matchResearchIntent(said, ctx({ flow: 'closed', hasReport: true })), null, `${said} (closed)`)
  }
  assert.equal(matchResearchIntent('retry', { ...open, hasFailedSection: false }), null)
})

test('squash drops the name, punctuation and politeness', () => {
  assert.equal(squash('Hey Jarvis, show it, please!'), 'show it')
  assert.equal(startTopic('  research   the topic of quantum kettles?!'), 'quantum kettles')
})
