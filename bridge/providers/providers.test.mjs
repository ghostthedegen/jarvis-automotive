import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import Anthropic from '@anthropic-ai/sdk'
import WebSocket from 'ws'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { selectProvider, validBaseUrl } from './index.mjs'
import { describeFailure, NOT_READY } from './errors.mjs'
import { createApiQuery } from './anthropic.mjs'
import { startFakeClaude } from './fake-claude.mjs'

const TOKEN = 'jvs_test_token_0123456789abcdef'
const KEY = 'k'.repeat(43)

test('provider: claude-code stays the default for a bridge run by hand', () => {
  const p = selectProvider({ env: {} })
  assert.equal(p.name, 'claude-code')
  assert.equal(p.ready, true)
})

test('provider: the Claude API without a credential is not ready, and says so', () => {
  const p = selectProvider({ env: { JARVIS_AI_PROVIDER: 'anthropic' } })
  assert.equal(p.ready, false)
  assert.equal(p.code, 'no_credential')
})

test('provider: a service token is never sent anywhere not named for it', () => {
  const noUrl = selectProvider({ env: { JARVIS_AI_PROVIDER: 'anthropic' }, secrets: { kind: 'token', value: TOKEN } })
  assert.equal(noUrl.code, 'no_base_url')
  const plainHttp = selectProvider({
    env: { JARVIS_AI_PROVIDER: 'anthropic', JARVIS_AI_BASE_URL: 'http://ai.example.com' },
    secrets: { kind: 'token', value: TOKEN },
  })
  assert.equal(plainHttp.code, 'bad_base_url')
  const ok = selectProvider({
    env: { JARVIS_AI_PROVIDER: 'anthropic', JARVIS_AI_BASE_URL: 'https://ai.example.com' },
    secrets: { kind: 'token', value: TOKEN },
  })
  assert.equal(ok.ready, true)
  assert.match(ok.detail, /ai\.example\.com.*installation token/)
  assert.doesNotMatch(ok.detail, new RegExp(TOKEN))
})

test('provider: an API key goes to the Claude API and is labelled developer-only', () => {
  const p = selectProvider({ env: { JARVIS_AI_PROVIDER: 'anthropic' }, secrets: { kind: 'apiKey', value: 'sk-ant-test-0123456789abcdef' } })
  assert.equal(p.ready, true)
  assert.match(p.detail, /api\.anthropic\.com.*developer testing only/)
})

test('provider: an API key is never carried across a redirect', { timeout: 20_000 }, async () => {
  const http = await import('node:http')
  const seen = []
  const elsewhere = http.createServer((req, res) => {
    seen.push(req.headers['x-api-key'] ?? null)
    res.writeHead(500).end()
  })
  await new Promise((r) => elsewhere.listen(0, '127.0.0.1', r))
  // localhost and 127.0.0.1 are different origins, as another host would be.
  const target = `http://localhost:${elsewhere.address().port}/v1/messages`
  const redirector = http.createServer((req, res) => res.writeHead(307, { location: target }).end())
  await new Promise((r) => redirector.listen(0, '127.0.0.1', r))
  try {
    const p = selectProvider({
      env: { JARVIS_AI_PROVIDER: 'anthropic', JARVIS_AI_BASE_URL: `http://127.0.0.1:${redirector.address().port}`, JARVIS_AI_FALLBACKS: '0' },
      secrets: { kind: 'apiKey', value: 'sk-ant-test-0123456789abcdef' },
    })
    async function* ask() {
      yield { type: 'user', message: { content: 'hello' } }
    }
    const q = p.query({ prompt: ask(), options: { model: 'claude-opus-5-5' }, log: { warn() {}, error() {} } })
    let result = null
    for await (const m of q) {
      if (m.type === 'result') {
        result = m
        break
      }
    }
    q.close()
    assert.equal(result?.is_error, true)
    assert.equal(result.jarvis_code, 'offline')
    assert.deepEqual(seen, [])
  } finally {
    redirector.close()
    elsewhere.close()
  }
})

test('provider: none and unknown names answer without AI', () => {
  assert.equal(selectProvider({ env: { JARVIS_AI_PROVIDER: 'none' } }).code, 'disabled')
  assert.equal(selectProvider({ env: { JARVIS_AI_PROVIDER: 'gpt' } }).code, 'unknown_provider')
})

