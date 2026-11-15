/**
 * The Python-worker half of desktop/scripts/pack.mjs, as pure, testable pieces:
 * output-folder validation, pin staging, the electron-builder config changes,
 * and the afterPack hook that verifies the worker before any target is made.
 *
 * The pin travels in the packaged package.json (electron-builder extraMetadata,
 * key jarvisPythonWorker: exactly manifestSha256, protocol, pythonVersion), which
 * the asar-integrity fuse protects; the bridge reads it from there. No pin module
 * is ever packaged: desktop/lib/*.cjs is expanded to an explicit list without
 * python-worker-pin.cjs (and "!desktop/lib/python-worker-pin.cjs" stays as a second
 * guard), so a leftover pin in the source tree is inert (never shipped, never
 * deleted, never overwritten).
 */

import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path, { join } from 'node:path'

const require = createRequire(import.meta.url)

export const PIN_IN_ASAR = 'desktop/lib/python-worker-pin.cjs'
export const PIN_KEY = 'jarvisPythonWorker'

const OUT_NAME = /^release(-[A-Za-z0-9][A-Za-z0-9._-]*)?$/
const OUT_FORMS = 'release, release-<suffix> (letters, digits, dot, dash, underscore; max 64 chars; no trailing dot), or an absolute path outside the repository'

const isLocalOutName = (n) => n.length <= 64 && OUT_NAME.test(n) && !/[. ]$/.test(n) && !n.includes('..')

/** realpath of the nearest existing ancestor, with the not-yet-existing tail re-appended. */
function realish(p, abs) {
  const tail = []
  let cur = abs
  for (;;) {
    try { return p.join(realpathSync(cur), ...tail.reverse()) } catch (e) {
      if (e.code !== 'ENOENT') throw e // permission errors and link loops must fail closed
      // A dangling link is an existing redirect, not a missing path segment.
      let st
      try { st = lstatSync(cur) } catch (statError) {
        if (statError.code !== 'ENOENT') throw statError
      }
      if (st?.isSymbolicLink()) throw new Error(`cannot resolve output symlink: ${cur}`)
    }
    const up = p.dirname(cur)
    if (up === cur) return abs
    tail.push(p.basename(cur))
    cur = up
  }
}

const outside = (rel, p) => rel !== '' && (rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel))

/**
 * JARVIS_PACK_OUT. Unset or "" gives "release". Allowed:
 *  - "release" or "release-<suffix>" (one segment), returned as the relative name; the repo
 *    .gitignore covers exactly these (release/ and /release-*\/);
 *  - an absolute path outside the repository, returned normalized (path.resolve);
 *  - an absolute path inside the repository only when it is exactly <repo>/release or
 *    <repo>/release-<suffix> (returned as the relative name).
 * Everything else is refused: other relative values, the repo root, any ancestor of the repo
 * (symlinks resolved), the filesystem root, and any other folder inside the repo.
 * repoRoot and platform are injectable for tests; pack.mjs runs from the repo root.
 */
export function resolvePackOut(env = process.env, { repoRoot = process.cwd(), platform = process.platform } = {}) {
  const v = env.JARVIS_PACK_OUT ?? 'release'
  const value = v === '' ? 'release' : v
  const p = platform === 'win32' ? path.win32 : path.posix
  const refuse = (why) => { throw new Error(`JARVIS_PACK_OUT ${JSON.stringify(v)} refused (${why}); allowed: ${OUT_FORMS}`) }
  const local = !p.isAbsolute(value)
  if (local && !isLocalOutName(value)) refuse('not an allowed repository-local name')
  const repoAbs = p.resolve(repoRoot)
  const abs = local ? p.resolve(repoAbs, value) : p.resolve(value)
  if (p.parse(abs).root === abs) refuse('filesystem root')
  const norm = (x) => (platform === 'win32' ? x.toLowerCase() : x)
  const repo = realish(p, repoAbs)
  const cand = realish(p, abs)
  const rel = p.relative(norm(repo), norm(cand))
  if (rel === '') refuse('the repository root')
  const lexicalRel = p.relative(repoAbs, abs)
  const localName = isLocalOutName(lexicalRel)
  if (!outside(rel, p)) {
    if (!localName || norm(cand) !== norm(p.join(repo, lexicalRel))) refuse('symlink into the repository or not release or release-<suffix>')
    return lexicalRel
  }
  if (local || localName) refuse('repository-local output resolves outside the repository')
  if (!outside(p.relative(norm(cand), norm(repo)), p)) refuse('contains the repository')
  return abs
}

const HEX64 = /^[0-9a-f]{64}$/

