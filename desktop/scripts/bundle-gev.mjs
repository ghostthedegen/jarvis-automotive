/**
 * Builds JARVIS's built-in God's Eye: the globe client and the data server, from
 * a pinned, read-only checkout of God's Eye View (MIT).
 *
 *   [JARVIS_GEV_SRC=<checkout>] [JARVIS_GEV_OUT=desktop/gev-build] node desktop/scripts/bundle-gev.mjs
 * Without JARVIS_GEV_SRC the vendored copy in vendor/gods-eye-view/ is built (see its JARVIS-VENDOR.md).
 *
 * Nothing is written into the checkout and no key is read: the checkout is
 * copied (no node_modules content copied, no .env*) to a scratch folder and built
 * there with a scrubbed environment. Output layout (the server tree keeps God's
 * Eye's own layout so its relative reads keep working):
 *   client/      the Vite build (served as app://gev)
 *   harness/ server/ build/ src/ config/ public/ node_modules/   the data server
 *   places/cities.json   offline place search (CC0)
 *   notices/  manifest.json  build-info.json
 * An existing output folder is never overwritten.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, rmSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { EXCLUDED, applyPatches } from './vendor-gev.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const PIN_FILE = join(REPO, 'desktop/gev/PIN.json')
const VENDOR_DIR = join(REPO, 'vendor/gods-eye-view')
const STUB_DIR = join(REPO, 'desktop/gev/vendor-stubs')
const FORBIDDEN = [/AIza[0-9A-Za-z_-]{20,}/, /pk\.eyJ[0-9A-Za-z_-]{20,}/, /CESIUM_ION_TOKEN=\S/]
const SKIP = (name) => name === 'node_modules' || name === '.git' || name.startsWith('.env') || name.startsWith('.gev-') || name === 'JARVIS-VENDOR.md'

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const sha256File = (f) => sha256(readFileSync(f))

export function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, base, out)
    else if (e.isFile()) out.push(relative(base, p).split(sep).join('/'))
  }
  return out.sort()
}

/** sha256 over the sorted "path hash" lines of the source folders the build reads. */
export function treeFingerprint(root) {
  const h = createHash('sha256')
  const scan = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP(entry.name)) continue
      const file = join(dir, entry.name)
      if (entry.isDirectory()) scan(file)
      else if (entry.isFile()) h.update(`${relative(root, file).split(sep).join('/')} ${sha256File(file)}\n`)
      else throw new Error('source contains a non-regular build input')
    }
  }
  scan(root)
  return h.digest('hex')
}

export function readPin(file = PIN_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * Checks the source against PIN.json and says which pinned input it is, from the fingerprint that matched (never
 * from its path): 'vendor' (the vendored, patched subset) or 'upstream-checkout' (the whole upstream checkout).
 */
export function verifyPin(src, pin = readPin()) {
  const lock = sha256File(join(src, 'package-lock.json'))
  if (lock !== pin.packageLockSha256) throw new Error(`package-lock.json does not match PIN.json (${lock})`)
  const tree = treeFingerprint(src)
  const source = tree === pin.vendorTreeSha256 ? 'vendor' : tree === pin.sourceTreeSha256 ? 'upstream-checkout' : null
  if (!source) throw new Error(`source tree does not match PIN.json (${tree})`)
  return { ...pin, source, inputTreeSha256: tree }
}

/**
 * What build-info.json says about where a build came from. Vendored and upstream-checkout builds get the same
 * exclusions and patches, but their outputs are not claimed to be byte-identical: this record differs between them,
 * and the toolchain is whatever this machine has and is not pinned. Only the Node version is recorded (npm, Vite and
 * esbuild versions are not).
 */
export function provenance(verified, { removed, patched, nodeVersion = process.version }) {
  return {
    commit: verified.commit,
    source: verified.source,
    inputTreeSha256: verified.inputTreeSha256,
    packageLockSha256: verified.packageLockSha256,
    removedRestricted: removed,
    patched,
    toolchain: { node: nodeVersion },
    reproducibility: 'same exclusions and patches for vendor and upstream-checkout inputs; output not claimed byte-identical across inputs or toolchains',
  }
}

export function copySource(src, dest, install = execFileSync) {
  cpSync(src, dest, { recursive: true, filter: (from) => !SKIP(from.split(sep).pop()) || from === src })
  // Always install from the lockfile; source node_modules is unverified and must never enter the build.
  // Install scripts are not run and the environment carries no key or token.
  install('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dest, env: { PATH: process.env.PATH ?? '', HOME: dest, npm_config_cache: join(dest, '.npm-cache') }, stdio: 'inherit' })
}

/** The scratch copy never holds restricted data, even when the source is a full upstream checkout. Returns what was removed. */
export function removeRestricted(work) {
  const removed = []
  for (const [rel] of EXCLUDED) {
    if (!existsSync(join(work, rel))) continue
    rmSync(join(work, rel), { recursive: true, force: true })
    removed.push(rel)
  }
  return removed
}

const CLIENT_CONFIG = `import { createBrowserViteConfig } from './build/vite.js'
import { jarvisVendorStubs } from './jarvis-stubs/plugin.mjs'
// One JARVIS plugin (stand-ins for modules that are not vendored), no keys: the client is built the same for everyone.
export default createBrowserViteConfig({ plugins: [jarvisVendorStubs()], photonUrl: 'off', googleApiKey: undefined, cesiumToken: undefined, mapillaryToken: undefined, command: 'build' })
`

function buildClient(scratch, outDir) {
  writeFileSync(join(scratch, 'vite.jarvis.config.mjs'), CLIENT_CONFIG)
  cpSync(STUB_DIR, join(scratch, 'jarvis-stubs'), { recursive: true })
  // A scrubbed environment: no key, token or proxy setting can reach the build.
  const env = { PATH: process.env.PATH ?? '', HOME: scratch, NODE_ENV: 'production' }
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '-c', 'vite.jarvis.config.mjs', '--outDir', outDir, '--emptyOutDir'], {
    cwd: scratch, env, stdio: 'inherit', maxBuffer: 1 << 28,
  })
}