test('base URLs: https, or loopback http for a local test service; nothing with credentials in it', () => {
  assert.equal(validBaseUrl('https://ai.example.com/v1'), true)
  assert.equal(validBaseUrl('http://127.0.0.1:9000'), true)
  assert.equal(validBaseUrl('http://192.168.1.4:9000'), false)
  assert.equal(validBaseUrl('https://user:pw@ai.example.com'), false)
  assert.equal(validBaseUrl('https://ai.example.com/?key=x'), false)
  assert.equal(validBaseUrl('file:///C:/x'), false)
  assert.equal(validBaseUrl(''), false)
})

test('failures: each kind gets its own plain sentence, and none carries a status code', () => {
  const headers = new Headers({ 'request-id': 'req_1' })
  const cases = [
    [new Anthropic.AuthenticationError(401, {}, 'bad key', headers), 'auth'],
    [new Anthropic.PermissionDeniedError(403, {}, 'no', headers), 'forbidden'],
    [new Anthropic.RateLimitError(429, {}, 'slow', headers), 'rate_limited'],
    [new Anthropic.InternalServerError(529, {}, 'overloaded', headers), 'service'],
    [new Anthropic.APIConnectionTimeoutError(), 'timeout'],
    [new Anthropic.APIConnectionError({ message: 'ECONNREFUSED' }), 'offline'],
    [new Error('???'), 'unknown'],
  ]
  for (const [err, code] of cases) {
    const f = describeFailure(err, Anthropic)
    assert.equal(f.code, code)
    assert.doesNotMatch(f.message, /\d{3}|http|npm|wsl/i, f.message)
  }
  assert.match(describeFailure(cases[0][0], Anthropic).detail, /HTTP 401 · request req_1/)
  // The service's own text never reaches the log: it could carry anything.
  const echoed = new Anthropic.AuthenticationError(401, { error: { type: 'authentication_error' } }, 'Bearer jvs_secret_echo', headers)
  assert.doesNotMatch(describeFailure(echoed, Anthropic).detail, /jvs_secret_echo/)
  assert.match(describeFailure(echoed, Anthropic).detail, /authentication_error/)
  for (const m of Object.values(NOT_READY)) assert.doesNotMatch(m, /npm|wsl|http/i)
})

/** One user message in, then the prompt stays open until `end` is called. */
function promptOf(text) {
  let end
  const ended = new Promise((r) => (end = r))
  async function* gen() {
    yield { type: 'user', message: { role: 'user', content: text } }
    await ended
  }
  return { prompt: gen(), end }
}

test('adapter: an interrupt mid-answer reports a result at once and leaves a valid history', async () => {
  let requests = 0
  const hanging = {
    messages: {
      stream: (_params, { signal }) => {
        requests++
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'message_start', message: { usage: {} } }
            await new Promise((_, reject) => {
              const stop = () => reject(new Anthropic.APIUserAbortError())
              if (signal.aborted) stop()
              else signal.addEventListener('abort', stop, { once: true })
            })
          },
          finalMessage: async () => {
            throw new Error('unreachable')
          },
        }
      },
    },
  }
  const { prompt, end } = promptOf('tell me a long story')
  const session = createApiQuery({ client: hanging, prompt, options: { model: 'claude-test' }, fallbacks: false })
  const seen = []
  const done = (async () => {
    for await (const m of session) {
      seen.push(m)
      if (m.type === 'stream_event') void session.interrupt()
      if (m.type === 'result') break
    }
  })()
  await done
  end()
  assert.equal(requests, 1)
  const result = seen.at(-1)
  assert.equal(result.type, 'result')
  assert.deepEqual(result.errors, ['interrupted'])
  assert.equal(result.jarvis_message, undefined, 'an interrupt is not announced as a failure')
})

