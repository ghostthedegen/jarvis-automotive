import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deniedService } from './web.mjs'

const EBAY = 'https://www.ebay.co.uk/sch/i.html?_nkw=BMW+320d+turbocharger'

test('the real WebFetch refusal from eBay is named', () => {
  // Verbatim from the SDK, captured against eBay UK.
  const text =
    'The server returned HTTP 403 Forbidden.\n\nThe response body was not retrieved. If this URL requires ' +
    'authentication, use an authenticated tool (e.g. `gh` for GitHub, or an MCP-provided fetch tool) instead of WebFetch.'
  const d = deniedService('WebFetch', { url: EBAY }, text, false)
  assert.equal(d?.service, 'eBay UK')
  assert.equal(d?.host, 'www.ebay.co.uk')
  assert.equal(d?.status, 403)
  assert.equal(d?.reason, 'refused automated access')
})

test('block-form content and 429 are read too', () => {
  const d = deniedService('WebFetch', { url: 'https://www.google.com/search?q=x' }, [{ type: 'text', text: 'HTTP 429 Too Many Requests' }], true)
  assert.equal(d?.service, 'Google')
  assert.equal(d?.status, 429)
})

test('a page that merely mentions 403 is not a refusal', () => {
  const page = 'x'.repeat(400) + ' How to fix HTTP 403 Forbidden errors on your site'
  assert.equal(deniedService('WebFetch', { url: 'https://example.com/' }, page, false), null)
  assert.equal(
    deniedService('WebSearch', { query: '403' }, 'Web search results: "HTTP 403 Forbidden explained"', false),
    null,
  )
})

test('a fetched page that opens by discussing a 403 is not a refusal', () => {
  const page = 'HTTP 403 Forbidden is a response status code that means the server understood the request.'
  assert.equal(deniedService('WebFetch', { url: 'https://developer.mozilla.org/' }, page, false), null)
})

test('quota exhaustion is not mistaken for missing credentials', () => {
  const d = deniedService('mcp__serper__search', {}, 'Error: API key quota exceeded', true)
  assert.equal(d?.reason, 'is out of quota or rate limiting requests')
})

test('a failed web search is reported even without a status', () => {
  const d = deniedService('WebSearch', { query: 'BMW P0299' }, 'Web search is not available for this account', true)
  assert.equal(d?.service, 'Claude web search')
  assert.equal(d?.reason, 'failed')
})

test('an MCP search provider missing its key says so', () => {
  const d = deniedService('mcp__serper__search', { q: 'x' }, 'Error: invalid API key', true)
  assert.equal(d?.service, 'serper')
  assert.equal(d?.reason, 'needs credentials')
})

test('local tools and our own servers are ignored', () => {
  assert.equal(deniedService('Read', {}, 'HTTP 403 Forbidden', true), null)
  assert.equal(deniedService('mcp__jarvis_web__open_website', {}, 'HTTP 403', true), null)
  assert.equal(deniedService('mcp__serper__search', {}, 'HTTP 403', false), null)
})
