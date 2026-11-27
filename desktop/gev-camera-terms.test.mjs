// Camera reuse-terms rules (owner, 2026-11-27): Austin and Caltrans (terms not stated) never load in a JARVIS build,
// and Statens vegvesen shows stills only until its licence explicitly allows embedding the live video.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FakeChild } from './gev-fakes.mjs'
import { PATCHES, applyPatchText } from './scripts/vendor-gev.mjs'

const require = createRequire(import.meta.url)
const { createGevServer, CCTV_OFF, CCTV_STILLS_ONLY } = require('./lib/gev-server.cjs')
const VENDOR = join(dirname(fileURLToPath(import.meta.url)), '../vendor/gods-eye-view')
const CCTV = join(VENDOR, 'server/providers/cctv')

/** Every camera setting inherited from the machine, marked for removal, so only the test's own values apply. */
const noInheritedCctv = () => Object.fromEntries(Object.keys(process.env).filter((k) => k.startsWith('CCTV_')).map((k) => [k, undefined]))

/** Runs fn with no inherited CCTV_* setting and these values set (undefined deletes), then restores the old ones. */
async function withEnv(own, fn) {
  const values = { ...noInheritedCctv(), ...own }
  const old = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]))
  const put = (v) => { for (const [k, x] of Object.entries(v)) { if (x === undefined) delete process.env[k]; else process.env[k] = x } }
  put(values)
  try { return await fn() } finally { put(old) }
}

test('the data server is started with Austin, Caltrans and Norway video off, even when the parent environment turns them on', async () => {
  assert.ok(CCTV_OFF.includes('AUSTIN') && CCTV_OFF.includes('CALTRANS'))
  assert.deepEqual(CCTV_STILLS_ONLY, { CCTV_VEGVESEN_VIDEO: '0' })
  const forks = []
  const server = createGevServer({
    fork: (...args) => { const c = new FakeChild({ reply: (ch) => { ch.emit('message', { type: 'versions', node: '24.15.0' }); ch.emit('message', { type: 'listening', port: 50124 }) } }); forks.push(args); return c },
    dir: '/build', userData: mkdtempSync(join(tmpdir(), 'jarvis-gev-terms-')), log: () => {}, startTimeoutMs: 200,
    env: { PATH: 'p', CCTV_AUSTIN_ENABLED: '1', CCTV_CALTRANS_ENABLED: '1', CCTV_VEGVESEN_VIDEO: '1' },
  })
  assert.equal((await server.start()).ok, true)
  const env = forks[0][2].env
  assert.equal(env.CCTV_AUSTIN_ENABLED, '0')
  assert.equal(env.CCTV_CALTRANS_ENABLED, '0')
  assert.equal(env.CCTV_VEGVESEN_VIDEO, '0')
  server.stop()
})

test('vendored camera catalog: Austin and Caltrans are not fetched unless explicitly opted in', async () => {
  const { createCctvCatalog } = await import(pathToFileURL(join(CCTV, 'catalog.js')).href)
  const hosts = async (env) => withEnv({ CCTV_VEGVESEN_HEIGHTS: '0', ...env }, async () => {
    const seen = []
    const realFetch = globalThis.fetch
    const realWarn = console.warn
    globalThis.fetch = async (url) => { seen.push(new URL(String(url)).host); throw new Error('offline test') }
    console.warn = () => {}
    try { await createCctvCatalog({ sourceRoot: VENDOR })() } finally { globalThis.fetch = realFetch; console.warn = realWarn }
    return new Set(seen)
  })
  const unset = await hosts({ CCTV_AUSTIN_ENABLED: undefined, CCTV_CALTRANS_ENABLED: undefined })
  assert.ok(unset.size > 0, 'other packs were still requested, so the stub saw the refresh')
  assert.ok(!unset.has('data.austintexas.gov'), 'Austin is not fetched by default')
  assert.ok(!unset.has('cwwp2.dot.ca.gov'), 'Caltrans is not fetched by default')
  const off = await hosts({ CCTV_AUSTIN_ENABLED: '0', CCTV_CALTRANS_ENABLED: '0' })
  assert.ok(!off.has('data.austintexas.gov') && !off.has('cwwp2.dot.ca.gov'))
  // The switch is the only gate: "1" (and only "1") brings them back, as the patch intends.
  const on = await hosts({ CCTV_AUSTIN_ENABLED: '1', CCTV_CALTRANS_ENABLED: '1' })
  assert.ok(on.has('data.austintexas.gov') && on.has('cwwp2.dot.ca.gov'))
  const yes = await hosts({ CCTV_AUSTIN_ENABLED: 'true', CCTV_CALTRANS_ENABLED: 'yes' })
  assert.ok(!yes.has('data.austintexas.gov') && !yes.has('cwwp2.dot.ca.gov'))
})

