import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import up from './lib/updater.cjs'

const quiet = { info() {}, warn() {}, error() {} }
const COMMIT = 'a'.repeat(40)

function keypair(id = 'k1') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { id, privateKey, pub: { [id]: publicKey.export({ format: 'jwk' }).x } }
}

function envelope(k, manifest) {
  const payload = Buffer.from(JSON.stringify(manifest))
  return JSON.stringify({ keyId: k.id, payload: payload.toString('base64'), sig: sign(null, payload, k.privateKey).toString('base64') })
}

function release(bytes, over = {}) {
  return {
    product: 'jarvis-automotive',
    channel: 'stable',
    version: '0.1.5',
    commit: COMMIT,
    file: 'JARVIS-Automotive-Setup-0.1.5.exe',
    size: bytes.length,
    sha512: createHash('sha512').update(bytes).digest('base64'),
    releasedAt: '2026-10-28T12:00:00.000Z',
    ...over,
  }
}

/** A feed: path -> body (string/Buffer), status number, or a thrown error. */
function feed(routes) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    const r = routes[new URL(url).pathname]
    if (r instanceof Error) throw r
    if (typeof r === 'number') return new Response('', { status: r })
    if (r === undefined) return new Response('', { status: 404 })
    if (!Buffer.isBuffer(r)) return new Response(r)
    // In network-sized chunks, as a real download arrives.
    let at = 0
    const body = new ReadableStream({
      pull(c) {
        if (at >= r.length) return c.close()
        c.enqueue(new Uint8Array(r.subarray(at, (at += 64 * 1024))))
      },
    })
    return new Response(body)
  }
  return { fetchImpl, calls }
}

function make(o) {
  const spawned = []
  const states = []
  const u = up.createUpdater({
    current: '0.1.4',
    channel: 'stable',
    feed: 'https://updates.example.test/jarvis/stable',
    cacheDir: mkdtempSync(path.join(tmpdir(), 'jarvis-upd-')),
    log: quiet,
    spawnImpl: (file, args) => {
      spawned.push({ file, args })
      const child = Object.assign(new EventEmitter(), { unref() {} })
      setImmediate(() => child.emit('spawn'))
      return child
    },
    onState: (s) => states.push(s.status),
    ...o,
  })
  return { u, spawned, states }
}

test('versions compare numerically, and only strictly newer counts', () => {
  assert.equal(up.isNewer('0.1.10', '0.1.9'), true)
  assert.equal(up.isNewer('1.0.0', '0.99.99'), true)
  assert.equal(up.isNewer('0.1.4', '0.1.4'), false)
  assert.equal(up.isNewer('0.1.3', '0.1.4'), false)
  assert.equal(up.isNewer('0.1.5-beta', '0.1.4'), false)
  assert.equal(up.isNewer('v0.1.5', '0.1.4'), false)
})

test('the feed must be HTTPS, or plain HTTP on this machine only', () => {
  assert.equal(up.feedBase('https://updates.example.com/a/stable'), 'https://updates.example.com/a/stable/')
  assert.equal(up.feedBase('http://127.0.0.1:8799/test/'), 'http://127.0.0.1:8799/test/')
  for (const bad of ['http://updates.example.com/', 'https://u:p@example.com/', 'https://example.com/?t=1', 'file:///C:/feed/', 'ftp://x/', 'nonsense', '']) {
    assert.equal(up.feedBase(bad), '', bad)
  }
})

test('a manifest is believed only when a trusted key signed exactly it', () => {
  const k = keypair()
  const keys = up.loadKeys(k.pub)
  const m = release(Buffer.from('installer'))
  assert.equal(up.verifyEnvelope(envelope(k, m), keys, { channel: 'stable' }).manifest.version, '0.1.5')

  const stranger = keypair('k1')
  assert.match(up.verifyEnvelope(envelope(stranger, m), keys, { channel: 'stable' }).error, /signature is not valid/)
  assert.match(up.verifyEnvelope(envelope(keypair('other'), m), keys, { channel: 'stable' }).error, /unknown key/)

  const env = JSON.parse(envelope(k, m))
  env.payload = Buffer.from(JSON.stringify({ ...m, version: '9.9.9' })).toString('base64')
  assert.match(up.verifyEnvelope(JSON.stringify(env), keys, { channel: 'stable' }).error, /signature is not valid/)

  assert.match(up.verifyEnvelope('<html>', keys, { channel: 'stable' }).error, /not JSON/)
  assert.match(up.verifyEnvelope(envelope(k, { ...m, channel: 'test' }), keys, { channel: 'stable' }).error, /test channel/)
  assert.match(up.verifyEnvelope(envelope(k, { ...m, product: 'other' }), keys, { channel: 'stable' }).error, /different product/)
  for (const file of ['../evil.exe', 'a/b.exe', 'C:\\x.exe', 'setup.msi', '.exe']) {
    assert.match(up.verifyEnvelope(envelope(k, { ...m, file }), keys, { channel: 'stable' }).error, /installer name/, file)
  }
  assert.match(up.verifyEnvelope(envelope(k, { ...m, sha512: 'abc' }), keys, { channel: 'stable' }).error, /checksum/)
  assert.match(up.verifyEnvelope(envelope(k, { ...m, size: -1 }), keys, { channel: 'stable' }).error, /size/)
  assert.match(up.verifyEnvelope(envelope(k, { ...m, commit: 'main' }), keys, { channel: 'stable' }).error, /commit/)
})

