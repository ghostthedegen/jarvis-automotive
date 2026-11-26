/**
 * JARVIS's own God's Eye data server: an http server on 127.0.0.1 with a random
 * port, no static files, and the allowlisted provider plugins mounted behind a
 * connect-style router. Every request needs the per-launch secret header first;
 * then the Host check; then the plugin routes; then a JSON 404 for any other /api
 * path. Nothing here reads a key, an environment file or the network by itself.
 */
import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { createRouter, fail } from './router.mjs'

export const SECRET_HEADER = 'x-jarvis-gev'
export const API_CSP = "default-src 'none'; sandbox"
export const API_HEADERS = Object.freeze({ 'Content-Security-Policy': API_CSP, 'X-Content-Type-Options': 'nosniff' })
export const DEFAULT_ALLOWED_HOSTS = Object.freeze(['localhost', '127.0.0.1'])

const eq = (a, b) => {
  const x = Buffer.from(String(a ?? ''))
  const y = Buffer.from(String(b ?? ''))
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

/** The few pieces of Vite's dev-server object that the providers touch. */
export function createServerShim({ router, httpServer, root, host }) {
  const side = { host, allowedHosts: [...DEFAULT_ALLOWED_HOSTS] }
  return { middlewares: { use: router.use }, httpServer, config: { root, server: { ...side }, preview: { ...side } } }
}

const isApi = (url) => /^\/api(?:$|[/.?#])/i.test(String(url))

/**
 * @param {{secret:string, plugins:object[], isAllowedHost:Function, host?:string, port?:number, root?:string}} o
 * @returns {Promise<{port:number, close:()=>Promise<void>}>}
 */
export async function startHarness({ secret, plugins, isAllowedHost, host = '127.0.0.1', port = 0, root = process.cwd() }) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('a per-launch secret is required')
  const router = createRouter()
  const httpServer = http.createServer()
  httpServer.on('request', (req, res) => {
    if (!eq(req.headers[SECRET_HEADER], secret)) return fail(res, 403, 'Forbidden')
    if (!isAllowedHost(req.headers.host, DEFAULT_ALLOWED_HOSTS, [host])) return fail(res, 403, 'Blocked request. This host is not allowed.')
    if (isApi(req.url)) for (const [k, v] of Object.entries(API_HEADERS)) res.setHeader(k, v)
    router.handle(req, res, () => (isApi(req.url) ? fail(res, 404, 'Unknown API route') : fail(res, 404, 'Not found')))
  })
  const shim = createServerShim({ router, httpServer, root, host })
  for (const plugin of plugins) {
    const install = plugin?.configureServer ?? plugin?.configurePreviewServer
    if (typeof install === 'function') await install.call({}, shim)
  }
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(port, host, resolve)
  })
  const bound = httpServer.address()
  const close = async () => {
    await new Promise((resolve) => {
      httpServer.close(() => resolve())
      httpServer.closeAllConnections?.()
    })
    for (const plugin of plugins) {
      try {
        await plugin?.closeBundle?.call({})
      } catch {
        // disposing must never stop the others
      }
    }
  }
  return { port: bound.port, close }
}