test('adapter: an answer cut off at max_tokens is not reported as complete, and its tool call is closed', async () => {
  const sent = []
  const client = {
    messages: {
      stream: (params) => {
        sent.push(params)
        return {
          async *[Symbol.asyncIterator]() {},
          finalMessage: async () => ({
            content: [{ type: 'text', text: 'Partly' }, { type: 'tool_use', id: 'toolu_9', name: 'x', input: {} }],
            stop_reason: 'max_tokens',
            usage: {},
          }),
        }
      },
    },
  }
  let more
  const second = new Promise((r) => (more = r))
  async function* prompt() {
    yield { type: 'user', message: { content: 'first' } }
    await second
    yield { type: 'user', message: { content: 'second' } }
  }
  const session = createApiQuery({ client, prompt: prompt(), options: { model: 'claude-test' }, fallbacks: false })
  const results = []
  for await (const m of session) {
    if (m.type !== 'result') continue
    results.push(m)
    if (results.length === 1) more()
    else break
  }
  assert.equal(results[0].jarvis_code, 'truncated')
  // The next request carries a tool_result for the cut-off call, so it is valid.
  const history = sent[1].messages
  assert.deepEqual(history[2].content[0], { type: 'tool_result', tool_use_id: 'toolu_9', is_error: true, content: 'Interrupted.' })
})

