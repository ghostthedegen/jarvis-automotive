/**
 * A stand-in for the Claude API, for tests only. Speaks the Messages API's
 * streaming wire format (server-sent events), so the real Anthropic SDK and
 * the real bridge run against it unmodified. It costs nothing, needs no
 * credential and proves nothing about Claude itself — only that JARVIS sends
 * well-formed requests and handles the replies.
 *
 * What it says depends on the last user message:
 *   contains a tool_result      -> "Tool finished. Hello from the test service."
 *   text includes "use a tool"  -> a tool_use of mcp__jarvis_ui__ui_reset
 *   text includes "fail401"     -> HTTP 401, as for a bad credential
 *   text includes "fail529"     -> HTTP 529, as when overloaded
 *   anything else               -> "Hello from the test service."
 *
 *   node bridge/providers/fake-claude.mjs [port] [log.jsonl]   # standalone, for the Windows test
 */

import http from 'node:http'
import { pathToFileURL } from 'node:url'

const sse = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)

function lastUser(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') return msgs[i].content
  return ''
}

function reply(body) {
  const content = lastUser(body)
  if (Array.isArray(content) && content.some((b) => b.type === 'tool_result')) {
    return { text: 'Tool finished. Hello from the test service.' }
  }
  const text = typeof content === 'string' ? content : content.map((b) => b.text ?? '').join(' ')
  if (/fail401/.test(text)) return { status: 401, type: 'authentication_error' }
  if (/fail529/.test(text)) return { status: 529, type: 'overloaded_error' }
  if (/use a tool/.test(text)) return { tool: { name: 'mcp__jarvis_ui__ui_reset', input: {} } }
  return { text: 'Hello from the test service.' }
}

export function startFakeClaude({ port = 0, host = '127.0.0.1', onRequest = () => {} } = {}) {
  /** Every request seen: whether each credential header was present, and the body. */
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {
        /* recorded as empty */
      }
      requests.push({
        url: req.url,
        bearer: /^Bearer \S+$/.test(req.headers.authorization ?? ''),
        apiKey: Boolean(req.headers['x-api-key']),
        beta: req.headers['anthropic-beta'] ?? '',
        body,
      })
      onRequest(requests.at(-1))
      const r = reply(body)
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json', 'request-id': 'req_fake' })
        res.end(JSON.stringify({ type: 'error', error: { type: r.type, message: `fake ${r.type}` } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_fake' })
      const model = body.model ?? 'claude-test'
      sse(res, 'message_start', {
        message: {
          id: `msg_fake_${requests.length}`, type: 'message', role: 'assistant', model, content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 },
        },
      })
      if (r.tool) {
        const id = `toolu_fake_${requests.length}`
        sse(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id, name: r.tool.name, input: {} } })
        sse(res, 'content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(r.tool.input) } })
        sse(res, 'content_block_stop', { index: 0 })
        sse(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 9 } })
      } else {
        sse(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        for (const word of r.text.split(/(?<= )/)) {
          sse(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } })
        }
        sse(res, 'content_block_stop', { index: 0 })
        sse(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } })
      }
      sse(res, 'message_stop', {})
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: bound } = server.address()
      resolve({ url: `http://${host}:${bound}`, requests, close: () => new Promise((r) => server.close(r)) })
    })
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { appendFileSync } = await import('node:fs')
  const logFile = process.argv[3]
  const fake = await startFakeClaude({
    port: Number(process.argv[2]) || 0,
    // What arrived, never a credential: whether one was present, and how.
    onRequest: (r) =>
      logFile &&
      appendFileSync(
        logFile,
        `${JSON.stringify({ bearer: r.bearer, apiKey: r.apiKey, beta: r.beta, model: r.body.model, tools: r.body.tools?.length ?? 0 })}\n`,
      ),
  })
  console.log(`fake Claude service on ${fake.url}`)
  setInterval(() => {}, 1 << 30)
  process.on('SIGTERM', () => process.exit(0))
}
