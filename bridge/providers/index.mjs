/**
 * Which AI the bridge talks to, and with what credential.
 *
 *   claude-code  DEVELOPMENT ONLY. The Claude Agent SDK on the developer's own
 *                Claude Code login, every MCP server in their config. The
 *                default for `npm start`, unchanged. Anthropic does not allow a
 *                claude.ai login to power a product other people use, so this
 *                never ships as a garage's AI.
 *
 *   anthropic    The Claude API (providers/anthropic.mjs). The desktop app's
 *                embedded backend uses this. The credential is one of:
 *                  token   a per-installation token for a JARVIS service that
 *                          holds the organisation's API key and forwards to the
 *                          Claude API (JARVIS_AI_BASE_URL must name it). What a
 *                          garage gets: revocable, rate-limited, no API key on
 *                          the PC.
 *                  apiKey  an Anthropic API key, sent to the Claude API
 *                          directly. For a developer testing on their own
 *                          machine, never for an installer.
 *
 *   none         No AI. The bridge still runs (pictures, pages, speech) and
 *                every question gets a plain sentence saying AI is off.
 *
 * The credential comes from `secrets` (what the desktop app sends over the
 * utility-process port, never through the environment) or, for a bridge run
 * by hand, from ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY.
 */

import Anthropic from '@anthropic-ai/sdk'
import { query as agentQuery } from '@anthropic-ai/claude-agent-sdk'
import { createApiQuery } from './anthropic.mjs'
import { NOT_READY } from './errors.mjs'

export const PROVIDERS = ['claude-code', 'anthropic', 'none']

/** Answers past the per-request deadline would outlast the interface's own two-minute wait. */
const REQUEST_TIMEOUT_MS = 110_000

/** https only — or loopback, for a local test service. */
export function validBaseUrl(raw) {
  if (typeof raw !== 'string' || raw === '') return false
  let url
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.username || url.password || url.search || url.hash) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
}

const CREDENTIAL = /^[\x21-\x7e]{20,512}$/

/** A query that answers every question with why there is no AI. */
function unavailable(code) {
  const message = NOT_READY[code] ?? NOT_READY.unknown_provider
  return ({ prompt }) => {
    async function* run() {
      yield { type: 'system', subtype: 'init', mcp_servers: [], tools: [] }
      for await (const msg of prompt) {
        if (msg?.message?.content == null) continue
        yield {
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: [`AI unavailable: ${code}`],
          jarvis_message: message,
          jarvis_code: code,
          usage: {},
          num_turns: 0,
        }
      }
    }
    const stream = run()
    return {
      [Symbol.asyncIterator]: () => stream,
      async interrupt() {},
      async setModel() {},
      async applyFlagSettings() {},
      close() {},
    }
  }
}

/**
 * @param {{ env?: Record<string, string | undefined>, secrets?: { kind?: string, value?: string } | null }} opts
 * @returns {{ name: string, ready: boolean, code: string, detail: string, query: Function, client?: object, credentialKind?: string }}
 */
export function selectProvider({ env = process.env, secrets = null } = {}) {
  const name = env.JARVIS_AI_PROVIDER || 'claude-code'
  const down = (code, detail) => ({ name, ready: false, code, detail, query: unavailable(code) })

  if (name === 'claude-code') {
    return { name, ready: true, code: 'ok', detail: 'Claude Code login (development only)', query: agentQuery }
  }
  if (name === 'none') return down('disabled', 'AI switched off')
  if (name !== 'anthropic') return down('unknown_provider', `unknown provider "${name}"`)

  let kind = null
  let value = null
  if (secrets?.kind && secrets.value) {
    kind = secrets.kind
    value = secrets.value
  } else if (env.ANTHROPIC_AUTH_TOKEN) {
    kind = 'token'
    value = env.ANTHROPIC_AUTH_TOKEN
  } else if (env.ANTHROPIC_API_KEY) {
    kind = 'apiKey'
    value = env.ANTHROPIC_API_KEY
  }
  if (!value || (kind !== 'token' && kind !== 'apiKey') || !CREDENTIAL.test(value)) {
    return down('no_credential', 'no AI credential on this computer')
  }

  const baseURL = env.JARVIS_AI_BASE_URL || (kind === 'apiKey' ? 'https://api.anthropic.com' : '')
  // A JARVIS service token means nothing to anyone else, so it is never sent
  // anywhere that was not named for it.
  if (!baseURL) return down('no_base_url', 'a service token needs JARVIS_AI_BASE_URL')
  if (!validBaseUrl(baseURL)) return down('bad_base_url', 'JARVIS_AI_BASE_URL must be https (or loopback)')

  const client = new Anthropic({
    // Both stated, so a key or token lying around in the environment is never
    // picked up in place of the one chosen here.
    apiKey: kind === 'apiKey' ? value : null,
    authToken: kind === 'token' ? value : null,
    baseURL,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: 2,
    // fetch would follow a redirect with the API key still attached, to a host
    // nobody configured and that validBaseUrl never saw. The service does not
    // redirect, so one is treated as a failure.
    fetchOptions: { redirect: 'error' },
  })
  const fallbacks = env.JARVIS_AI_FALLBACKS !== '0'
  return {
    name,
    ready: true,
    code: 'ok',
    detail: `Claude API via ${new URL(baseURL).host} (${kind === 'token' ? 'installation token' : 'API key — developer testing only'})`,
    query: (args) => createApiQuery({ ...args, client, fallbacks }),
    // Research (bridge/research) uses the same client in its own requests, and must know whether it is a service token.
    client,
    credentialKind: kind,
  }
}
