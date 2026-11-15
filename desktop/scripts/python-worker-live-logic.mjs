/**
 * Pure verdict for the live worker's "request round trip" check, kept apart from
 * python-worker-live-win.mjs (which is Windows-only) so it can be unit tested.
 *
 * outcome is { ok: true, value } (the request resolved) or { ok: false, err } (it rejected).
 * A pass is a resolved plain object, or a rejection that came FROM THE WORKER:
 * code invalid_params carrying a non-empty issues array. Bridge-side failures
 * (timeout, worker_exited, stopped, not_ready, busy, ...) never pass.
 */
export function classifyRoundTrip(outcome) {
  if (!outcome || typeof outcome !== 'object') return false
  if (outcome.ok === true) {
    const v = outcome.value
    if (v === null || typeof v !== 'object') return false
    const proto = Object.getPrototypeOf(v)
    return proto === Object.prototype || proto === null
  }
  const err = outcome.err
  return outcome.ok === false && !!err && err.code === 'invalid_params' && Array.isArray(err.issues) && err.issues.length > 0
}
