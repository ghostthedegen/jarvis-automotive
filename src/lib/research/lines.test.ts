import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ackLine, compactLine, failureLine, readyLine } from './lines'
import { deriveCounts } from './counts'
import { sampleReport } from './sample'
import { numberWords } from '../speechText'
// @ts-ignore the bridge is plain JavaScript and ships no declarations
import { ERR_CODES, REJECT_CODES } from '../../../bridge/research/schema.mjs'

test('the ready line says the numbers the screen shows, taken from the report that arrived', () => {
  const r = sampleReport()
  const c = deriveCounts(r)
  const line = readyLine(r)
  assert.ok(line.includes(`${numberWords(String(c.sources))} sources`))
  assert.ok(line.includes(`${numberWords(String(c.findings))} findings`))
  assert.ok(!/\d/.test(line), 'numbers are spoken as words')
  const fewer = sampleReport()
  fewer.claims = fewer.claims.map((x) => (x.id === 'c10' ? { ...x, sourceIds: [] } : x))
  assert.ok(readyLine(fewer).includes(`${numberWords('3')} findings`))
})

test('singular counts are singular, and a degraded report says a section can be retried', () => {
  const r = sampleReport({ small: true })
  assert.match(readyLine(r), /two sources/)
  const broken = sampleReport({ failedComparison: true })
  assert.match(readyLine(broken), /one section did not finish, and can be retried/i)
})

test('the acknowledgement claims nothing but that it is starting, and no failure line claims research happened', () => {
  assert.ok(!/found|checked|ready|done|finished/i.test(ackLine()))
  for (const code of [...ERR_CODES, ...REJECT_CODES]) {
    const line = failureLine(code)
    assert.ok(!/\b(I found|I checked|here is|here’s the|ready)\b/i.test(line), `${code}: ${line}`)
  }
  assert.ok(!/\d/.test(failureLine('no_sources')))
})

test('the short answer speaks the report\'s own claims and its source count', () => {
  const r = sampleReport({ small: true })
  const line = compactLine(r)
  assert.ok(line.includes('premium hover-bike'))
  assert.match(line, /two sources/)
})