test('adapter: a refused tool is reported to the model as an error and never runs', async () => {
  let ran = false
  const server = createSdkMcpServer({
    name: 'jarvis_x',
    version: '1.0.0',
    tools: [
      tool('do_it', 'Does it.', { what: z.string() }, async () => {
        ran = true
        return { content: [{ type: 'text', text: 'done' }] }
      }),
    ],
  })
  const fake = await startFakeClaude()
  try {
    // The fake answers "use a tool" with ui_reset; point it at our tool by name instead.
    const client = new Anthropic({ apiKey: null, authToken: TOKEN, baseURL: fake.url, maxRetries: 0 })
    const real = client.messages.stream.bind(client.messages)
    let call = 0
    client.messages.stream = (params, opts) => {
      call++
      if (call === 1) {
        return {
          async *[Symbol.asyncIterator]() {},
          finalMessage: async () => ({
            content: [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__jarvis_x__do_it', input: { what: 'x' } }],
            stop_reason: 'tool_use',
            usage: {},
          }),
        }
      }
      return real(params, opts)
    }
    const { prompt, end } = promptOf('do it')
    const session = createApiQuery({
      client,
      prompt,
      options: {
        model: 'claude-test',
        mcpServers: { jarvis_x: server },
        canUseTool: async () => ({ behavior: 'deny', message: 'Blocked: read-only.' }),
      },
      fallbacks: false,
    })
    const seen = []
    for await (const m of session) {
      seen.push(m)
      if (m.type === 'result') break
    }
    end()
    assert.equal(ran, false)
    const results = seen.find((m) => m.type === 'user').message.content
    assert.deepEqual(results, [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Blocked: read-only.' }])
    assert.equal(seen.at(-1).subtype, 'success')
    const second = fake.requests.at(-1).body
    assert.equal(second.messages.at(-1).content[0].type, 'tool_result')
    assert.equal(second.tools[0].name, 'mcp__jarvis_x__do_it')
    assert.equal(second.tools[0].input_schema.$schema, undefined)
  } finally {
    await fake.close()
  }
})

// ---------------------------------------------------------------------------
// The real bridge, end to end, against the fake service.
// ---------------------------------------------------------------------------

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/** The source by default; set to the bundled backend to test the build (desktop/scripts/bundle-backend.mjs). */
const ENTRY = process.env.JARVIS_TEST_BRIDGE_ENTRY || 'bridge/server.mjs'

async function startBridge(env) {
  const port = await freePort()
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      JARVIS_BRIDGE_HOST: '127.0.0.1',
      JARVIS_BRIDGE_PORT: String(port),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${url}/health`)
      if (res.ok) return { url, child, health: await res.json(), log: () => out }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill()
  throw new Error(`bridge did not start:\n${out}`)
}

function open(url, key) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace(/^http/, 'ws'), key ? ['jarvis.v1', `jarvis-key.${key}`] : [], {
      origin: 'app://jarvis',
    })
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

/** Ask one question; resolve with every frame up to and including done/error. */
function ask(ws, text, id) {
  return new Promise((resolve) => {
    const frames = []
    const on = (raw) => {
      const f = JSON.parse(raw.toString())
      frames.push(f)
      if ((f.type === 'done' || f.type === 'error') && f.ask === id) {
        ws.off('message', on)
        resolve(frames)
      }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ type: 'ask', id, text, mode: 'fast' }))
  })
}

test('bridge + Claude API provider: key required, tools run, answers stream, failures are explained', { timeout: 30_000 }, async () => {
  const fake = await startFakeClaude()
  const bridge = await startBridge({
    JARVIS_AI_PROVIDER: 'anthropic',
    JARVIS_AI_BASE_URL: fake.url,
    ANTHROPIC_AUTH_TOKEN: TOKEN,
    JARVIS_CLIENT_KEY: KEY,
  })
  try {
    assert.deepEqual(bridge.health.ai, { provider: 'anthropic', ready: true, code: 'ok' })
    assert.equal(bridge.health.keyed, true)

    await assert.rejects(open(bridge.url, null), /401/)
    await assert.rejects(open(bridge.url, 'x'.repeat(43)), /401/)

    const ws = await open(bridge.url, KEY)
    assert.equal(ws.protocol, 'jarvis.v1')

    const plain = await ask(ws, 'hello there', 'q1')
    assert.equal(plain.at(-1).type, 'done')
    assert.equal(plain.at(-1).text, 'Hello from the test service.')
    assert.equal(plain.filter((f) => f.type === 'text').map((f) => f.delta).join(''), 'Hello from the test service.')

    const withTool = await ask(ws, 'please use a tool', 'q2')
    assert.ok(withTool.some((f) => f.type === 'ui' && f.op === 'reset'), 'the ui tool reached the interface')
    assert.equal(withTool.at(-1).text, 'Tool finished. Hello from the test service.')

    const denied = await ask(ws, 'fail401', 'q3')
    assert.equal(denied.at(-1).type, 'error')
    assert.equal(denied.at(-1).code, 'auth')
    assert.match(denied.at(-1).message, /did not accept this computer's sign-in/)

    // The conversation carries on after a failure.
    const after = await ask(ws, 'hello again', 'q4')
    assert.equal(after.at(-1).type, 'done')
    ws.close()

    const first = fake.requests[0]
    assert.equal(first.bearer, true, 'the installation token goes as a bearer token')
    assert.equal(first.apiKey, false, 'and never as an API key header')
    assert.match(first.beta, /server-side-fallback-2026-07-01/)
    assert.deepEqual(first.body.thinking, { type: 'adaptive' })
    assert.equal(first.body.output_config.effort, 'low', 'fast mode is low effort')
    const names = first.body.tools.map((t) => t.name)
    assert.ok(names.includes('mcp__jarvis_garage__garage_action'))
    assert.ok(names.includes('web_search'))
    assert.ok(!names.some((n) => /^mcp__jarvis_chrome__|^(Bash|Read|Write|Edit|Glob|Grep)$/.test(n)), `no developer tools: ${names}`)
    assert.doesNotMatch(bridge.log(), new RegExp(TOKEN), 'the token is never logged')
  } finally {
    bridge.child.kill()
    await fake.close()
  }
})

test('bridge without a credential still runs, and every question says AI is not set up', { timeout: 20_000 }, async () => {
  const bridge = await startBridge({ JARVIS_AI_PROVIDER: 'anthropic' })
  try {
    assert.deepEqual(bridge.health.ai, { provider: 'anthropic', ready: false, code: 'no_credential' })
    const ws = await open(bridge.url, null)
    const frames = await ask(ws, 'hello', 'q1')
    assert.equal(frames.at(-1).type, 'error')
    assert.equal(frames.at(-1).message, NOT_READY.no_credential)
    ws.close()
  } finally {
    bridge.child.kill()
  }
})

test('a second bridge on a taken port exits with the port-in-use status, not a crash loop', { timeout: 20_000 }, async () => {
  const first = await startBridge({ JARVIS_AI_PROVIDER: 'none' })
  try {
    const port = new URL(first.url).port
    const second = spawn(process.execPath, [ENTRY], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, JARVIS_AI_PROVIDER: 'none', JARVIS_BRIDGE_HOST: '127.0.0.1', JARVIS_BRIDGE_PORT: port },
      stdio: 'ignore',
    })
    const code = await new Promise((r) => second.on('exit', r))
    assert.equal(code, 78)
  } finally {
    first.child.kill()
  }
})
