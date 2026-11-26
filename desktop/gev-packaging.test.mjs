import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel) => readFileSync(join(root, rel), 'utf8')

test('electron-builder.yml itself ships nothing of the globe: the build is added only by pack.mjs behind JARVIS_PACK_GEV=1', () => {
  const yml = read('electron-builder.yml')
  for (const bad of ['gods-eye', 'gev', 'cesium', '/home/ghost', '4173']) assert.ok(!yml.toLowerCase().includes(bad), bad)
  assert.ok(yml.includes('desktop/lib/*.cjs'), 'the globe modules ship through the existing glob')
  const pack = read('desktop/scripts/pack.mjs')
  assert.match(pack, /JARVIS_PACK_GEV === '1'/)
  assert.match(pack, /to: 'gev'/)
  assert.equal(pack.split('process.env.JARVIS_PACK_GEV').length, 2, 'flag is read in one place')
  assert.match(pack, /never the installer/)
})

test('no dependency and no import of the globe\'s code in JARVIS sources', () => {
  const pkg = read('package.json')
  assert.ok(!/cesium|gods-eye|gods_eye/i.test(pkg))
  const walk = (dir) =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f)
      if (f === 'node_modules' || f === 'dist' || f.startsWith('.')) return []
      return statSync(p).isDirectory() ? walk(p) : /\.(?:ts|tsx|cjs|mjs|js)$/.test(f) && !/\.test\./.test(f) ? [p] : []
    })
  for (const f of [...walk(join(root, 'src')), ...walk(join(root, 'desktop'))].filter((p) => !p.includes('/build/') && !p.includes('voice-build'))) {
    assert.ok(!/(?:from|require\()\s*['"][^'"]*(?:cesium|gods-eye)/i.test(readFileSync(f, 'utf8')), f)
  }
})

test('the main-process globe files hold no install path, key handling or .env access', () => {
  const files = readdirSync(join(root, 'desktop/lib')).filter((f) => /^gev.*\.cjs$/.test(f))
  assert.ok(files.length >= 8)
  for (const f of files) {
    const text = read(`desktop/lib/${f}`).replace("credentials: 'omit'", '')
    assert.ok(!/\/home\/|gods-eye-view-install|gev-ctl/.test(text), f)
    assert.ok(!/['"/]\.env\b|dotenv|api_?key|password|credential|keytar|safeStorage/i.test(text), f)
    // The per-launch server secret may only be handled in the modules that start, relay to or run the data server.
    if (!['gev-server.cjs', 'gev-server-entry.cjs', 'gev-protocol.cjs'].includes(f)) assert.ok(!/secret/i.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), `${f}: no secret handling`)
    assert.ok(!/child_process|\bspawn|(?<![.\w])exec(?:File|Sync)?\(|wsl\.exe/.test(text), `${f}: only the utility process, never a shell or a child_process`)
    // The one place the main process talks to the data server is the protocol relay.
    if (f !== 'gev-protocol.cjs') assert.ok(!/\bnet\.fetch\b|\bfetch\(|fetchImpl/.test(text.replace(/\/\*[\s\S]*?\*\//g, '')) || f === 'gev.cjs', f)
  }
})

test('the no-GEV package check script exists and names what it rejects', () => {
  const s = read('desktop/scripts/check-package-no-gev.mjs')
  for (const bad of ['gods-eye', 'cesium', '4173']) assert.ok(s.includes(bad), bad)
})

test('new GEV source files contain no personal home paths', () => {
  const dirs = ['desktop/lib', 'desktop/scripts', 'src/lib/gev', 'src/ui', 'src']
  const files = dirs.flatMap((dir) => readdirSync(join(root, dir)).filter((name) => (dir === 'src/lib/gev' || /^(?:gev[^/]*|GlobeArea\.tsx)$/.test(name))).map((name) => join(root, dir, name))).filter((p) => statSync(p).isFile())
  assert.ok(files.length >= 10)
  for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes('/home/'), file)
})

test('the vendored source never ships: no vendor path in electron-builder.yml, and the packed globe is the built output only', () => {
  assert.ok(!/vendor/i.test(read('electron-builder.yml')), 'electron-builder.yml names no vendor folder')
  const pack = read('desktop/scripts/pack.mjs')
  assert.ok(!/vendor\/gods-eye-view/.test(pack), 'pack.mjs reads the built output, not the vendored source')
  assert.match(read('desktop/scripts/bundle-gev.mjs'), /removeRestricted\(work\)/)
})