// God's Eye builds the base address of its scene-asset directory from `GEV_APP_BASE_URL` (its own hook for
// panels that embed it) and refuses anything but http(s); the page here lives at app://gev. The classic script
// below, listed before the module script, hands it an address nothing is served from (port 9, which the page's
// CSP does not allow it to reach either). The built files are edited, never God's Eye's source.
const BOOT_FILE = 'jarvis-boot.js'
const BOOT_SCRIPT = "globalThis.GEV_APP_BASE_URL = 'http://127.0.0.1:9/'\n"

export function addBootScript(clientDir) {
  const html = readFileSync(join(clientDir, 'index.html'), 'utf8')
  if (!/<head>/.test(html)) throw new Error('the built index.html has no <head> to add the boot script to')
  writeFileSync(join(clientDir, BOOT_FILE), BOOT_SCRIPT)
  writeFileSync(join(clientDir, 'index.html'), html.replace('<head>', `<head>\n  <script src="/${BOOT_FILE}"></script>`))
}

/** Every text file of the client is scanned: a key-shaped string stops the build. */
export function assertNoSecrets(dir) {
  for (const f of walk(dir)) {
    if (!/\.(js|mjs|css|html|json|map|txt|webmanifest)$/.test(f)) continue
    const text = readFileSync(join(dir, f), 'utf8')
    for (const re of FORBIDDEN) if (re.test(text)) throw new Error(`client output contains a key-shaped string (${re}) in ${f}`)
  }
}

async function serverInputs(scratch) {
  mkdirSync(join(scratch, 'harness'), { recursive: true })
  for (const f of readdirSync(join(HERE, '../gev/harness'))) copyFileSync(join(HERE, '../gev/harness', f), join(scratch, 'harness', f))
  const r = await build({
    entryPoints: [join(scratch, 'harness/main.mjs')], bundle: true, write: false, metafile: true, platform: 'node', format: 'esm',
    packages: 'external', logLevel: 'error', outdir: join(scratch, '.esb-out'), absWorkingDir: scratch,
  })
  const files = new Set()
  const packages = new Set(['pbf', 'ws'])
  for (const [file, meta] of Object.entries(r.metafile.inputs)) {
    files.add(file)
    for (const imp of meta.imports) {
      if (!imp.external || imp.path.startsWith('node:')) continue
      const parts = imp.path.split('/')
      const name = imp.path.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
      if (!/^(fs|path|http|https|os|crypto|url|zlib|net|dns|stream|events|util|buffer|child_process|worker_threads|tls|dgram|readline|perf_hooks|assert|module|process|timers|string_decoder|querystring|async_hooks|v8|vm|http2)$/.test(name)) packages.add(name)
    }
  }
  return { files: [...files].sort(), packages: [...packages].sort() }
}

function dependencyClosure(nm, roots) {
  const seen = new Set()
  const visit = (name) => {
    if (seen.has(name)) return
    const pj = join(nm, name, 'package.json')
    if (!existsSync(pj)) throw new Error(`dependency not installed in the checkout: ${name}`)
    seen.add(name)
    const j = JSON.parse(readFileSync(pj, 'utf8'))
    for (const d of Object.keys(j.dependencies ?? {})) visit(d)
  }
  roots.forEach(visit)
  return [...seen].sort()
}

