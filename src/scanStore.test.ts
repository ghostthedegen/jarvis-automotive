import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOSED_NOTE, forgetContext, takeContext, useScan } from './scanStore'
import { parseRows, rowsFromCsv } from './lib/scan/parse'

const report = (vin: string, code: string) =>
  parseRows({ fileName: `${code}.csv`, kind: 'csv', rows: rowsFromCsv(`VIN,${vin}\n${code} test code\n`) })

test('scan context: sent once, re-sent when the case changes back, closed once', () => {
  const s = useScan.getState()
  s.newConversation()
  const a = s.addReport(report('WBA0SAMPLE0000001', 'P0299'))
  assert.match(takeContext(false)!.text, /P0299/, 'first question about A carries A')
  assert.equal(takeContext(false)!.text, '', 'unchanged A is not repeated')

  const b = useScan.getState().addReport(report('WBA0SAMPLE0000002', 'P0401'))
  assert.match(takeContext(false)!.text, /P0401/)

  useScan.getState().select(a.id)
  const back = takeContext(false)!
  assert.equal(back.caseId, a.id)
  assert.match(back.text, /P0299/, 'switching back to A supplies A again, since B was newer')

  useScan.getState().update(a.id, (c) => ({ ...c, notes: 'intermittent under load' }))
  assert.match(takeContext(false)!.text, /intermittent under load/, 'a changed case is re-sent')

  useScan.getState().select(null)
  assert.deepEqual(takeContext(false), { caseId: null, text: CLOSED_NOTE })
  assert.equal(takeContext(false), null, 'the close is said once')

  useScan.getState().select(b.id)
  const sentB = takeContext(false)!
  forgetContext(sentB.caseId)
  assert.match(takeContext(false)!.text, /P0401/, 'a failed send is retried')

  useScan.getState().newConversation()
  assert.match(takeContext(false)!.text, /P0401/, 'a new conversation is told again')
  assert.match(takeContext(true)!.text, /P0401/, 'the direct path always carries it')
})

test('a case keeps the whole answer when its written part arrives after it was saved', () => {
  const c = useScan.getState().addReport(report('WBA0SAMPLE0000003', 'P0101'))
  const summary = 'The airflow reading is the lead, sir.'
  const at = useScan.getState().recordExchange(c.id, 'Analyse the scan', summary)
  const full = `${summary}\n\n[DETAIL]\nTests:\n1. Smoke test the intake.`
  useScan.getState().amendExchange(c.id, at, full)
  const thread = useScan.getState().cases.find((x) => x.id === c.id)!.thread
  assert.deepEqual(thread.map((e) => [e.role, e.text]), [['user', 'Analyse the scan'], ['jarvis', full]])

  // Nothing had arrived at all when it was saved: the answer goes after its question.
  const at2 = useScan.getState().recordExchange(c.id, 'And then?', '')
  useScan.getState().amendExchange(c.id, at2, 'Then a vacuum test, sir.')
  const t2 = useScan.getState().cases.find((x) => x.id === c.id)!.thread
  assert.deepEqual(t2.slice(-2).map((e) => [e.role, e.text]), [['user', 'And then?'], ['jarvis', 'Then a vacuum test, sir.']])
})
