import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildLink, cleanQuery, describeOpen, matchOpenCommand, openInNewTab, spokenOpen } from './web'

test('open eBay UK with no query goes to the home page', () => {
  const link = buildLink({ site: 'ebay_uk' })
  assert.equal(link?.url, 'https://www.ebay.co.uk/')
  assert.equal(link?.query, null)
})

test('eBay search is encoded into _nkw', () => {
  const link = buildLink({ site: 'ebay_uk', query: 'BMW 320d turbocharger' })
  assert.equal(link?.url, 'https://www.ebay.co.uk/sch/i.html?_nkw=BMW+320d+turbocharger')
})

test('awkward characters cannot escape the query parameter', () => {
  const link = buildLink({ site: 'google', query: 'P0299 & co=1#frag ?x' })
  const url = new URL(link!.url)
  assert.equal(url.host, 'www.google.co.uk')
  assert.equal(url.searchParams.get('q'), 'P0299 & co=1#frag ?x')
  assert.equal(url.hash, '')
  assert.deepEqual([...url.searchParams.keys()], ['q'])
})

test('Google Images keeps the image-search flag', () => {
  const url = new URL(buildLink({ site: 'google_images', query: 'N47 turbo' })!.url)
  assert.equal(url.searchParams.get('tbm'), 'isch')
  assert.equal(url.searchParams.get('q'), 'N47 turbo')
})

test('unknown sites and junk are refused, not guessed', () => {
  assert.equal(buildLink({ site: 'https://evil.example' }), null)
  assert.equal(buildLink({ site: 'toString' }), null)
  assert.equal(buildLink(null), null)
  assert.equal(buildLink('ebay_uk'), null)
})

test('queries are cleaned and capped', () => {
  assert.equal(cleanQuery('  BMW\n\t320d  '), 'BMW 320d')
  assert.equal(cleanQuery('   '), null)
  assert.equal(cleanQuery(42), null)
  assert.equal(cleanQuery('x'.repeat(500))!.length, 200)
})

test('a blocked pop-up is reported as not opened', () => {
  const link = buildLink({ site: 'ebay_uk', query: 'turbo' })!
  assert.equal(openInNewTab(link.url, () => null), false)
  const fake = { opener: {} } as unknown as Window
  assert.equal(openInNewTab(link.url, () => fake), true)
  assert.equal(fake.opener, null)
  assert.match(describeOpen(link, false), /NOT opened/)
  assert.doesNotMatch(describeOpen(link, false), /https?:/)
  assert.match(describeOpen(link, true), /^Opened the eBay UK search for "turbo"/)
})

test('in the desktop app a link goes to the shell, never to window.open', () => {
  const link = buildLink({ site: 'google', query: 'p0301' })!
  const sent: string[] = []
  const shell = { openExternal: async (url: string) => (sent.push(url), true) }
  const opened = openInNewTab(link.url, () => assert.fail('window.open was called'), shell)
  assert.equal(opened, true)
  assert.deepEqual(sent, [link.url])
})

test('plain open commands are routed locally', () => {
  assert.deepEqual(matchOpenCommand('Open eBay UK.'), { site: 'ebay_uk' })
  assert.deepEqual(matchOpenCommand('open ebay'), { site: 'ebay_uk' })
  assert.deepEqual(matchOpenCommand('Could you please open Google for me'), { site: 'google' })
  assert.deepEqual(matchOpenCommand('go to google images'), { site: 'google_images' })
})

test('plain searches carry their query', () => {
  assert.deepEqual(matchOpenCommand('Search eBay for BMW 320d turbocharger'), {
    site: 'ebay_uk',
    query: 'BMW 320d turbocharger',
  })
  assert.deepEqual(matchOpenCommand('look up N47 timing chain on Google'), { site: 'google', query: 'N47 timing chain' })
  assert.deepEqual(matchOpenCommand('show me pictures of a diverter valve online'), {
    site: 'google_images',
    query: 'a diverter valve',
  })
})

test('anything more than a plain command goes to the model', () => {
  for (const said of [
    'Search eBay for a turbo and tell me the cheapest',
    'search eBay for which turbo fits my Golf',
    'open eBay and Google',
    'What is eBay?',
    'I bought it on eBay last week',
    'Open the bonnet',
    'Search the web for the UK speed limit',
    'show me pictures of a diverter valve',
    'P0299 on my Golf',
    'search eBay for',
  ]) {
    assert.equal(matchOpenCommand(said), null, said)
  }
})

test('a locally routed command builds the same validated link', () => {
  const link = buildLink(matchOpenCommand('search ebay uk for brake pads'))!
  assert.equal(link.url, 'https://www.ebay.co.uk/sch/i.html?_nkw=brake+pads')
  assert.equal(spokenOpen(link, true), 'The eBay UK search for brake pads is open, sir.')
  assert.match(spokenOpen(link, false), /link is on screen/)
  assert.doesNotMatch(spokenOpen(link, false), /https?:/)
})
