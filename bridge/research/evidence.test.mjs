import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEvidence } from './evidence.mjs'
import { canonicalUrl } from './sanitise.mjs'

const when = () => new Date('2026-11-24T10:00:00Z')

test('canonical URLs: case, www, fragment, tracking, trailing slash and scheme collapse', () => {
  const same = [
    'https://www.Example.com/page/',
    'http://example.com/page',
    'https://example.com/page#section',
    'https://example.com/page?utm_source=x&utm_medium=y&gclid=1&fbclid=2',
  ]
  const canon = same.map(canonicalUrl)
  assert.equal(new Set(canon).size, 1)
  assert.notEqual(canonicalUrl('https://example.com/page?id=2'), canonicalUrl('https://example.com/page?id=3'))
})

test('the same page found twice is one source, and its evidence merges onto it', () => {
  const ev = createEvidence({ now: when })
  ev.addSearch('t1', { results: [{ url: 'https://www.a.example/x/', title: 'A' }], evidence: [{ url: 'https://www.a.example/x/', text: 'first' }] })
  ev.addSearch('t2', { results: [{ url: 'http://a.example/x?utm_source=z', title: 'A again' }], evidence: [{ url: 'http://a.example/x?utm_source=z', text: 'second' }] })
  assert.equal(ev.sources().length, 1)
  assert.equal(ev.evidence().length, 2)
  assert.deepEqual(new Set(ev.evidence().map((e) => e.sourceId)), new Set([ev.sources()[0].id]))
})

test('evidence for a URL the search did not return is discarded, and zero results make no source', () => {
  const ev = createEvidence({ now: when })
  const r = ev.addSearch('t1', { results: [], evidence: [{ url: 'https://made-up.example/x', text: 'invented' }] })
  assert.deepEqual(r, { found: 0, evidence: 0 })
  ev.addSearch('t1', { results: [{ url: 'https://real.example/a', title: 'Real' }], evidence: [{ url: 'https://other.example/b', text: 'invented' }] })
  assert.equal(ev.evidence().length, 0)
  assert.equal(ev.verifiedSources().length, 0)
})

test('unsafe URLs never become sources', () => {
  const ev = createEvidence({ now: when })
  const bad = ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@a.example/', 'http://127.0.0.1/x', 'https://localhost/x', 'https://printer.local/x']
  ev.addSearch('t1', { results: bad.map((url) => ({ url, title: 'x' })), evidence: [] })
  assert.equal(ev.sources().length, 0)
})

test('source tier comes from host rules, not from the model', () => {
  const ev = createEvidence({ now: when })
  ev.addSearch('t1', { results: [{ url: 'https://stats.example.gov/a', title: 'a' }, { url: 'https://blog.example/a', title: 'b' }], evidence: [] })
  assert.deepEqual(ev.sources().map((s) => s.tier), ['primary', 'unclassified'])
})
