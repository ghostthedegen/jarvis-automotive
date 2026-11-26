'use strict'
/**
 * app://gev: the built God's Eye client, served from the build folder, plus its
 * /api/** calls relayed to the local data server. Registered on the globe's own
 * session only (never the default one), for the host `gev` only. The page never
 * learns the server's port or secret: the relay adds the secret itself, sends
 * no cookies, follows no redirects and passes only a short list of headers.
 */

const fs = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')

const HOST = 'gev'
const SCHEME = 'app'
const SECRET_HEADER = 'X-Jarvis-Gev'

/** Copied from God's Eye's build/vite.js (BROWSER_CSP); the test compares them when the source is present. */
const BROWSER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' blob: https://www.youtube.com https://connect.facebook.net https://platform.twitter.com https://maps.googleapis.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' blob: data: https: wss: ws:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' blob: https://www.youtube-nocookie.com https://www.youtube.com https://www.facebook.com https://platform.twitter.com",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.geojsonl': 'application/x-ndjson', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ktx2': 'image/ktx2', '.bin': 'application/octet-stream',
}

const REQUEST_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'if-none-match', 'range'])
const RESPONSE_HEADERS = ['content-type', 'cache-control', 'etag', 'last-modified', 'content-range', 'accept-ranges', 'content-security-policy', 'x-content-type-options', 'retry-after']
const API_METHODS = new Set(['GET', 'HEAD', 'POST'])

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })

/** The file for a URL path inside `root`, or '' (traversal, odd encodings, backslashes). */
function resolveClientFile(root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return ''
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return ''
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const abs = path.resolve(root, rel)
  return abs.startsWith(root + path.sep) ? abs : ''
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1])
  const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  if (!Number.isFinite(start) || start > end || start >= size) return { bad: true }
  return { start, end }
}

function serveStatic(root, req, url) {
  const file = resolveClientFile(root, url.pathname)
  if (!file) return json(403, { error: 'forbidden' })
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return json(404, { error: 'not found' })
  }
  if (!stat.isFile()) return json(404, { error: 'not found' })
  const ext = path.extname(file).toLowerCase()
  const headers = { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' }
  if (ext === '.html') headers['Content-Security-Policy'] = BROWSER_CSP
  const range = req.headers.get('range') ? parseRange(req.headers.get('range'), stat.size) : null
  if (range?.bad) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } })
  if (req.method === 'HEAD') return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } })
  if (range) {
    const body = Readable.toWeb(fs.createReadStream(file, { start: range.start, end: range.end }))
    return new Response(body, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`, 'Content-Length': String(range.end - range.start + 1) } })
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } })
}

async function relayApi(server, fetchImpl, req, url, log) {
  const ep = server.endpoint()
  if (!ep) return json(503, { error: 'God\'s Eye data is not running' })
  if (!API_METHODS.has(req.method)) return json(405, { error: 'method not allowed' })
  const headers = { [SECRET_HEADER]: ep.secret }
  for (const [k, v] of req.headers) if (REQUEST_HEADERS.has(k.toLowerCase())) headers[k] = v
  const init = { method: req.method, headers, redirect: 'manual', credentials: 'omit' }
  if (req.method === 'POST') Object.assign(init, { body: req.body, duplex: 'half' })
  try {
    const upstream = await fetchImpl(`http://127.0.0.1:${ep.port}${url.pathname}${url.search}`, init)
    const out = new Headers()
    for (const h of RESPONSE_HEADERS) if (upstream.headers.get(h)) out.set(h, upstream.headers.get(h))
    return new Response(req.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: out })
  } catch {
    log('warn', 'gev-protocol: data relay failed')
    return json(502, { error: 'God\'s Eye data did not answer' })
  }
}

/** Counters for the self-test: how many answers of each status, and the last paths that were not found. */
function createStats() {
  const s = { requests: 0, byStatus: {}, apiByStatus: {}, recentMissing: [] }
  s.note = (isApi, status, pathname) => {
    s.requests++
    const bucket = isApi ? s.apiByStatus : s.byStatus
    bucket[status] = (bucket[status] ?? 0) + 1
    if (status >= 400 && s.recentMissing.length < 25) s.recentMissing.push(`${status} ${String(pathname).slice(0, 120)}`)
  }
  return s
}

/** Handles one request; exported so tests need no Electron. */
function createHandler({ dir, server, fetchImpl, log = () => {}, stats = createStats() }) {
  const root = path.resolve(dir, 'client')
  const handle = async (req) => {
    let url
    try {
      url = new URL(req.url)
    } catch {
      return json(400, { error: 'bad request' })
    }
    if (url.protocol !== `${SCHEME}:` || url.host !== HOST) return json(404, { error: 'not found' })
    const isApi = /^\/api(?:$|[/.])/i.test(url.pathname)
    const res = isApi ? await relayApi(server, fetchImpl, req, url, log) : req.method !== 'GET' && req.method !== 'HEAD' ? json(405, { error: 'method not allowed' }) : serveStatic(root, req, url)
    stats.note(isApi, res.status, url.pathname)
    return res
  }
  handle.stats = stats
  return handle
}

function registerGevProtocol({ session, dir, server, fetchImpl, log }) {
  const handler = createHandler({ dir, server, fetchImpl, log })
  session.protocol.handle(SCHEME, handler)
  return handler.stats
}

module.exports = { HOST, SCHEME, BROWSER_CSP, MIME, resolveClientFile, createHandler, registerGevProtocol }
