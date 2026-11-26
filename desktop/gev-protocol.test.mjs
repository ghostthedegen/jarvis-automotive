import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fakeElectron, makeBuild } from './gev-fakes.mjs'

const require = createRequire(import.meta.url)
const { createHandler, registerGevProtocol, resolveClientFile, BROWSER_CSP, MIME } = require('./lib/gev-protocol.cjs')

function setup(over = {}) {
  const dir = makeBuild({ 'client/cesium/x.wasm': '\0asm0123456789', 'client/data/a.json': '{"a":1}' })
  const calls = []
  const server = { endpoint: () => ({ port: 50123, secret: 'SECRET-VALUE-0123456789' }) }
  const fetchImpl = async (url, init) => (calls.push([url, init]), new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'a=b', server: 'node', 'x-powered-by': 'x' } }))
  const handle = createHandler({ dir, server: over.server ?? server, fetchImpl, log: () => {} })
  const get = (url, init) => handle(new Request(url, init))
  return { dir, calls, get }
}

test('static files: right types, nosniff, CSP on documents, wasm served as wasm', async () => {
  const t = setup()
  const html = await t.get('app://gev/index.html?embed=1')
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-type'), /text\/html/)
  assert.equal(html.headers.get('content-security-policy'), BROWSER_CSP)
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(await html.text(), '<html>globe</html>')
  assert.equal((await t.get('app://gev/')).status, 200)
  assert.equal((await t.get('app://gev/assets/app.js')).headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal((await t.get('app://gev/cesium/x.wasm')).headers.get('content-type'), 'application/wasm')
  assert.equal((await t.get('app://gev/data/a.json')).headers.get('content-type'), 'application/json')
  assert.equal((await t.get('app://gev/assets/app.js')).headers.get('content-security-policy'), null)
  assert.equal((await t.get('app://gev/missing.js')).status, 404)
})

test('only host gev; no traversal, no encoded traversal, no backslashes; only GET and HEAD', async () => {
  const t = setup()
  assert.equal((await t.get('app://jarvis/index.html')).status, 404)
  assert.equal((await t.get('app://other/index.html')).status, 404)
  for (const p of ['/../manifest.json', '/%2e%2e/manifest.json', '/..%2fmanifest.json', '/a/..%5cmanifest.json', '/%00', '/..\\manifest.json', '/%2e%2e%2f%2e%2e%2fetc/passwd']) {
    const r = await t.get(`app://gev${p}`)
    assert.ok([403, 404].includes(r.status), `${p} -> ${r.status}`)
    assert.ok(!(await r.text()).includes('"files"'), p)
  }
  assert.equal(resolveClientFile('/c', '/..%2f'), '')
  assert.equal((await t.get('app://gev/index.html', { method: 'POST', body: 'x' })).status, 405)
  assert.equal((await t.get('app://gev/index.html', { method: 'HEAD' })).status, 200)
})

test('Range requests answer 206 with the exact bytes, bad ranges 416', async () => {
  const t = setup()
  const r = await t.get('app://gev/cesium/x.wasm', { headers: { range: 'bytes=0-3' } })
  assert.equal(r.status, 206)
  assert.equal(r.headers.get('content-range'), 'bytes 0-3/14')
  assert.equal(Buffer.from(await r.arrayBuffer()).toString('latin1'), '\0asm')
  const tail = await t.get('app://gev/cesium/x.wasm', { headers: { range: 'bytes=-4' } })
  assert.equal(Buffer.from(await tail.arrayBuffer()).toString('latin1'), '6789')
  assert.equal((await t.get('app://gev/cesium/x.wasm', { headers: { range: 'bytes=99-120' } })).status, 416)
})

test('/api relays to the data server with the secret added, only allowed headers, no cookies, no redirects', async () => {
  const t = setup()
  const r = await t.get('app://gev/api/cctv/sources?x=1', { headers: { accept: 'application/json', cookie: 'a=b', origin: 'app://gev', 'x-evil': '1', 'sec-fetch-site': 'same-origin', 'x-jarvis-gev': 'forged' } })
  assert.equal(r.status, 200)
  const [url, init] = t.calls[0]
  assert.equal(url, 'http://127.0.0.1:50123/api/cctv/sources?x=1')
  assert.equal(init.redirect, 'manual')
  assert.equal(init.headers['X-Jarvis-Gev'], 'SECRET-VALUE-0123456789')
  assert.deepEqual(Object.keys(init.headers).map((k) => k.toLowerCase()).sort(), ['accept', 'x-jarvis-gev'])
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(r.headers.get('server'), null)
  assert.equal(r.headers.get('content-type'), 'application/json')
  for (const [name, value] of r.headers) assert.ok(!String(value).includes('SECRET-VALUE'), name)
})

test('/api: 503 when the server is not up, 405 for odd methods, 502 when it does not answer', async () => {
  const down = setup({ server: { endpoint: () => null } })
  assert.equal((await down.get('app://gev/api/x')).status, 503)
  const t = setup()
  assert.equal((await t.get('app://gev/api/x', { method: 'DELETE' })).status, 405)
  assert.equal((await t.get('app://gev/api/x', { method: 'PUT', body: 'x' })).status, 405)
  const dead = createHandler({ dir: t.dir, server: { endpoint: () => ({ port: 1, secret: 'S'.repeat(20) }) }, fetchImpl: async () => { throw new Error('ECONNREFUSED with S'.repeat(2)) }, log: () => {} })
  const r = await dead(new Request('app://gev/api/x'))
  assert.equal(r.status, 502)
  assert.ok(!(await r.text()).includes('ECONN'))
})

test('registered on the given session only, for the app scheme', () => {
  const f = fakeElectron()
  const ses = f.electron.session.fromPartition('persist:gev')
  registerGevProtocol({ session: ses, dir: makeBuild(), server: { endpoint: () => null }, fetchImpl: async () => new Response('x'), log: () => {} })
  assert.deepEqual(f.protocols.map(([name, scheme]) => [name, scheme]), [['persist:gev', 'app']])
})

test('the page CSP equals God\'s Eye\'s own when its source is available; text types carry no wildcard script source', () => {
  const src = process.env.JARVIS_GEV_SRC
  if (src) {
    const text = readFileSync(`${src}/build/vite.js`, 'utf8')
    for (const directive of BROWSER_CSP.split('; ')) assert.ok(text.includes(directive), directive)
  }
  assert.ok(!/script-src[^;]*\*/.test(BROWSER_CSP))
  assert.ok(MIME['.wasm'] === 'application/wasm')
})
