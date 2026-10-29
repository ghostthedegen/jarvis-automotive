/**
 * The Claude API behind the bridge's `query()` interface.
 *
 * server.mjs was written against the Claude Agent SDK, which runs the Claude
 * Code binary and authenticates off the developer's own login. A garage PC has
 * neither, and that login may not power a product anyway. This module answers
 * the same contract with the Messages API, so the rest of the bridge — the
 * socket protocol, the turn gate, speech, timing, every JARVIS tool — does not
 * know which one it is talking to:
 *
 *   in   an async iterable of `{ type: 'user', message: { content } }`
 *   out  an async iterable of the SDK's message shapes, the subset server.mjs
 *        reads: `system` (init), `stream_event` (raw API stream events — the
 *        Messages API emits exactly these), `assistant`, `user` (tool
 *        results) and one `result` per question
 *   plus interrupt(), setModel(), applyFlagSettings({ effortLevel }), close()
 *
 * Tools are the bridge's own in-process MCP servers (display, ui, visuals,
 * garage, web, eyes), reached through an in-memory MCP client, so their schemas
 * and argument validation are the same objects the SDK path uses. WebSearch
 * and WebFetch become the API's server-side tools. Nothing else is offered:
 * no shell, no file access, no MCP servers from a developer's config.
 *
 * The client is built by the caller (providers/index.mjs) with the credential
 * and service address, so nothing here reads a secret.
 */

import Anthropic from '@anthropic-ai/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describeFailure } from './errors.mjs'

/** Streaming, so a long answer never hits a request timeout. */
const MAX_TOKENS = 64_000

/** A camera "watch" waits on the interface for its frames; leave room for it. */
const TOOL_TIMEOUT_MS = 90_000

/** Built-in tool names the bridge asks for, mapped to the API's server tools. */
const SERVER_TOOLS = {
  WebSearch: { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
  WebFetch: { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 5 },
}

/** On a policy decline the API re-runs the request on a model it chooses. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

const textOf = (message) =>
  (message?.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')

/** MCP tool output to Messages API tool_result content. */
function toResultContent(content) {
  const blocks = []
  for (const item of Array.isArray(content) ? content : []) {
    if (item?.type === 'text' && typeof item.text === 'string') blocks.push({ type: 'text', text: item.text })
    else if (item?.type === 'image' && typeof item.data === 'string') {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: item.mimeType, data: item.data } })
    } else if (item) blocks.push({ type: 'text', text: JSON.stringify(item) })
  }
  return blocks.length ? blocks : ''
}

/** MCP advertises draft-07 JSON Schema; the API wants the schema itself. */
function inputSchema(schema) {
  const { $schema: _drop, ...rest } = schema ?? {}
  return { type: 'object', properties: {}, ...rest }
}

const addUsage = (sum, u = {}) => {
  for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
    sum[k] += u[k] ?? 0
  }
}

/**
 * @param {{
 *   client: Anthropic,
 *   prompt: AsyncIterable<any>,
 *   options: {
 *     mcpServers?: Record<string, any>, systemPrompt?: string, model: string,
 *     effort?: string, tools?: string[], maxTurns?: number,
 *     canUseTool?: (name: string, input: unknown, opts: object) => Promise<{ behavior: string, message?: string }>,
 *   },
 *   fallbacks?: boolean,
 *   log?: Pick<Console, 'warn' | 'error'>,
 * }} args
 */