test('without a feed, a key or a version the updater is off and says why', async () => {
  const k = keypair()
  assert.match(make({ keys: k.pub, feed: '' }).u.state().error, /no update feed/)
  assert.match(make({ keys: {} }).u.state().error, /signing key/)
  assert.match(make({ keys: k.pub, current: '0.0.0-dev' }).u.state().error, /release version/)
  const off = make({ keys: {}, fetchImpl: () => assert.fail('must not fetch') })
  assert.equal((await off.u.check()).status, 'disabled')
})

test('a newer signed release is downloaded, verified, and installed only when safe', async () => {
  const k = keypair()
  const bytes = Buffer.alloc(3 * 1024 * 1024, 7)
  const m = release(bytes)
  const { fetchImpl, calls } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u, spawned, states } = make({ keys: k.pub, fetchImpl })

  const s = await u.check()
  assert.equal(s.status, 'ready')
  assert.equal(s.available.version, '0.1.5')
  assert.deepEqual(states.slice(0, 2), ['checking', 'downloading'])
  assert.ok(states.filter((x) => x === 'downloading').length > 2, 'progress is reported while downloading')
  assert.equal(calls[1], `https://updates.example.test/jarvis/stable/${m.file}`)

  u.setUnsaved(['Technician notes not saved'])
  assert.equal(await u.install({ relaunch: true }), false, 'a restart waits for unsaved work')
  assert.equal(spawned.length, 0)

  u.setUnsaved([])
  assert.equal(await u.install({ relaunch: true }), true)
  assert.deepEqual(spawned[0].args, ['/S', '--updated', '--force-run'])
  assert.ok(spawned[0].file.endsWith(m.file))
  assert.equal(u.state().status, 'installing')
})

test('quitting installs even with unsaved work (the mechanic chose to close), without relaunching', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer bytes')
  const m = release(bytes)
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u, spawned } = make({ keys: k.pub, fetchImpl })
  await u.check()
  u.setUnsaved(['A message typed and not sent'])
  assert.equal(await u.install({ relaunch: false }), true)
  assert.deepEqual(spawned[0].args, ['/S', '--updated'])
})

test('an installer that does not match the signed checksum is discarded, never run', async () => {
  const k = keypair()
  const m = release(Buffer.from('the real installer'))
  const evil = Buffer.from('the real installeR')
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: evil })
  const { u, spawned } = make({ keys: k.pub, fetchImpl })
  const s = await u.check()
  assert.equal(s.status, 'error')
  assert.match(s.error, /does not match the signed checksum/)
  assert.equal(await u.install({ relaunch: false }), false)
  assert.equal(spawned.length, 0)
})

test('an installer larger than signed is cut off', async () => {
  const k = keypair()
  const m = release(Buffer.from('small'))
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: Buffer.alloc(10_000) })
  const s = await make({ keys: k.pub, fetchImpl }).u.check()
  assert.match(s.error, /larger than the signed manifest/)
})

test('an installer changed on disk after verification is not run', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer')
  const m = release(bytes)
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-upd-'))
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u, spawned } = make({ keys: k.pub, fetchImpl, cacheDir: dir })
  await u.check()
  writeFileSync(path.join(dir, m.file), 'swapped')
  assert.equal(await u.install({ relaunch: false }), false)
  assert.equal(spawned.length, 0)
  assert.match(u.state().error, /changed on disk/)
})

test('same or older versions, other channels and forged manifests are ignored', async () => {
  const k = keypair()
  const bytes = Buffer.from('x')
  for (const [over, status] of [
    [{ version: '0.1.4' }, 'current'],
    [{ version: '0.1.3' }, 'current'],
    [{ channel: 'test' }, 'error'],
  ]) {
    const { fetchImpl, calls } = feed({ '/jarvis/stable/latest.json': envelope(k, release(bytes, over)) })
    assert.equal((await make({ keys: k.pub, fetchImpl }).u.check()).status, status, JSON.stringify(over))
    assert.equal(calls.length, 1, 'no installer fetched')
  }
  const forged = feed({ '/jarvis/stable/latest.json': envelope(keypair(), release(bytes)) })
  assert.match((await make({ keys: k.pub, fetchImpl: forged.fetchImpl }).u.check()).error, /signature/)
})