function copyServerTree(scratch, out, { files, packages }) {
  const dataDirs = new Set(['config'])
  for (const f of files) {
    if (f.startsWith('harness/')) continue
    mkdirSync(dirname(join(out, f)), { recursive: true })
    copyFileSync(join(scratch, f), join(out, f))
    for (const m of readFileSync(join(scratch, f), 'utf8').matchAll(/local_data\/([a-z0-9_]+)\//g)) if (existsSync(join(scratch, `src/data/local_data/${m[1]}`))) dataDirs.add(`src/data/local_data/${m[1]}`)
  }
  mkdirSync(join(out, 'harness'), { recursive: true })
  for (const f of readdirSync(join(scratch, 'harness'))) copyFileSync(join(scratch, 'harness', f), join(out, 'harness', f))
  for (const d of dataDirs) cpSync(join(scratch, d), join(out, d), { recursive: true })
  mkdirSync(join(out, 'public'), { recursive: true })
  // Camera catalogs that are not vendored read as empty, so those packs list nothing (they are switched off anyway).
  writeFileSync(join(out, 'public/quebec-cameras.json'), '{"source":"not included in JARVIS","count":0,"cameras":[]}\n')
  for (const [rel] of EXCLUDED) if (rel.startsWith('config/') && !existsSync(join(out, rel))) writeFileSync(join(out, rel), '[]\n')
  writeFileSync(join(out, 'package.json'), '{ "private": true, "type": "module" }\n')
  const closure = dependencyClosure(join(scratch, 'node_modules'), packages)
  for (const p of closure) cpSync(join(scratch, 'node_modules', p), join(out, 'node_modules', p), { recursive: true })
  return { dataDirs: [...dataDirs].sort(), packages: closure }
}

function writeManifest(out, extra) {
  const files = walk(out).filter((f) => f !== 'manifest.json')
  const entries = Object.fromEntries(files.map((f) => [f, { size: statSync(join(out, f)).size, sha256: sha256File(join(out, f)) }]))
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({ version: 1, files: entries }, null, 1))
  writeFileSync(join(out, 'build-info.json'), JSON.stringify({ ...extra, fileCount: files.length }, null, 1))
  return files.length
}

export function resolveGevOut(env = process.env) {
  return resolve(REPO, env.JARVIS_GEV_OUT || 'desktop/gev-build')
}

export async function bundleGev({ src, out, scratchParent = tmpdir(), pin = readPin() } = {}) {
  src = resolve(src || VENDOR_DIR)
  out = resolve(out)
  if (existsSync(out)) throw new Error(`${out} already exists; pick a new JARVIS_GEV_OUT (builds are never overwritten)`)
  const canonical = (p) => {
    let parent = resolve(p)
    const tail = []
    while (!existsSync(parent)) { tail.unshift(parent.split(sep).pop()); parent = dirname(parent) }
    return resolve(realpathSync(parent), ...tail)
  }
  const root = canonical(src)
  const inside = (p) => { const target = canonical(p); return target === root || target.startsWith(root + sep) }
  if (inside(out) || inside(scratchParent)) throw new Error('the output and scratch parent must not be inside the checkout')
  const verified = verifyPin(src, pin)
  const scratch = mkdtempSync(join(scratchParent, 'jarvis-gev-build-'))
  const work = join(scratch, 'app')
  console.log(`scratch ${scratch}`)
  copySource(src, work)
  const removed = removeRestricted(work)
  const patched = applyPatches(work)
  const tmpOut = `${out}.partial`
  if (existsSync(tmpOut)) throw new Error(`${tmpOut} exists from an earlier attempt; pick a new JARVIS_GEV_OUT`)
  mkdirSync(tmpOut, { recursive: true })
  buildClient(work, join(tmpOut, 'client'))
  addBootScript(join(tmpOut, 'client'))
  assertNoSecrets(join(tmpOut, 'client'))
  const inputs = await serverInputs(work)
  const server = copyServerTree(work, tmpOut, inputs)
  mkdirSync(join(tmpOut, 'places'), { recursive: true })
  copyFileSync(join(work, 'src/data/local_data/wikidata_cities/cities.json'), join(tmpOut, 'places/cities.json'))
  mkdirSync(join(tmpOut, 'notices'), { recursive: true })
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'DATA_SOURCES.md']) copyFileSync(join(work, f), join(tmpOut, 'notices', f))
  const count = writeManifest(tmpOut, { ...provenance(verified, { removed, patched }), profile: 'personal', serverInputs: inputs.files.length, packages: server.packages, dataDirs: server.dataDirs })
  cpSync(tmpOut, out, { recursive: true })
  console.log(`gev built: ${out} (${count} files, ${inputs.files.length} server modules, scratch kept at ${scratch})`)
  return { out, scratch, files: count, ...server }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await bundleGev({ src: process.env.JARVIS_GEV_SRC || undefined, out: resolveGevOut() })
}