export function createApiQuery({ client, prompt, options, fallbacks = true, log = console }) {
  const state = { model: options.model, effort: options.effort ?? 'high' }
  const maxTurns = options.maxTurns ?? 24
  /** The whole conversation, appended to only — thinking blocks included. */
  const messages = []
  /** tool name -> { client, tool } */
  const toolIndex = new Map()
  const toolDefs = []
  const mcpClients = []
  let controller = null
  let closed = false

  async function connectTools() {
    const servers = []
    for (const [key, server] of Object.entries(options.mcpServers ?? {})) {
      // Only the bridge's own in-process servers: anything else would be a
      // process or a URL from someone's config, which a garage PC never has.
      if (server?.type !== 'sdk' || !server.instance) continue
      try {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
        await server.instance.connect(serverSide)
        const mcp = new Client({ name: 'jarvis-bridge', version: '1.0.0' })
        await mcp.connect(clientSide)
        mcpClients.push(mcp)
        const { tools } = await mcp.listTools()
        for (const t of tools) {
          const name = `mcp__${key}__${t.name}`
          toolIndex.set(name, { client: mcp, tool: t.name })
          toolDefs.push({ name, description: t.description ?? '', input_schema: inputSchema(t.inputSchema) })
        }
        servers.push({ name: key, status: 'connected' })
      } catch (err) {
        log.warn(`[jarvis] tool server ${key} unavailable: ${err?.message ?? err}`)
        servers.push({ name: key, status: 'failed' })
      }
    }
    for (const name of options.tools ?? []) {
      if (SERVER_TOOLS[name]) toolDefs.push(SERVER_TOOLS[name])
    }
    return servers
  }

  function request() {
    const params = {
      model: state.model,
      max_tokens: MAX_TOKENS,
      system: options.systemPrompt,
      // A copy: the array grows after this call, and a retry must resend
      // exactly what was asked.
      messages: [...messages],
      tools: toolDefs,
      thinking: { type: 'adaptive' },
      output_config: { effort: state.effort },
      // The system prompt and tool list are the same every turn; caching them
      // is most of the input cost of a spoken conversation.
      cache_control: { type: 'ephemeral' },
    }
    const opts = { signal: controller.signal }
    return fallbacks
      ? client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' }, opts)
      : client.messages.stream(params, opts)
  }

  async function runTool(block, signal) {
    const fail = (content) => ({ type: 'tool_result', tool_use_id: block.id, is_error: true, content })
    const entry = toolIndex.get(block.name)
    if (!entry) return fail(`No tool named ${block.name} is available.`)
    const verdict = (await options.canUseTool?.(block.name, block.input, { signal })) ?? { behavior: 'allow' }
    if (verdict.behavior !== 'allow') return fail(verdict.message ?? 'This tool is not allowed.')
    // The MCP client does not refuse an already-aborted signal, so an
    // interrupt that landed while permission was being decided stops here.
    if (signal.aborted) throw new Anthropic.APIUserAbortError()
    try {
      const res = await entry.client.callTool(
        { name: entry.tool, arguments: block.input ?? {} },
        undefined,
        { signal, timeout: TOOL_TIMEOUT_MS },
      )
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: toResultContent(res.content),
        ...(res.isError ? { is_error: true } : {}),
      }
    } catch (err) {
      if (signal.aborted) throw err
      return fail(`The tool failed: ${err?.message ?? err}`)
    }
  }

  /**
   * After an interrupt the history must still be a valid conversation: a
   * tool_use the model wrote needs a tool_result before the next question.
   */
  function repair() {
    const last = messages.at(-1)
    if (last?.role !== 'assistant' || !Array.isArray(last.content)) return
    const pending = last.content.filter((b) => b.type === 'tool_use')
    if (!pending.length) return
    messages.push({
      role: 'user',
      content: pending.map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: 'Interrupted.' })),
    })
  }

  async function* turn(content) {
    controller = new AbortController()
    const { signal } = controller
    const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    let apiMs = 0
    let calls = 0
    let last = null
    const ended = (extra) => ({ type: 'result', usage, num_turns: calls, duration_api_ms: Math.round(apiMs), total_cost_usd: null, ...extra })

    messages.push({ role: 'user', content })
    try {
      for (let i = 0; i < maxTurns; i++) {
        const began = performance.now()
        const stream = request()
        for await (const event of stream) yield { type: 'stream_event', event }
        const message = await stream.finalMessage()
        apiMs += performance.now() - began
        calls++
        addUsage(usage, message.usage)
        messages.push({ role: 'assistant', content: message.content })
        last = message
        yield { type: 'assistant', message }

        // A server tool (web search) ran long: send it back to carry on.
        if (message.stop_reason === 'pause_turn') continue
        if (message.stop_reason !== 'tool_use') break

        const results = []
        for (const block of message.content) {
          if (signal.aborted) throw new Anthropic.APIUserAbortError()
          if (block.type === 'tool_use') results.push(await runTool(block, signal))
        }
        messages.push({ role: 'user', content: results })
        yield { type: 'user', message: { role: 'user', content: results } }
        if (signal.aborted) throw new Anthropic.APIUserAbortError()
      }
      if (last?.stop_reason === 'tool_use' || last?.stop_reason === 'pause_turn') {
        repair()
        yield ended({ subtype: 'error_max_turns', is_error: true })
      } else if (last?.stop_reason === 'max_tokens') {
        // Cut off: what was said is on screen, but it is not the whole answer,
        // and a tool call in it never ran.
        repair()
        yield ended({
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['max_tokens'],
          jarvis_message: 'That answer was too long and was cut off.',
          jarvis_code: 'truncated',
        })
      } else if (last?.stop_reason === 'refusal') {
        yield ended({
          subtype: 'error_during_execution',
          is_error: true,
          errors: [`refusal: ${last.stop_details?.category ?? 'unspecified'}`],
          jarvis_message: 'I can\'t help with that one.',
        })
      } else {
        yield ended({ subtype: 'success', result: textOf(last) })
      }
    } catch (err) {
      repair()
      if (signal.aborted) {
        // The turn gate waits for this result to know the turn has stopped.
        yield ended({ subtype: 'error_during_execution', is_error: true, errors: ['interrupted'] })
      } else {
        const failure = describeFailure(err, Anthropic)
        log.error(`[jarvis] AI request failed (${failure.code}): ${failure.detail}`)
        yield ended({
          subtype: 'error_during_execution',
          is_error: true,
          errors: [failure.detail],
          jarvis_message: failure.message,
          jarvis_code: failure.code,
        })
      }
    } finally {
      controller = null
    }
  }

  async function* run() {
    try {
      const servers = await connectTools()
      yield { type: 'system', subtype: 'init', mcp_servers: servers, tools: toolDefs.map((t) => t.name) }
      for await (const msg of prompt) {
        if (closed) break
        const content = msg?.message?.content
        if (content == null) continue
        yield* turn(content)
      }
    } finally {
      await Promise.allSettled(mcpClients.map((c) => c.close()))
    }
  }

  const stream = run()
  return {
    [Symbol.asyncIterator]: () => stream,
    async interrupt() {
      controller?.abort()
    },
    async setModel(model) {
      state.model = model
    },
    async applyFlagSettings({ effortLevel } = {}) {
      if (effortLevel) state.effort = effortLevel
    },
    close() {
      closed = true
      controller?.abort()
    },
  }
}