test('an unreachable or failing server leaves JARVIS as it is, and a retry works', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer')
  const m = release(bytes)
  const routes = { '/jarvis/stable/latest.json': new TypeError('fetch failed') }
  const { fetchImpl } = feed(routes)
  const { u } = make({ keys: k.pub, fetchImpl })
  const s = await u.check()
  assert.equal(s.status, 'error')
  assert.match(s.error, /fetch failed/)

  routes['/jarvis/stable/latest.json'] = 503
  assert.match((await u.check()).error, /answered 503/)

  routes['/jarvis/stable/latest.json'] = envelope(k, m)
  routes[`/jarvis/stable/${m.file}`] = 500
  assert.match((await u.check()).error, /download failed \(500\)/)

  routes[`/jarvis/stable/${m.file}`] = bytes
  assert.equal((await u.check()).status, 'ready')
})

test('no feed yet (404) is simply up to date', async () => {
  const k = keypair()
  const { fetchImpl } = feed({})
  assert.equal((await make({ keys: k.pub, fetchImpl }).u.check()).status, 'current')
})

test('a verified download from an earlier session is reused, and stale ones are pruned', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer')
  const m = release(bytes)
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-upd-'))
  writeFileSync(path.join(dir, m.file), bytes)
  writeFileSync(path.join(dir, 'JARVIS-Automotive-Setup-0.1.2.exe'), 'old')
  writeFileSync(path.join(dir, 'notes.txt'), 'not ours to delete')
  const { fetchImpl, calls } = feed({ '/jarvis/stable/latest.json': envelope(k, m) })
  assert.equal((await make({ keys: k.pub, fetchImpl, cacheDir: dir }).u.check()).status, 'ready')
  assert.equal(calls.length, 1, 'not downloaded again')
  assert.equal(existsSync(path.join(dir, 'JARVIS-Automotive-Setup-0.1.2.exe')), false)
  assert.equal(existsSync(path.join(dir, 'notes.txt')), true)
})

test('sign-release writes a manifest the app accepts, and refuses an unpublished key', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-sign-'))
  const k = keypair('release-test')
  const installer = path.join(dir, 'JARVIS-Automotive-Setup-0.1.9.exe')
  writeFileSync(installer, Buffer.alloc(4096, 3))
  const keys = path.join(dir, 'keys.json')
  writeFileSync(keys, JSON.stringify(k.pub))
  const out = path.join(dir, 'latest.json')
  const pem = k.privateKey.export({ format: 'pem', type: 'pkcs8' })
  const run = (keysFile) =>
    execFileSync(process.execPath, [
      'desktop/scripts/sign-release.mjs', `--installer=${installer}`, '--version=0.1.9', '--channel=stable',
      `--commit=${COMMIT}`, '--key-id=release-test', `--keys=${keysFile}`, `--out=${out}`,
    ], { env: { ...process.env, JARVIS_UPDATE_SIGNING_KEY: pem }, stdio: 'pipe' })
  run(keys)
  const v = up.verifyEnvelope(readFileSync(out, 'utf8'), up.loadKeys(k.pub), { channel: 'stable' })
  assert.equal(v.manifest.version, '0.1.9')
  assert.equal(v.manifest.size, 4096)

  const otherKeys = path.join(dir, 'other.json')
  writeFileSync(otherKeys, JSON.stringify(keypair('release-test').pub))
  assert.throws(() => run(otherKeys), /not release-test/)
})

test('a stable build cannot be stamped from uncommitted code; a test build is marked', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'jarvis-stamp-'))
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' })
  git('init', '-q')
  mkdirSync(path.join(repo, 'desktop'))
  writeFileSync(path.join(repo, 'desktop', 'update-keys.json'), JSON.stringify(keypair('release-x').pub))
  writeFileSync(path.join(repo, '.gitignore'), 'desktop/build-info.json\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base')
  const stamp = path.resolve('desktop/scripts/stamp-build.mjs')
  const run = (env) =>
    execFileSync(process.execPath, [stamp], { cwd: repo, env: { ...process.env, JARVIS_UPDATE_FEED: 'https://u.example/', ...env }, stdio: 'pipe' })
  const info = () => JSON.parse(readFileSync(path.join(repo, 'desktop', 'build-info.json'), 'utf8'))

  run({ JARVIS_UPDATE_CHANNEL: 'stable' })
  assert.equal(info().channel, 'stable')
  assert.equal(info().dirty, false)
  assert.equal(info().name, 'JARVIS')

  writeFileSync(path.join(repo, 'wip.ts'), 'uncommitted')
  assert.throws(() => run({ JARVIS_UPDATE_CHANNEL: 'stable' }), /uncommitted changes/)
  run({ JARVIS_UPDATE_CHANNEL: 'test' })
  assert.equal(info().dirty, true)
  assert.equal(info().name, 'JARVIS Update Test')

  run({})
  assert.equal(info().channel, '', 'a plain local pack has no updater')
  assert.deepEqual(info().keys, {})
})

