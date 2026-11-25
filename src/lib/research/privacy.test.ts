import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isPrivateTopic, normaliseTopic, vetTopic } from './privacy'
import { displayHost, safeHttpUrl } from './url'

test('topics: plain ones pass, with control and direction characters removed', () => {
  assert.deepEqual(vetTopic('  Zorblax-9\u202e   hover-bikes\u0007 '), { ok: true, topic: 'Zorblax-9 hover-bikes' })
  assert.equal(normaliseTopic('ab'), null)
  assert.equal(normaliseTopic('one\ntwo'), null)
  assert.equal(normaliseTopic('x'.repeat(201)), null)
})

test('private details are refused: VIN, plate, phone, email, postcode, names, paths, URLs', () => {
  const priv = [
    'the car WVWZZZ1JZXW000001', 'tyres for AB12 CDE', 'ring 07700 900123', 'mail jo@example.com', 'garage near SW1A 1AA', 'a reply for Mr Patel',
    'customer John said', 'read C:\\Users\\me\\notes.txt', 'open /home/ghost/x', 'see file:///tmp/x', 'look at https://a.example/page', 'visit www.a.example',
  ]
  for (const t of priv) assert.equal(isPrivateTopic(t), true, t)
  for (const t of ['Zorblax-9 hover-bikes', 'Nimbus quantum kettles', 'best electric kettles in 2026', 'how heat pumps work']) assert.equal(isPrivateTopic(t), false, t)
})

test('source links: only plain public http(s) addresses may be opened', () => {
  const bad = ['javascript:alert(1)', 'file:///etc/hosts', 'ms-settings:privacy', 'data:text/html,hi', 'https://u:p@a.example/', 'https://127.0.0.1/', 'http://[::1]/', 'http://localhost/', 'https://x.local/', `https://a.example/${'x'.repeat(2100)}`, null, 7]
  for (const u of bad) assert.equal(safeHttpUrl(u), null, String(u))
  assert.equal(safeHttpUrl('https://www.example.com/a'), 'https://www.example.com/a')
  assert.equal(displayHost('https://www.example.com/a/b?c=1'), 'example.com')
  assert.equal(displayHost('javascript:alert(1)'), '')
})

test('labelled names and vehicle identifiers match regardless of case', () => {
  for (const text of ['customer john', 'CLIENT named jane', 'dr smith', 'a123 abc', 'wvwzzz1jzxw000001']) assert.equal(isPrivateTopic(text), true, text)
})

test('phone and email punctuation and case variants are private', () => {
  for (const value of ['07700 900 123', '07700-900-123', '07700.900.123', '+44 7700 900123', '+44 (0) 7700-900-123', 'JANE.DOE+WORK@EXAMPLE.COM']) {
    assert.equal(vetTopic(`look up ${value}`).ok, false, value)
  }
})
