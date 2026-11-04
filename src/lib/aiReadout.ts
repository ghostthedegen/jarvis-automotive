import type { AiInfo, Link } from '../store'

export type Level = 'ok' | 'busy' | 'warn' | 'off'

const linkText: Record<Link, [string, Level]> = {
  connecting: ['Connecting', 'busy'],
  online: ['Online', 'ok'],
  offline: ['Offline', 'warn'],
}

/**
 * The "Claude AI" readout. Two facts, kept apart: is the backend connected
 * (`link`), and can Claude answer through it (`ai`, from the backend's
 * /health). Connected with no API key set up reads "Not configured", never
 * "Online"; a backend that is not running reads "Backend offline".
 */
export function aiReadout(link: Link, ai: AiInfo | null, viaBackend: boolean): [string, Level] {
  if (!viaBackend) return linkText[link]
  if (link === 'connecting') return ['Connecting', 'busy']
  if (link === 'offline') return ['Backend offline', 'warn']
  if (!ai) return ['Connected', 'ok']
  if (ai.ready) return ['Online', 'ok']
  if (ai.code === 'no_credential') return ['Not configured', 'warn']
  if (ai.code === 'disabled') return ['Switched off', 'off']
  return ['Unavailable', 'warn']
}
