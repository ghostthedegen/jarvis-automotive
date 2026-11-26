import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRouter } from './gev/harness/router.mjs'
import { startHarness, createServerShim, API_CSP } from './gev/harness/harness.mjs'

const SECRET = 'test-secret-0123456789abcdef0123'
const allow = (host, allowed, extra) => {
  const h = String(host ?? '').split(':')[0]
  return h === '127.0.0.1' || h === 'localhost' || allowed.includes(h) || extra.includes(h)
}

function request(port, path, { headers = {}, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
const fakeReq = (url) => ({ url, headers: {} })
const fakeRes = () => ({ headersSent: false, status: 0, body: '', writeHead(s) { this.status = s; this.headersSent = true }, end(b) { this.body = b ?? '' } })

test('router: prefix match at a segment boundary, prefix stripped, case-insensitive, restored for the next layer', () => {
  const r = createRouter()
  const seen = []
  r.use('/api/cctv', (req, _res, next) => (seen.push(['cctv', req.url, req.originalUrl]), next()))
  r.use((req, _res, next) => (seen.push(['all', req.url]), next()))
  for (const url of ['/api/cctv/sources?x=1', '/API/CCTV', '/api/cctvx', '/api/cctv.json', '/other']) r.handle(fakeReq(url), fakeRes(), () => {})
  assert.deepEqual(seen, [
    ['cctv', '/sources?x=1', '/api/cctv/sources?x=1'], ['all', '/api/cctv/sources?x=1'],
    ['cctv', '/', '/API/CCTV'], ['all', '/API/CCTV'],
    ['all', '/api/cctvx'],
    ['cctv', '/.json', '/api/cctv.json'], ['all', '/api/cctv.json'],
    ['all', '/other'],
  ])
})

test('router: a throwing or rejecting handler answers 500 JSON and never crashes; absolute-form targets are refused', async () => {
  const r = createRouter()
  r.use('/a', () => { throw new Error('boom: secret detail') })
  r.use('/b', async () => { throw new Error('later') })
  const a = fakeRes()
  r.handle(fakeReq('/a'), a, () => {})
  assert.equal(a.status, 500)
  assert.ok(!a.body.includes('boom'))
  let done
  const completed = new Promise((resolve) => { done = resolve })
  const b = fakeRes()
  const end = b.end
  b.end = function (body) { end.call(this, body); done() }
  r.handle(fakeReq('/b'), b, () => {})
  await completed
  assert.equal(b.status, 500)
  const c = fakeRes()
  r.handle(fakeReq('http://evil.example/x'), c, () => {})
  assert.equal(c.status, 400)
})

test('the shim gives providers what they use: middlewares.use, an http server with close events, config hosts', () => {
  const r = createRouter()
  const shim = createServerShim({ router: r, httpServer: new http.Server(), root: '/x', host: '127.0.0.1' })
  assert.equal(typeof shim.middlewares.use, 'function')
  assert.equal(typeof shim.httpServer.once, 'function')
  assert.deepEqual(shim.config.server.allowedHosts, ['localhost', '127.0.0.1'])
  assert.equal(shim.config.preview.host, '127.0.0.1')
})

test('harness: secret first, host check, API headers, plugin routes, JSON 404, disposal on close', async () => {
  const closed = []
  const plugins = [
    { name: 'a', configureServer: (s) => { s.middlewares.use('/api/ping', (req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ pong: req.url })) }); s.httpServer.once('close', () => closed.push('http')) }, closeBundle: () => closed.push('bundle') },
    { name: 'preview-only', configurePreviewServer: (s) => s.middlewares.use('/api/pv', (_req, res) => res.end('pv')) },
    { name: 'inert' },
  ]
  const h = await startHarness({ secret: SECRET, plugins, isAllowedHost: allow })
  const ok = { 'x-jarvis-gev': SECRET }
  assert.equal((await request(h.port, '/api/ping', {})).status, 403, 'no secret')
  assert.equal((await request(h.port, '/api/ping', { headers: { 'x-jarvis-gev': SECRET.slice(0, -1) + 'x' } })).status, 403, 'wrong secret')
  assert.equal((await request(h.port, '/api/ping', { headers: { 'x-jarvis-gev': 'short' } })).status, 403)
  assert.equal((await request(h.port, '/api/ping', { headers: { ...ok, host: 'evil.example' } })).status, 403, 'host not allowed')
  const good = await request(h.port, '/api/ping?q=1', { headers: ok })
  assert.deepEqual([good.status, JSON.parse(good.body)], [200, { pong: '/?q=1' }])
  assert.equal(good.headers['content-security-policy'], API_CSP)
  assert.equal(good.headers['x-content-type-options'], 'nosniff')
  const nf = await request(h.port, '/api/missing', { headers: ok })
  assert.deepEqual([nf.status, JSON.parse(nf.body).error], [404, 'Unknown API route'])
  assert.equal((await request(h.port, '/', { headers: ok })).status, 404, 'no static files here')
  assert.equal((await request(h.port, '/api/pv', { headers: ok })).body, 'pv')
  await h.close()
  assert.deepEqual(closed.sort(), ['bundle', 'http'])
  await assert.rejects(request(h.port, '/api/ping', { headers: ok }))
})

test('harness: refuses to start without a real secret and binds loopback only', async () => {
  await assert.rejects(startHarness({ secret: 'short', plugins: [], isAllowedHost: allow }))
  await assert.rejects(startHarness({ secret: undefined, plugins: [], isAllowedHost: allow }))
  const h = await startHarness({ secret: SECRET, plugins: [], isAllowedHost: allow })
  assert.ok(h.port > 0)
  await h.close()
})
