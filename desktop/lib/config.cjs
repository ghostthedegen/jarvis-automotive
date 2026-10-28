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
 * With none of them, the app looks for a bridge at 127.0.0.1:8787 and starts
 * nothing ('external' mode). A production installer ships without a file.
 *
 *   {
 *     "bridge": {
 *       "mode": "wsl",                       // or "external"
 *       "url": "http://127.0.0.1:8787",
 *       "distro": "Ubuntu-24.04",            // wsl only
 *       "repo": "/home/me/jarvis-open-source", // wsl only
 *       "node": "/home/me/.nvm/versions/node/v24/bin/node", // wsl only
 *       "writes": false                      // JARVIS_ALLOW_WRITES
 *     },
 *     "devServerUrl": "http://localhost:5173", // optional: load Vite instead of the build
 *     "update": { "feed": "https://updates.example.com/garage-key/stable/" }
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

function normalise(raw) {
  const b = raw && typeof raw.bridge === 'object' && raw.bridge ? raw.bridge : {}
  const url = typeof b.url === 'string' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(b.url)
    ? b.url
    : 'http://127.0.0.1:8787'
  return {
    bridge: {
      mode: b.mode === 'wsl' ? 'wsl' : 'external',
      url,
      distro: typeof b.distro === 'string' ? b.distro : '',
      repo: typeof b.repo === 'string' ? b.repo : '',
      node: typeof b.node === 'string' ? b.node : '',
      writes: b.writes === true,
    },
    devServerUrl:
      typeof raw?.devServerUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(raw.devServerUrl)
        ? raw.devServerUrl
        : '',
    updateFeed: raw?.update && typeof raw.update.feed === 'string' ? feedBase(raw.update.feed) : '',
  }
}

module.exports = { loadConfig, normalise }
