/**
 * A small connect-compatible middleware stack: `use(fn)` and `use(path, fn)`.
 * God's Eye's providers were written against Vite's connect server; this gives
 * them the same mount semantics (prefix match at a segment boundary, the
 * prefix stripped from `req.url`, `req.originalUrl` kept) without Vite.
 */

const normalise = (route) => {
  const r = String(route).replace(/\/+$/, '')
  return r.startsWith('/') ? r : `/${r}`
}

const matches = (pathname, route) => {
  if (pathname.slice(0, route.length).toLowerCase() !== route.toLowerCase()) return false
  const next = pathname[route.length]
  return next === undefined || next === '/' || next === '.'
}

function fail(res, status, error) {
  if (res.headersSent) return void res.end()
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ error }))
}

export function createRouter() {
  const stack = []
  const use = (a, b) => {
    if (typeof a === 'function') stack.push({ route: '', fn: a })
    else if (typeof b === 'function') stack.push({ route: normalise(a), fn: b })
    else throw new TypeError('use(path?, handler)')
  }

  function handle(req, res, done) {
    if (typeof req.url !== 'string' || !req.url.startsWith('/')) return fail(res, 400, 'Bad request')
    req.originalUrl = req.originalUrl || req.url
    const original = req.url
    let i = 0
    const next = () => {
      req.url = original
      const layer = stack[i++]
      if (!layer) return done()
      if (layer.route) {
        const q = original.search(/[?#]/)
        const pathname = q === -1 ? original : original.slice(0, q)
        if (!matches(pathname, layer.route)) return next()
        const rest = original.slice(layer.route.length)
        req.url = rest.startsWith('/') ? rest : `/${rest}`
      }
      try {
        const out = layer.fn(req, res, next)
        if (out && typeof out.catch === 'function') out.catch(() => fail(res, 500, 'Internal error'))
      } catch {
        fail(res, 500, 'Internal error')
      }
    }
    next()
  }
  return { use, handle }
}

export { fail }
