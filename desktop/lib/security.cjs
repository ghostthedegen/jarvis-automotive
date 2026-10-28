'use strict'
/**
 * Every trust decision the desktop shell makes, as plain functions.
 *
 * Kept apart from main.cjs, and free of Electron imports, so each rule can be
 * tested on its own (security.test.mjs). The shell's job is to show one local
 * interface and nothing else: the page cannot reach Node, cannot navigate the
 * window away to a site, and gets the microphone and camera and nothing more.
 */

const path = require('node:path')

/** The privileged scheme the interface is served from. Keep in step with
 *  DESKTOP_ORIGIN in bridge/server.mjs. */
const APP_SCHEME = 'app'
const APP_HOST = 'jarvis'
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

/** Origin of a URL, or '' when it has none worth trusting. */
function originOf(url) {
  try {
    const u = new URL(url)
    // The WHATWG parser gives 'null' as the origin of non-special schemes, so
    // the app scheme is assembled by hand.
    if (u.protocol === `${APP_SCHEME}:`) return `${APP_SCHEME}://${u.host}`
    return u.origin === 'null' ? '' : u.origin
  } catch {
    return ''
  }
}

/**
 * The origins the interface itself may be served from: the packaged app, plus
 * the Vite dev server when the shell was started against one.
 */
function trustedOrigins(devServerUrl) {
  const set = new Set([APP_ORIGIN])
  if (devServerUrl) {
    const o = originOf(devServerUrl)
    if (o) set.add(o)
  }
  return set
}

function isTrusted(url, trusted) {
  const o = originOf(url)
  return o !== '' && trusted.has(o)
}

/**
 * Only plain web links leave the app, and only to the default browser. No
 * file:, no custom protocol handlers (ms-settings:, search-ms: and friends are
 * how a link becomes code execution on Windows), no credentials in the URL.
 */
function isSafeExternal(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  if (u.username || u.password) return false
  return u.hostname.length > 0
}

/**
 * Permissions the interface uses, and nothing else:
 *   media                       microphone (voice) and camera (hands, vision)
 *   clipboard-sanitized-write   the two "copy" buttons
 *   fullscreen                  video results and blades
 * Everything else — geolocation, notifications, MIDI, HID, serial, USB,
 * display capture, opening external protocols — is refused, and only the
 * interface's own origin may hold even these.
 */
const ALLOWED_PERMISSIONS = new Set(['media', 'clipboard-sanitized-write', 'fullscreen'])

function allowPermission(permission, requestingUrl, trusted, mediaTypes) {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false
  if (!isTrusted(requestingUrl, trusted)) return false
  if (permission === 'media' && Array.isArray(mediaTypes)) {
    return mediaTypes.every((t) => t === 'audio' || t === 'video')
  }
  return true
}

/**
 * Map a request on the app scheme to a file in the built interface, or null.
 * The resolved path must stay inside the root: `app://jarvis/../../secrets`
 * is normalised by the URL parser, but percent-encoded separators are not, so
 * the containment check is done on the decoded, resolved path.
 */
function resolveAsset(root, pathname) {
  let rel
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (rel.includes('\0')) return null
  if (rel === '/' || rel === '') rel = '/index.html'
  const full = path.resolve(root, '.' + rel.replace(/\\/g, '/'))
  const base = path.resolve(root)
  const inside = path.relative(base, full)
  if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) return null
  return full
}

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  originOf,
  trustedOrigins,
  isTrusted,
  isSafeExternal,
  allowPermission,
  resolveAsset,
}
