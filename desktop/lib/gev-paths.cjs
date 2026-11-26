'use strict'
/**
 * Where the built-in God's Eye lives and whether it is intact.
 *
 * Order: JARVIS_GEV_BUILD (a developer build), then `<resources>/gev` (packaged),
 * then `desktop/gev-build` beside the sources. The manifest (desktop/scripts/
 * bundle-gev.mjs) lists every file with its size and SHA-256; the first start
 * checks every hash, later starts only sizes. Nothing is read from a key file.
 */

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const REQUIRED = ['client/index.html', 'harness/main.mjs', 'manifest.json', 'places/cities.json']

/** An absolute directory, or '' when no build can be found. */
function resolveGevDir({ isPackaged = false, resourcesPath = '', env = process.env, dirname = __dirname, exists = fs.existsSync } = {}) {
  const dev = env?.JARVIS_GEV_BUILD
  if (!isPackaged && typeof dev === 'string' && path.isAbsolute(dev) && exists(path.join(dev, 'manifest.json'))) return dev
  if (isPackaged && resourcesPath) {
    const packed = path.join(resourcesPath, 'gev')
    return exists(path.join(packed, 'manifest.json')) ? packed : ''
  }
  const beside = path.resolve(dirname, '..', 'gev-build')
  return exists(path.join(beside, 'manifest.json')) ? beside : ''
}

const inside = (root, rel) => {
  const abs = path.resolve(root, rel)
  return abs === root || abs.startsWith(root + path.sep) ? abs : ''
}

/**
 * @returns {{ok:true, files:number} | {ok:false, reason:'not-built'|'corrupt'}}
 * `deep` hashes every file (first start); otherwise only the sizes are compared.
 */
function verifyBuild(folder, { deep = false } = {}) {
  const dir = path.resolve(folder)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  } catch {
    return { ok: false, reason: 'not-built' }
  }
  const entries = Object.entries(manifest?.files ?? {})
  if (!entries.length || !REQUIRED.every((f) => f === 'manifest.json' || Object.hasOwn(manifest.files, f))) return { ok: false, reason: 'corrupt' }
  for (const [rel, meta] of entries) {
    const abs = inside(dir, rel)
    if (!abs) return { ok: false, reason: 'corrupt' }
    try {
      if (fs.statSync(abs).size !== meta.size) return { ok: false, reason: 'corrupt' }
      if (deep && crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') !== meta.sha256) return { ok: false, reason: 'corrupt' }
    } catch {
      return { ok: false, reason: 'corrupt' }
    }
  }
  return { ok: true, files: entries.length }
}

module.exports = { REQUIRED, resolveGevDir, verifyBuild }
