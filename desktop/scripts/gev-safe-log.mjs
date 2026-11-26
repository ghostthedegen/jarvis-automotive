// Only fixed status words and bounded timing/count observations may reach logs.
const FIELDS = new Set(['ok', 'enabled', 'built', 'loading', 'hidden', 'timedOut', 'reloading', 'frames', 'ms', 'totalMs', 'firstAudioMs', 'maxGapMs', 'pieces', 'gumCalls', 'port4173', 'port8787', 'phase', 'outcome', 'state'])
const WORDS = new Set(['ready', 'loading', 'starting', 'off', 'failed', 'unavailable', 'degraded', 'stopped', 'confirmed', 'unconfirmed', 'not_ready'])
export function safeStatus(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 3 || Array.isArray(value)) return {}
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    if (!FIELDS.has(key)) continue
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9) || (typeof v === 'string' && WORDS.has(v))) out[key] = v
  }
  return out
}
