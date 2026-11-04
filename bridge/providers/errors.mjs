/**
 * What to say when the AI service fails, and what to log.
 *
 * `message` can be spoken aloud, so it is one or two plain sentences with no
 * command, path or status code in it, and it says what still works. `detail`
 * is for bridge.log: class, status, the service's error type and request id
 * only. Never the response text, which a misbehaving service could fill with
 * anything, a credential included.
 */

export const STILL_WORKS = 'Garage records, receipts and scan files still work.'

export const NOT_READY = {
  no_credential: `AI is not set up on this computer yet, so I can't answer questions. ${STILL_WORKS}`,
  no_base_url: `AI is not fully set up on this computer: the address of the AI service is missing. ${STILL_WORKS}`,
  bad_base_url: `AI is not set up correctly on this computer: the address of the AI service is not valid. ${STILL_WORKS}`,
  disabled: `AI is switched off on this computer. ${STILL_WORKS}`,
  unknown_provider: `AI is not set up correctly on this computer. ${STILL_WORKS}`,
}

/**
 * @param {unknown} err  what the Anthropic SDK threw
 * @param {object} A     the SDK's default export, for its error classes
 * @returns {{ code: string, message: string, detail: string }}
 */
export function describeFailure(err, A) {
  const e = /** @type {any} */ (err)
  const detail = [
    e?.constructor?.name ?? 'Error',
    e?.status ? `HTTP ${e.status}` : '',
    typeof e?.error?.error?.type === 'string' ? e.error.error.type.slice(0, 60) : '',
    e?.requestID ? `request ${String(e.requestID).slice(0, 80)}` : '',
    // A local failure (no network) has no service text; its code is enough.
    !e?.status && e?.cause?.code ? String(e.cause.code).slice(0, 40) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const say = (code, message) => ({ code, message, detail })

  // Most specific first: the timeout is a kind of connection error.
  if (err instanceof A.APIUserAbortError) return say('aborted', 'Stopped.')
  if (err instanceof A.APIConnectionTimeoutError) return say('timeout', 'The AI service took too long to answer. Try again.')
  if (err instanceof A.APIConnectionError) {
    return say('offline', `I can't reach the AI service. Check the internet connection. ${STILL_WORKS}`)
  }
  if (err instanceof A.AuthenticationError) {
    return say('auth', `The AI service did not accept this computer's sign-in, so I can't answer that. ${STILL_WORKS}`)
  }
  if (err instanceof A.PermissionDeniedError) {
    return say('forbidden', `This computer is not allowed to use the AI service at the moment. ${STILL_WORKS}`)
  }
  if (err instanceof A.NotFoundError) {
    return say('not_found', 'The AI service address or model in this installation\'s settings is wrong.')
  }
  if (err instanceof A.RateLimitError) {
    return say('rate_limited', 'The AI service is busy, or this garage has reached its usage limit. Try again in a minute.')
  }
  if (err instanceof A.BadRequestError) return say('bad_request', 'The AI service rejected that request.')
  // 500, 529 (overloaded) and anything else the service answered with.
  if (err instanceof A.APIError) return say('service', 'The AI service is having trouble right now. Try again shortly.')
  return say('unknown', 'Something went wrong talking to the AI service.')
}