/** The pin as carried in package.json: exactly the three fields, the protocol being the bridge's. */
export function pinMetadata(worker, expectedProtocol) {
  const pin = { manifestSha256: worker.manifestSha256, protocol: worker.protocol, pythonVersion: worker.pythonVersion }
  if (!HEX64.test(pin.manifestSha256) || typeof pin.pythonVersion !== 'string' || !pin.pythonVersion) throw new Error('refusing to carry a malformed worker pin')
  if (pin.protocol !== expectedProtocol) throw new Error(`worker pin protocol ${pin.protocol} is not the bridge's EXPECTED_PROTOCOL ${expectedProtocol}`)
  return pin
}

/** electron-builder extraMetadata: version always, the pin only when the worker is packed. */
export const buildExtraMetadata = (version, pin) => (pin ? { version, [PIN_KEY]: pin } : { version })

/** desktop/lib's own .cjs files, by name, never the generated pin. */
const defaultListLib = () =>
  readdirSync('desktop/lib', { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.cjs') && `desktop/lib/${d.name}` !== PIN_IN_ASAR)
    .map((d) => d.name)
    .sort()

/**
 * Returns a copy of the electron-builder config with the worker wiring: never a pin module;
 * with the flag on, the worker folder as an extra resource.
 * A "!" pattern does not reliably beat the "desktop/lib/*.cjs" glob in
 * electron-builder (a real pack shipped the source-tree pin despite it), so
 * that glob is expanded into an explicit list that leaves the pin out. The
 * exclusion stays as a second guard; checkAsarPin confirms the result.
 */
export function applyWorkerConfig(config, { enabled, workerOut, outDir, listLib = defaultListLib }) {
  const expand = (f) => (f === 'desktop/lib/*.cjs' ? listLib().filter((n) => `desktop/lib/${n}` !== PIN_IN_ASAR).map((n) => `desktop/lib/${n}`) : [f])
  const next = { ...config, files: [...(config.files ?? []).flatMap(expand), `!${PIN_IN_ASAR}`] }
  if (outDir && outDir !== 'release') next.directories = { ...config.directories, output: outDir }
  if (!enabled) return next
  next.extraResources = [...(config.extraResources ?? []), { from: workerOut, to: 'python-worker' }]
  return next
}

/** Printed (not thrown) when a pin from an older build sits in the source tree. */
export const LEFTOVER_PIN_NOTICE = `note: desktop/lib/python-worker-pin.cjs exists in the source tree. It is inert: it is excluded from the package (the pin travels in package.json, never as a module). It is not deleted.`

const defaultAsarList = (asarPath) => require('@electron/asar').listPackage(asarPath).map((p) => p.replace(/\\/g, '/').replace(/^\//, ''))

const defaultAsarPackageJson = (asarPath) => JSON.parse(require('@electron/asar').extractFile(asarPath, 'package.json').toString('utf8'))

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Checks app.asar: no pin module in either mode; package.json's jarvisPythonWorker deep-equals
 * the pin when the worker is packed and is absent otherwise.
 */
export function checkAsarPin({ asarPath, pin, exists = existsSync, list = defaultAsarList, readPackageJson = defaultAsarPackageJson }) {
  if (!exists(asarPath)) {
    if (pin) throw new Error(`${asarPath} not found: cannot confirm the pin was packed`)
    return 'no asar to check'
  }
  if (list(asarPath).includes(PIN_IN_ASAR)) throw new Error(`${PIN_IN_ASAR} is inside ${asarPath}: no pin module may ship`)
  const meta = readPackageJson(asarPath)
  if (!pin) {
    if (meta && PIN_KEY in meta) throw new Error(`${asarPath} package.json carries ${PIN_KEY} but the Python worker is not being packed`)
    return 'no pin in asar'
  }
  const got = meta?.[PIN_KEY]
  const want = { manifestSha256: pin.manifestSha256, protocol: pin.protocol, pythonVersion: pin.pythonVersion }
  if (!sameJson(got, want)) throw new Error(`${asarPath} package.json ${PIN_KEY} is not the pin of this build`)
  return 'pin in package.json matches'
}

/**
 * The electron-builder afterPack hook: the existing hook first, then (flag on)
 * the worker is verified against the pin and the bridge's EXPECTED_PROTOCOL.
 * A throw here aborts the build before any target (NSIS installer) is made.
 */
export function makeAfterPack({ baseHook, enabled, pin, expectedProtocol, verifyWorker, checkAsar = checkAsarPin, log = console.log }) {
  return async function afterPack(context) {
    await baseHook(context)
    const resources = join(context.appOutDir, 'resources')
    if (enabled) {
      const check = verifyWorker({ root: join(resources, 'python-worker'), resourcesPath: resources, pin, expectedProtocol })
      if (!check.ok) throw new Error(`packaged python worker failed verification before any target was built: ${check.reason}`)
      log(`python worker verified in ${context.appOutDir} (afterPack, protocol ${expectedProtocol})`)
    }
    log(`python worker pin: ${checkAsar({ asarPath: join(resources, 'app.asar'), pin: enabled ? pin : null })}`)
  }
}