test('an oversized manifest is cut off while it streams, not after', async () => {
  const k = keypair()
  let pulled = 0
  const fetchImpl = async () =>
    new Response(
      new ReadableStream({
        pull(c) {
          pulled++
          c.enqueue(new Uint8Array(16 * 1024))
        },
      }),
    )
  const s = await make({ keys: k.pub, fetchImpl }).u.check()
  assert.match(s.error, /manifest is too large/)
  assert.ok(pulled < 10, `read ${pulled} chunks of an endless body`)
})

test('a disk error while writing the download is reported, not hung', async () => {
  const k = keypair()
  const bytes = Buffer.alloc(200_000, 1)
  const m = release(bytes)
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-upd-'))
  mkdirSync(path.join(dir, `${m.file}.partial`)) // the write target cannot be opened as a file
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u } = make({ keys: k.pub, fetchImpl, cacheDir: dir })
  const s = await u.check()
  assert.equal(s.status, 'error')
  assert.match(s.error, /EISDIR|directory/i)
})

test('an installer that fails to start is not reported as started, and can be retried', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer')
  const m = release(bytes)
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  let fail = true
  const { u } = make({
    keys: k.pub,
    fetchImpl,
    spawnImpl: () => {
      const child = Object.assign(new EventEmitter(), { unref() {} })
      setImmediate(() => (fail ? child.emit('error', new Error('EACCES')) : child.emit('spawn')))
      return child
    },
  })
  await u.check()
  assert.equal(await u.install({ relaunch: true }), false)
  assert.equal(u.state().status, 'ready')
  assert.match(u.state().error, /could not be started: EACCES/)
  fail = false
  assert.equal(await u.install({ relaunch: true }), true)
})

test('two install requests at once start one installer', async () => {
  const k = keypair()
  const bytes = Buffer.from('installer')
  const m = release(bytes)
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u, spawned } = make({ keys: k.pub, fetchImpl })
  await u.check()
  const [a, b] = await Promise.all([u.install({ relaunch: true }), u.install({ relaunch: false })])
  assert.deepEqual([a, b].sort(), [false, true])
  assert.equal(spawned.length, 1)
})

test('work that becomes unsaved during the final hash stops the restart', async () => {
  const k = keypair()
  const bytes = Buffer.alloc(2 * 1024 * 1024, 5)
  const m = release(bytes)
  const { fetchImpl } = feed({ '/jarvis/stable/latest.json': envelope(k, m), [`/jarvis/stable/${m.file}`]: bytes })
  const { u, spawned } = make({ keys: k.pub, fetchImpl })
  await u.check()
  const pending = u.install({ relaunch: true })
  u.setUnsaved(['A finding not added'])
  assert.equal(await pending, false)
  assert.equal(spawned.length, 0)
  assert.equal(u.state().status, 'ready')
})

test('a fix published after a download replaces it before it is installed', async () => {
  const k = keypair()
  const bad = Buffer.from('bad release')
  const fix = Buffer.from('the fix')
  const m5 = release(bad)
  const m6 = release(fix, { version: '0.1.6', file: 'JARVIS-Automotive-Setup-0.1.6.exe' })
  const routes = { '/jarvis/stable/latest.json': envelope(k, m5), [`/jarvis/stable/${m5.file}`]: bad, [`/jarvis/stable/${m6.file}`]: fix }
  const { fetchImpl } = feed(routes)
  const { u, spawned } = make({ keys: k.pub, fetchImpl })
  assert.equal((await u.check()).available.version, '0.1.5')

  routes['/jarvis/stable/latest.json'] = 503
  const kept = await u.check()
  assert.equal(kept.status, 'ready', 'a failed re-check keeps the pending update')
  assert.equal(kept.available.version, '0.1.5')

  routes['/jarvis/stable/latest.json'] = envelope(k, m6)
  const s = await u.check()
  assert.equal(s.status, 'ready')
  assert.equal(s.available.version, '0.1.6')
  assert.equal(await u.install({ relaunch: false }), true)
  assert.ok(spawned[0].file.endsWith(m6.file))
})