test('vendored Norway cameras are stills unless CCTV_VEGVESEN_VIDEO is exactly "1"', async () => {
  const { vegvesenCameraToSource } = await import(pathToFileURL(join(CCTV, 'sources.js')).href)
  const feature = {
    geometry: { coordinates: [10.75, 59.91] },
    properties: {
      cameraId: '3000001_1', stillImageUrl: 'https://kamera.atlas.vegvesen.no/api/images/3000001_1', description: 'Oslo test',
      videoServiceLevel: 1, videoEncodingStandard: 'hls', videoUrl: 'https://kamera.vegvesen.no/public/3000001_1/manifest.m3u8',
    },
  }
  for (const value of [undefined, '', '0', 'true']) {
    const cam = await withEnv({ CCTV_VEGVESEN_VIDEO: value }, () => vegvesenCameraToSource(feature))
    assert.equal(cam.feedType, 'image', `CCTV_VEGVESEN_VIDEO=${value}`)
    assert.equal(cam.url, 'https://kamera.atlas.vegvesen.no/api/images/3000001_1')
  }
  const video = await withEnv({ CCTV_VEGVESEN_VIDEO: '1' }, () => vegvesenCameraToSource(feature))
  assert.equal(video.feedType, 'hls', 'the fixture really advertises video, so the stills above are the switch at work')
})

test('the camera patches fail closed on upstream text', () => {
  const catalog = PATCHES.find((p) => p.file === 'server/providers/cctv/catalog.js')
  const sources = PATCHES.find((p) => p.file === 'server/providers/cctv/sources.js')
  const upstreamCatalog = "const LIVE_PACKS = [\n  { name: 'austin', enabled: () => true, load: loadAustinSourcesFromOpenData },\n  {\n    name: 'caltrans',\n    enabled: () => true,\n    load: loadCaltransSourcesFromOpenData,\n  },\n];\n"
  const done = applyPatchText(catalog, upstreamCatalog)
  assert.ok(done.includes("envOptIn('CCTV_AUSTIN_ENABLED')") && done.includes("envOptIn('CCTV_CALTRANS_ENABLED')") && !done.includes('() => true'))
  assert.equal(applyPatchText(catalog, done), done, 'idempotent')
  assert.throws(() => applyPatchText(catalog, upstreamCatalog.replace("name: 'caltrans'", "name: 'caltrans2'")), /anchor/)
  assert.throws(() => applyPatchText(catalog, upstreamCatalog + "  { name: 'austin', enabled: () => true, load: loadAustinSourcesFromOpenData },\n"), /exactly once/)
  const upstreamSources = "  const videoUrl =\n    String(process.env.CCTV_VEGVESEN_VIDEO || '1').trim() !== '0' &&\n    ok;\n"
  const s = applyPatchText(sources, upstreamSources)
  assert.ok(s.includes("CCTV_VEGVESEN_VIDEO || '').trim() === '1'"))
  assert.throws(() => applyPatchText(sources, 'const videoUrl = maybe;\n'), /anchor/)
})

test('JARVIS-VENDOR.md names every embedded base64 data URI in vendored code and claims no byte-identical output', () => {
  const note = readFileSync(join(VENDOR, 'JARVIS-VENDOR.md'), 'utf8')
  const found = []
  const scan = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) scan(p)
      else if (/\.(m?js|vue|css|html)$/.test(e.name) && /data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]{16,}/.test(readFileSync(p, 'utf8'))) found.push(relative(VENDOR, p).split(sep).join('/'))
    }
  }
  for (const top of ['src', 'server', 'build', 'public']) scan(join(VENDOR, top))
  assert.ok(found.length > 0, 'the known fixtures are found, so the scan works')
  for (const f of found) assert.ok(note.includes(f), `${f} holds a base64 data URI and must be named in JARVIS-VENDOR.md`)
  assert.ok(!/No base64 asset is embedded/.test(note))
  assert.ok(!/output is the same either way/.test(note))
  assert.match(note, /not claimed to be byte-identical/)
})
