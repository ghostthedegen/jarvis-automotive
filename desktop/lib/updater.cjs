'use strict'
/**
 * Updates for the installed app: find a newer release, download it, prove it is
 * ours, and run its installer when restarting is safe.
 *
 * Why not electron-updater: the shell ships with no node_modules (see
 * electron-builder.yml), and electron-updater's only check on an unsigned
 * installer is a SHA-512 read from the same server that serves the file — so
 * whoever controls the server controls the PC. This is the part of it we need,
 * with the trust moved off the server:
 *
 *   1. The feed holds one file, latest.json: a manifest (version, installer
 *      name, size, SHA-512, commit) and an Ed25519 signature over it. It is
 *      signed in CI with a key that lives only in a GitHub Actions secret. The
 *      public keys are in build-info.json, inside the app's asar, which the
 *      asar-integrity fuse protects. A manifest no trusted key signed is
 *      refused, whatever the server says, HTTPS or not.
 *   2. Only a strictly newer version on the same channel and product is taken
 *      (no downgrades, no test builds on a garage PC).
 *   3. The installer is streamed to a cache folder, hashed as it arrives, size
 *      capped, and kept only if its SHA-512 matches the signed one. It is hashed
 *      again just before it runs. Checks go on after a download: a newer
 *      release (a fix) replaces one that has not been installed yet.
 *   4. It runs only on a restart the mechanic asked for while nothing is
 *      unsaved, or when they quit JARVIS themselves. The NSIS installer's own
 *      update mode (/S --updated) replaces the program folder and nothing else:
 *      saved cases and settings are in %APPDATA%\JARVIS, which it never touches.
 *
 * No credentials of any kind are needed or held: the feed is public-read or a
 * per-garage capability URL, and the signature is what makes it trustworthy.
 *
 * Free of Electron imports so every rule is unit-tested (updater.test.mjs);
 * main.cjs supplies fetch, spawn and the paths.
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const PRODUCT = 'jarvis-automotive'
const MANIFEST_FILE = 'latest.json'
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024
const CHECK_TIMEOUT_MS = 20_000
/** A stalled download is abandoned after this long without a byte. */
const STALL_MS = 60_000

// -- rules -----------------------------------------------------------------

/** [major, minor, patch] for a plain x.y.z version, or null. */
function parseVersion(v) {
  const m = typeof v === 'string' && /^(\d{1,6})\.(\d{1,6})\.(\d{1,9})$/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** True when version a is strictly newer than b. False if either is malformed. */
function isNewer(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/**
 * The feed's base URL, normalised with a trailing slash, or '' when it is not
 * one we will fetch from: HTTPS anywhere, plain HTTP only on this machine (the
 * local test feed). Never credentials in the URL — they would end up in logs.
 */
function feedBase(raw) {
  let u
  try {
    u = new URL(raw)
  } catch {
    return ''
  }
  if (u.username || u.password || u.search || u.hash) return ''
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return ''
  if (!u.pathname.endsWith('/')) u.pathname += '/'
  return u.toString()
}

/** Ed25519 public keys from build-info ({ keyId: base64url x }), as KeyObjects. */
function loadKeys(raw) {
  const keys = new Map()
  if (!raw || typeof raw !== 'object') return keys
  for (const [id, x] of Object.entries(raw)) {
    try {
      keys.set(id, crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' }))
    } catch {
      /* a malformed key is no key */
    }
  }
  return keys
}

const SHA512_B64 = /^[A-Za-z0-9+/]{86}==$/
const INSTALLER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.exe$/

/**
 * Check a latest.json envelope against the trusted keys and this build.
 * Returns { manifest } or { error }. The signature covers the exact payload
 * bytes, so nothing outside `payload` is believed.
 */
function verifyEnvelope(text, keys, { channel }) {
  let env
  try {
    env = JSON.parse(text)
  } catch {
    return { error: 'the update feed returned something that is not JSON' }
  }
  if (!env || typeof env.payload !== 'string' || typeof env.sig !== 'string' || typeof env.keyId !== 'string') {
    return { error: 'the update manifest is incomplete' }
  }
  const key = keys.get(env.keyId)
  if (!key) return { error: `the update manifest is signed with an unknown key (${env.keyId.slice(0, 40)})` }
  const payload = Buffer.from(env.payload, 'base64')
  let ok = false
  try {
    ok = crypto.verify(null, payload, key, Buffer.from(env.sig, 'base64'))
  } catch {
    ok = false
  }
  if (!ok) return { error: 'the update manifest signature is not valid' }

  let m
  try {
    m = JSON.parse(payload.toString('utf8'))
  } catch {
    return { error: 'the signed update manifest is not JSON' }
  }
  if (!m || m.product !== PRODUCT) return { error: 'the update is for a different product' }
  if (m.channel !== channel) return { error: `the update is for the ${String(m.channel)} channel, not ${channel}` }
  if (!parseVersion(m.version)) return { error: 'the update has no valid version' }
  if (typeof m.file !== 'string' || !INSTALLER_NAME.test(m.file)) return { error: 'the update installer name is not valid' }
  if (!Number.isSafeInteger(m.size) || m.size <= 0 || m.size > MAX_INSTALLER_BYTES) return { error: 'the update size is not valid' }
  if (typeof m.sha512 !== 'string' || !SHA512_B64.test(m.sha512)) return { error: 'the update checksum is not valid' }
  if (typeof m.commit !== 'string' || !/^[0-9a-f]{40}$/.test(m.commit)) return { error: 'the update does not name its commit' }
  return {
    manifest: {
      version: m.version,
      channel: m.channel,
      file: m.file,
      size: m.size,
      sha512: m.sha512,
      commit: m.commit,
      releasedAt: typeof m.releasedAt === 'string' ? m.releasedAt.slice(0, 40) : '',
    },
  }
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512')
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('base64')))
  })
}

