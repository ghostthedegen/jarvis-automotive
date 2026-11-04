'use strict'
/**
 * Settings → Claude AI: checking an API key before it is stored, and "Test
 * Connection", for the desktop shell (main.cjs).
 *
 * Test Connection lists the models the credential may use (GET /v1/models).
 * That answers every question that matters — is the key accepted, is the
 * network up, is the service answering — without asking Claude anything, so
 * it is not a billed request. The key goes only to the address the backend
 * itself would send it to, and is never logged or returned.
 */

const ANTHROPIC = 'https://api.anthropic.com'
const API_KEY = /^sk-ant-[A-Za-z0-9_-]{20,500}$/
const TIMEOUT_MS = 10_000

/** A pasted key, tidied, or null when it is not an Anthropic API key. */
function normaliseApiKey(raw) {
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  return API_KEY.test(v) ? v : null
}

/**
 * Ask the Claude API whether this credential works.
 *
 * @returns {Promise<{ ok: boolean, code: string, message: string }>}
 */
async function testCredential({ credential, baseUrl = '', fetchImpl = fetch }) {
  if (!credential) return { ok: false, code: 'not_configured', message: 'Claude API is not configured: no API key is stored on this computer.' }
  const base = (baseUrl || (credential.kind === 'apiKey' ? ANTHROPIC : '')).replace(/\/+$/, '')
  if (!base) return { ok: false, code: 'no_service', message: 'An installation token needs the JARVIS AI service address, which this build does not have.' }
  const headers = { 'anthropic-version': '2023-06-01' }
  if (credential.kind === 'apiKey') headers['x-api-key'] = credential.value
  else headers.authorization = `Bearer ${credential.value}`
  let res
  try {
    res = await fetchImpl(`${base}/v1/models?limit=1`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    return {
      ok: false,
      code: timedOut ? 'timeout' : 'network',
      message: timedOut
        ? `No answer from ${new URL(base).host} within ${TIMEOUT_MS / 1000} seconds.`
        : `Could not reach ${new URL(base).host}: check the internet connection.`,
    }
  }
  if (res.ok) return { ok: true, code: 'ok', message: `Connected: ${new URL(base).host} accepted the key.` }
  const byStatus = {
    401: ['unauthorized', 'The API key was refused (401). Check it was copied in full, or create a new one.'],
    403: ['forbidden', 'The API key is not allowed to use the Claude API (403).'],
    429: ['rate_limited', 'The Claude API is limiting requests right now (429). The key itself was accepted.'],
  }
  const [code, message] = byStatus[res.status] ?? [
    res.status >= 500 ? 'service' : 'http',
    `The Claude API answered ${res.status}${res.status >= 500 ? ': the service is having trouble; try again shortly' : ''}.`,
  ]
  return { ok: res.status === 429, code, message }
}

module.exports = { normaliseApiKey, testCredential, ANTHROPIC }
