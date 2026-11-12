'use strict'
/**
 * Desktop configuration: where the bridge is, and whether to start it.
 *
 * Read from the first of these that exists:
 *   1. the file named by JARVIS_DESKTOP_CONFIG
 *   2. jarvis-desktop.json in the user's app data folder
 *      (%APPDATA%\JARVIS on Windows) — for overriding an installed copy
 *   3. jarvis-desktop.json beside the app's resources — written by
 *      `npm run desktop:install-dev` for the development build only
 *
 * With none of them, the app runs its own bundled backend ('embedded' mode)
 * on 127.0.0.1:8787, answering with the Claude API through the address in
 * `ai.baseUrl` and the credential in this PC's encrypted store
 * (lib/credentials.cjs). A production installer ships without a file, and
 * never with a credential.
 *
 *   {
 *     "bridge": {
 *       "mode": "embedded",                  // or "wsl" (development), "external"
 *       "url": "http://127.0.0.1:8787",
 *       "distro": "Ubuntu-24.04",            // wsl only
 *       "repo": "/home/me/jarvis-open-source", // wsl only
 *       "node": "/home/me/.nvm/versions/node/v24/bin/node", // wsl only
 *       "writes": false                      // JARVIS_ALLOW_WRITES
 *     },
 *     "ai": {                                // embedded mode only; nothing secret here
 *       "provider": "anthropic",             // or "none"
 *       "baseUrl": "https://ai.example.com", // the JARVIS AI service (https)
 *       "model": ""                          // optional, e.g. "claude-opus-5"
 *     },
 *     "devServerUrl": "http://localhost:5173", // optional: load Vite instead of the build
 *     "update": { "feed": "https://updates.example.com/garage-key/stable/" },
 *     "startWithWindowsOnFirstRun": true    // development install only
 *   }
 *
 * `update.feed` points one installed copy at a different update feed (say, a
 * per-garage URL). It cannot weaken anything: the channel and the keys a
 * release must be signed with are fixed in the build (lib/updater.cjs).
 */

const fs = require('node:fs')
const path = require('node:path')
const { feedBase } = require('./updater.cjs')

function loadConfig({ userData, resources, env = process.env }) {
  const candidates = [
    env.JARVIS_DESKTOP_CONFIG,
    userData && path.join(userData, 'jarvis-desktop.json'),
    resources && path.join(resources, 'jarvis-desktop.json'),
  ].filter(Boolean)

  for (const file of candidates) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    try {
      return { file, ...normalise(JSON.parse(text)) }
    } catch (err) {
      return { file, error: `could not read ${file}: ${err.message}`, ...normalise({}) }
    }
  }
  return { file: null, ...normalise({}) }
}

const MODES = ['embedded', 'wsl', 'external']

/** https, or loopback http for a local test service — the rule the bridge applies too. */
function validServiceUrl(raw) {
  if (typeof raw !== 'string') return false
  try {
    const u = new URL(raw)
    if (u.username || u.password || u.search || u.hash) return false
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))
  } catch {
    return false
  }
}

function normalise(raw) {
  const b = raw && typeof raw.bridge === 'object' && raw.bridge ? raw.bridge : {}
  const a = raw && typeof raw.ai === 'object' && raw.ai ? raw.ai : {}
  const url = typeof b.url === 'string' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(b.url)
    ? b.url
    : 'http://127.0.0.1:8787'
  return {
    bridge: {
      mode: MODES.includes(b.mode) ? b.mode : 'embedded',
      url,
      distro: typeof b.distro === 'string' ? b.distro : '',
      repo: typeof b.repo === 'string' ? b.repo : '',
      node: typeof b.node === 'string' ? b.node : '',
      writes: b.writes === true,
    },
    ai: {
      // The embedded backend speaks only to the Claude API, or to nothing.
      // A developer's Claude Code login is WSL mode's business.
      provider: a.provider === 'none' ? 'none' : 'anthropic',
      baseUrl: validServiceUrl(a.baseUrl) ? a.baseUrl.replace(/\/+$/, '') : '',
      model: typeof a.model === 'string' && /^claude-[a-z0-9.-]{1,60}$/.test(a.model) ? a.model : '',
    },
    devServerUrl:
      typeof raw?.devServerUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(raw.devServerUrl)
        ? raw.devServerUrl
        : '',
    updateFeed: raw?.update && typeof raw.update.feed === 'string' ? feedBase(raw.update.feed) : '',
    // Written only by desktop:install-dev: register the sign-in start once.
    startWithWindowsOnFirstRun: raw?.startWithWindowsOnFirstRun === true,
  }
}

module.exports = { loadConfig, normalise }