/** Arguments for the NSIS installer's silent update mode (electron-builder's). */
function installerArgs(relaunch) {
  return ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])]
}

// -- the updater -----------------------------------------------------------

/**
 * @param {object} o
 * @param {string} o.current      this build's version
 * @param {string} o.channel      'stable' or 'test'
 * @param {string} o.feed         feed base URL from build-info / config
 * @param {object} o.keys         { keyId: base64url } trusted public keys
 * @param {string} o.cacheDir     where downloads go (outside the install dir)
 * @param {object} o.log
 * @param {Function} o.fetchImpl  fetch(url, { signal, cache }) -> Response
 * @param {Function} o.spawnImpl  child_process.spawn
 * @param {Function} o.onState    called with every new state
 */
function createUpdater({ current, channel, feed, keys, cacheDir, log, fetchImpl, spawnImpl, onState = () => {} }) {
  const base = feedBase(feed || '')
  const trusted = loadKeys(keys)
  const disabled = !parseVersion(current)
    ? 'this build has no release version'
    : !base
      ? 'no update feed is configured for this build'
      : trusted.size === 0
        ? 'no update signing key is configured for this build'
        : ''

  let state = {
    status: disabled ? 'disabled' : 'idle', // idle | checking | current | downloading | ready | error | disabled | installing
    current,
    channel,
    available: null, // { version, releasedAt, commit, size }
    progress: null, // { received, total }
    error: disabled || null,
    checkedAt: null,
    unsaved: [],
  }
  let ready = null // { manifest, file }
  let running = null

  const set = (patch) => {
    state = { ...state, ...patch }
    onState(state)
  }

  /** The body as text, refusing to hold more than `max` bytes of it. */
  async function readCapped(res, max) {
    const reader = res.body.getReader()
    const parts = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) {
        await reader.cancel().catch(() => {})
        throw new Error('the update manifest is too large')
      }
      parts.push(value)
    }
    return Buffer.concat(parts).toString('utf8')
  }

  async function fetchManifest() {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS)
    try {
      const res = await fetchImpl(base + MANIFEST_FILE, { signal: ctl.signal, cache: 'no-store' })
      if (res.status === 404) return { none: true }
      if (!res.ok || !res.body) throw new Error(`the update server answered ${res.status}`)
      return { text: await readCapped(res, MAX_MANIFEST_BYTES) }
    } finally {
      clearTimeout(timer)
    }
  }

  const unlinkQuiet = (file) => {
    try {
      fs.unlinkSync(file)
    } catch {
      /* not there */
    }
  }

  async function download(m) {
    fs.mkdirSync(cacheDir, { recursive: true })
    const final = path.join(cacheDir, m.file)
    // Kept from an earlier session and still intact: no second download.
    if (fs.existsSync(final)) {
      if ((await hashFile(final).catch(() => '')) === m.sha512) return final
      unlinkQuiet(final)
    }
    const partial = `${final}.partial`
    const ctl = new AbortController()
    let stall = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS)
    const res = await fetchImpl(new URL(m.file, base).toString(), { signal: ctl.signal, cache: 'no-store' }).catch((err) => {
      clearTimeout(stall)
      throw err
    })
    if (!res.ok || !res.body) {
      clearTimeout(stall)
      throw new Error(`the installer download failed (${res.status})`)
    }
    const hash = crypto.createHash('sha512')
    let received = 0
    let lastReport = 0
    // Every chunk is size-checked, hashed and counted on its way to disk;
    // pipeline() carries a network, size or disk error (disk full, access
    // denied) to one rejection and closes both ends.
    const meter = new Transform({
      transform(chunk, _enc, done) {
        clearTimeout(stall)
        stall = setTimeout(() => ctl.abort(), STALL_MS)
        received += chunk.length
        if (received > m.size) return done(new Error('the installer is larger than the signed manifest says'))
        hash.update(chunk)
        if (received - lastReport > 512 * 1024 || received === m.size) {
          lastReport = received
          set({ progress: { received, total: m.size } })
        }
        done(null, chunk)
      },
    })
    try {
      await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(partial))
    } catch (err) {
      unlinkQuiet(partial)
      throw ctl.signal.aborted ? new Error('the download stalled') : err
    } finally {
      clearTimeout(stall)
    }
    if (received !== m.size || hash.digest('base64') !== m.sha512) {
      unlinkQuiet(partial)
      throw new Error('the downloaded installer does not match the signed checksum; it was discarded')
    }
    fs.renameSync(partial, final)
    return final
  }

  /** Remove installers in our own cache folder other than `keep`. */
  function prune(keep) {
    let names = []
    try {
      names = fs.readdirSync(cacheDir)
    } catch {
      return
    }
    for (const n of names) {
      if (n === keep || !/\.exe(\.partial)?$/.test(n)) continue
      unlinkQuiet(path.join(cacheDir, n))
    }
  }

  /**
   * Look for a newer release and download it. Also runs while one is already
   * downloaded: a fix published since then replaces it before it is installed.
   */
  async function check() {
    if (disabled) return state
    if (running) return running
    if (state.status === 'installing') return state
    running = (async () => {
      // A pending update stays installable whatever this check finds.
      const pending = ready
      const floor = pending ? pending.manifest.version : current
      const back = (patch) => set(pending ? { status: 'ready', progress: { received: pending.manifest.size, total: pending.manifest.size }, ...patch } : patch)
      set({ status: 'checking', error: null })
      try {
        const got = await fetchManifest()
        const checkedAt = new Date().toISOString()
        if (got.none) {
          back(pending ? { checkedAt } : { status: 'current', available: null, checkedAt })
          return state
        }
        const v = verifyEnvelope(got.text, trusted, { channel })
        if (v.error) throw new Error(v.error)
        const m = v.manifest
        if (!isNewer(m.version, floor)) {
          log.info(`update: ${floor} is the newest (feed has ${m.version})`)
          back(pending ? { checkedAt } : { status: 'current', available: null, checkedAt })
          return state
        }
        log.info(`update: ${m.version} available (commit ${m.commit.slice(0, 12)}), downloading`)
        // Not installable while the replacement downloads; install() needs 'ready'.
        set({
          status: 'downloading',
          available: { version: m.version, releasedAt: m.releasedAt, commit: m.commit, size: m.size },
          progress: { received: 0, total: m.size },
          checkedAt,
        })
        const file = await download(m)
        ready = { manifest: m, file }
        prune(m.file)
        log.info(`update: ${m.version} downloaded and verified (${file})`)
        set({ status: 'ready', progress: { received: m.size, total: m.size } })
      } catch (err) {
        const message = String(err && err.message ? err.message : err)
        log.warn(`update: ${message}`)
        if (pending && ready === pending) {
          back({ error: message, available: { version: pending.manifest.version, releasedAt: pending.manifest.releasedAt, commit: pending.manifest.commit, size: pending.manifest.size } })
        } else {
          set({ status: 'error', error: message, progress: null })
        }
      }
      return state
    })().finally(() => {
      running = null
    })
    return running
  }

  /**
   * Run the downloaded installer. `relaunch` for a restart the mechanic asked
   * for; false when they are quitting. Resolves true only once the installer
   * process has actually started. Resolves false, starting nothing, unless an
   * update is ready and, for a restart, nothing is unsaved — checked again
   * after the hash, the last moment before launch.
   */
  async function install({ relaunch }) {
    if (!ready || state.status !== 'ready') return false
    if (relaunch && state.unsaved.length) return false
    const job = ready
    // One at a time: a second request finds 'installing' and stops above.
    set({ status: 'installing', error: null })
    const refuse = (patch) => {
      set({ status: 'ready', ...patch })
      return false
    }
    // The cache folder is the user's; hash again in case it changed since.
    const now = await hashFile(job.file).catch(() => '')
    if (now !== job.manifest.sha512) {
      if (ready === job) ready = null
      set({ status: 'error', error: 'the downloaded installer changed on disk and was not run' })
      return false
    }
    if (relaunch && state.unsaved.length) return refuse({})
    log.info(`update: running ${job.file} ${installerArgs(relaunch).join(' ')}`)
    let child
    try {
      child = spawnImpl(job.file, installerArgs(relaunch), { detached: true, stdio: 'ignore', windowsHide: true })
    } catch (err) {
      log.error('update: installer failed to start', err)
      return refuse({ error: `the installer could not be started: ${err.message}` })
    }
    const started = await new Promise((resolve) => {
      child.once('spawn', () => resolve(null))
      child.once('error', (err) => resolve(err))
    })
    if (started) {
      log.error('update: installer failed to start', started)
      return refuse({ error: `the installer could not be started: ${started.message}` })
    }
    child.unref()
    return true
  }

  return {
    state: () => state,
    check,
    install,
    /** What the page says is unsaved: short labels, shown in Settings. */
    setUnsaved(list) {
      const clean = Array.isArray(list) ? list.filter((x) => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, 12) : []
      set({ unsaved: clean })
    },
  }
}

module.exports = {
  PRODUCT,
  MANIFEST_FILE,
  createUpdater,
  feedBase,
  hashFile,
  installerArgs,
  isNewer,
  loadKeys,
  parseVersion,
  verifyEnvelope,
}
