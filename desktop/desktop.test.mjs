import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sec from './lib/security.cjs'
import cfg from './lib/config.cjs'
import bridge from './lib/bridge.cjs'

const trusted = sec.trustedOrigins('')
const withDev = sec.trustedOrigins('http://localhost:5173/')

test('the app scheme has a real origin, and only it is trusted by default', () => {
  assert.equal(sec.originOf('app://jarvis/index.html'), 'app://jarvis')
  assert.equal(sec.isTrusted('app://jarvis/assets/x.js', trusted), true)
  assert.equal(sec.isTrusted('app://evil/index.html', trusted), false)
  assert.equal(sec.isTrusted('http://localhost:5173/', trusted), false)
  assert.equal(sec.isTrusted('https://www.youtube.com/embed/x', trusted), false)
  assert.equal(sec.isTrusted('not a url', trusted), false)
  assert.equal(sec.isTrusted('file:///C:/Windows/win.ini', trusted), false)
})

test('a dev server is trusted only when the shell was started against it', () => {
  assert.equal(sec.isTrusted('http://localhost:5173/src/main.tsx', withDev), true)
  assert.equal(sec.isTrusted('http://localhost:5174/', withDev), false)
})

test('only plain web links leave the app', () => {
  assert.equal(sec.isSafeExternal('https://www.ebay.co.uk/sch/i.html?_nkw=turbo'), true)
  assert.equal(sec.isSafeExternal('http://example.com'), true)
  for (const bad of [
    'file:///C:/Windows/System32/calc.exe',
    'ms-settings:privacy',
    'search-ms:query=x',
    'javascript:alert(1)',
    'app://jarvis/index.html',
    'https://user:pass@example.com/',
    'not a url',
  ]) {
    assert.equal(sec.isSafeExternal(bad), false, bad)
  }
})

test('the interface gets the microphone, camera, clipboard and fullscreen — nothing else', () => {
  const page = 'app://jarvis/index.html'
  assert.equal(sec.allowPermission('media', page, trusted, ['audio']), true)
  assert.equal(sec.allowPermission('media', page, trusted, ['audio', 'video']), true)
  assert.equal(sec.allowPermission('clipboard-sanitized-write', page, trusted), true)
  assert.equal(sec.allowPermission('fullscreen', page, trusted), true)
  for (const p of ['geolocation', 'notifications', 'midi', 'hid', 'serial', 'usb', 'display-capture', 'openExternal']) {
    assert.equal(sec.allowPermission(p, page, trusted), false, p)
  }
})

test('a framed site cannot borrow the interface permissions', () => {
  assert.equal(sec.allowPermission('media', 'https://www.youtube.com/embed/x', trusted, ['audio']), false)
  assert.equal(sec.allowPermission('media', 'http://localhost:8787/page?u=x', trusted, ['audio']), false)
})

test('app scheme paths cannot climb out of the built interface', () => {
  const root = path.resolve('/srv/dist')
  assert.equal(sec.resolveAsset(root, '/'), path.join(root, 'index.html'))
  assert.equal(sec.resolveAsset(root, '/assets/app.js'), path.join(root, 'assets', 'app.js'))
  assert.equal(sec.resolveAsset(root, '/ort/ort-wasm-simd-threaded.jsep.wasm'), path.join(root, 'ort', 'ort-wasm-simd-threaded.jsep.wasm'))
  for (const bad of ['/../package.json', '/%2e%2e/package.json', '/assets/%2e%2e%2f%2e%2e%2fsecret', '/..%5c..%5csecret', '/a%00.js', '/%E0%A4%A']) {
    assert.equal(sec.resolveAsset(root, bad), null, bad)
  }
})

test('desktop config: defaults to the embedded backend on loopback, Claude API, no service address', () => {
  const c = cfg.loadConfig({ userData: '/nonexistent', resources: '/nonexistent', env: {} })
  assert.equal(c.file, null)
  assert.deepEqual(c.bridge, { mode: 'embedded', url: 'http://127.0.0.1:8787', distro: '', repo: '', node: '', writes: false })
  assert.deepEqual(c.ai, { provider: 'anthropic', baseUrl: '', model: '' })
  assert.equal(c.devServerUrl, '')
})

test('desktop config: the AI service must be https (or loopback), and holds nothing secret', () => {
  const ai = (a) => cfg.normalise({ ai: a }).ai
  assert.equal(ai({ baseUrl: 'https://ai.example.com/' }).baseUrl, 'https://ai.example.com')
  assert.equal(ai({ baseUrl: 'http://127.0.0.1:9000' }).baseUrl, 'http://127.0.0.1:9000')
  assert.equal(ai({ baseUrl: 'http://ai.example.com' }).baseUrl, '')
  assert.equal(ai({ baseUrl: 'https://u:p@ai.example.com' }).baseUrl, '')
  assert.equal(ai({ provider: 'claude-code' }).provider, 'anthropic', 'a Claude Code login is WSL mode only')
  assert.equal(ai({ provider: 'none' }).provider, 'none')
  assert.equal(ai({ model: 'claude-opus-5' }).model, 'claude-opus-5')
  assert.equal(ai({ model: 'gpt-5; rm' }).model, '')
  assert.equal('apiKey' in ai({ apiKey: 'sk-ant-x' }), false)
})

test('desktop config: user data overrides the bundled file, and bad values fall back', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cfg-'))
  const res = mkdtempSync(path.join(tmpdir(), 'jarvis-res-'))
  writeFileSync(path.join(res, 'jarvis-desktop.json'), JSON.stringify({ bridge: { mode: 'wsl', repo: '/r', node: '/n' } }))
  assert.equal(cfg.loadConfig({ userData: dir, resources: res, env: {} }).bridge.mode, 'wsl')

  writeFileSync(
    path.join(dir, 'jarvis-desktop.json'),
    JSON.stringify({ bridge: { mode: 'rm -rf', url: 'http://evil.example:80', writes: 'yes' }, devServerUrl: 'https://x.test' }),
  )
  const c = cfg.loadConfig({ userData: dir, resources: res, env: {} })
  assert.equal(c.bridge.mode, 'embedded')
  assert.equal(c.bridge.url, 'http://127.0.0.1:8787')
  assert.equal(c.bridge.writes, false)
  assert.equal(c.devServerUrl, '')

  writeFileSync(path.join(dir, 'jarvis-desktop.json'), '{ not json')
  assert.match(cfg.loadConfig({ userData: dir, resources: res, env: {} }).error, /could not read/)
})

test('the WSL launch runs node directly, loopback-only, tied to the app lifetime', () => {
  const args = bridge.wslArgs({
    url: 'http://127.0.0.1:8787',
    distro: 'Ubuntu-24.04',
    repo: '/home/me/jarvis',
    node: '/home/me/.nvm/versions/node/v24/bin/node',
    writes: false,
  })
  assert.deepEqual(args.slice(0, 6), ['-d', 'Ubuntu-24.04', '--cd', '/home/me/jarvis', '--exec', 'env'])
  assert.ok(args.includes('JARVIS_EXIT_WITH_STDIN=1'))
  assert.ok(args.includes('JARVIS_BRIDGE_HOST=127.0.0.1'))
  assert.ok(args.includes('PATH=/home/me/.nvm/versions/node/v24/bin:/usr/local/bin:/usr/bin:/bin'))
  assert.ok(!args.some((a) => a.startsWith('JARVIS_ALLOW_WRITES')))
  assert.deepEqual(args.slice(-2), ['/home/me/.nvm/versions/node/v24/bin/node', 'bridge/server.mjs'])
  assert.ok(bridge.wslArgs({ url: 'http://127.0.0.1:8787', repo: '/r', node: '/n', writes: true }).includes('JARVIS_ALLOW_WRITES=1'))
})

// -- supervisor lifecycle, with a fake wsl.exe ------------------------------

import { EventEmitter } from 'node:events'

const quiet = { info() {}, warn() {}, error() {}, raw() {} }
/** Nothing listens on port 1, so every health probe fails fast. */
const dead = { mode: 'wsl', url: 'http://127.0.0.1:1', repo: '/r', node: '/n/node' }

function fakeChild() {
  const p = new EventEmitter()
  p.stdout = new EventEmitter()
  p.stderr = new EventEmitter()
  p.stdin = { end: () => p.emit('exit', 0, null) }
  p.kill = () => p.emit('exit', null, 'SIGTERM')
  return p
}

test('a quit during the first health probe never launches the bridge', async () => {
  let launches = 0
  const sup = bridge.createBridgeSupervisor({
    config: dead,
    log: quiet,
    bridgeLog: quiet,
    spawnImpl: () => (launches++, fakeChild()),
  })
  const starting = sup.start()
  await sup.stop()
  await starting
  assert.equal(launches, 0)
})

test('wsl.exe failing to spawn is treated as an exit, not a 90-second wait', async () => {
  const statuses = []
  const sup = bridge.createBridgeSupervisor({
    config: dead,
    log: quiet,
    bridgeLog: quiet,
    onStatus: (s) => statuses.push(s.state),
    spawnImpl: () => {
      const p = fakeChild()
      // What Node does when the executable is missing: 'error', no 'exit'.
      setImmediate(() => p.emit('error', Object.assign(new Error('spawn wsl.exe ENOENT'), { code: 'ENOENT' })))
      return p
    },
  })
  const t0 = Date.now()
  await sup.start()
  await sup.stop() // cancels the scheduled restart
  assert.ok(Date.now() - t0 < 5000, 'start() waited for a process that never existed')
  assert.ok(statuses.includes('restarting'), statuses.join(' > '))
})

test('the WSL launch carries the socket key, and main.log never shows it', async () => {
  const args = bridge.wslArgs({ url: 'http://127.0.0.1:8787', repo: '/r', node: '/n', clientKey: 'secret-key-123' })
  assert.ok(args.includes('JARVIS_CLIENT_KEY=secret-key-123'))
  const lines = []
  const sup = bridge.createBridgeSupervisor({
    config: { ...dead, clientKey: 'secret-key-123' },
    log: { ...quiet, info: (m) => lines.push(m) },
    bridgeLog: quiet,
    spawnImpl: () => {
      const p = fakeChild()
      setImmediate(() => p.emit('error', new Error('ENOENT')))
      return p
    },
  })
  await sup.start()
  await sup.stop()
  assert.ok(lines.some((l) => l.includes('JARVIS_CLIENT_KEY=…')))
  assert.ok(!lines.some((l) => l.includes('secret-key-123')))
})

// -- the embedded backend, with a fake utility process -----------------------

function fakeUtility() {
  const p = new EventEmitter()
  p.stdout = new EventEmitter()
  p.stderr = new EventEmitter()
  p.posted = []
  p.postMessage = (m) => p.posted.push(m)
  p.kill = () => {
    setImmediate(() => p.emit('exit', 0))
    return true
  }
  setImmediate(() => p.emit('spawn'))
  return p
}

const embedded = {
  mode: 'embedded',
  url: 'http://127.0.0.1:1',
  modulePath: '/app/desktop/lib/backend/server.mjs',
  clientKey: 'k'.repeat(43),
  ai: { provider: 'anthropic', baseUrl: 'https://ai.example.com', model: '' },
}

test('embedded: the backend is forked with a clean environment and gets its secrets over the port', async () => {
  const forks = []
  const sup = bridge.createBridgeSupervisor({
    config: embedded,
    log: quiet,
    bridgeLog: quiet,
    spawnImpl: () => assert.fail('embedded mode must never run wsl.exe'),
    forkImpl: (file, args, opts) => {
      const p = fakeUtility()
      forks.push({ file, opts, p })
      setImmediate(() => p.emit('exit', 1))
      return p
    },
    getSecrets: () => ({ kind: 'token', value: 'jvs_token_0123456789abcdef' }),
  })
  await sup.start()
  await sup.stop()
  const [first] = forks
  assert.equal(first.file, embedded.modulePath)
  assert.equal(first.opts.env.JARVIS_BRIDGE_HOST, '127.0.0.1')
  assert.equal(first.opts.env.JARVIS_AI_PROVIDER, 'anthropic')
  assert.equal(first.opts.env.JARVIS_AI_BASE_URL, 'https://ai.example.com')
  for (const v of Object.values(first.opts.env)) assert.doesNotMatch(String(v), /jvs_token|k{43}/, 'no secret in the environment')
  assert.deepEqual(first.p.posted, [{ clientKey: embedded.clientKey, ai: { kind: 'token', value: 'jvs_token_0123456789abcdef' } }])
})

test('embedded: the environment is built from scratch, so a developer API key never leaks in', () => {
  const env = bridge.embeddedEnv(embedded, { PATH: 'C:\\Windows', ANTHROPIC_API_KEY: 'sk-ant-dev', JARVIS_AI_TOKEN: 'x', NODE_OPTIONS: '--inspect' })
  assert.equal(env.PATH, 'C:\\Windows')
  assert.equal(env.ANTHROPIC_API_KEY, undefined)
  assert.equal(env.JARVIS_AI_TOKEN, undefined)
  assert.equal(env.NODE_OPTIONS, undefined)
  assert.equal(env.JARVIS_ALLOW_WRITES, undefined)
})

test('embedded: a taken port is reported once, with no restart loop', async () => {
  let forks = 0
  const statuses = []
  const sup = bridge.createBridgeSupervisor({
    config: embedded,
    log: quiet,
    bridgeLog: quiet,
    onStatus: (s) => statuses.push(s),
    forkImpl: () => {
      forks++
      const p = fakeUtility()
      setImmediate(() => p.emit('exit', bridge.EXIT_PORT_IN_USE))
      return p
    },
  })
  await sup.start()
  await new Promise((r) => setTimeout(r, 2500))
  await sup.stop()
  assert.equal(forks, 1)
  assert.equal(statuses.at(-1).state, 'failed')
  assert.match(statuses.at(-1).detail, /port 1 is used by another program/)
})

test('embedded: a build without a backend says so instead of hanging', async () => {
  const sup = bridge.createBridgeSupervisor({ config: { ...embedded, modulePath: '' }, log: quiet, bridgeLog: quiet })
  const s = await sup.start()
  assert.equal(s.state, 'failed')
})

test('embedded: quitting ends the backend the app started', async () => {
  let proc
  const sup = bridge.createBridgeSupervisor({
    config: embedded,
    log: quiet,
    bridgeLog: quiet,
    forkImpl: () => (proc = fakeUtility()),
  })
  const starting = sup.start()
  await new Promise((r) => setTimeout(r, 50))
  let exited = false
  proc.once('exit', () => (exited = true))
  await sup.stop()
  await starting
  assert.equal(exited, true)
})

test('embedded: stopped with the window, started again with the next one (Always Ready), never two at once', async () => {
  const procs = []
  const sup = bridge.createBridgeSupervisor({
    config: embedded,
    log: quiet,
    bridgeLog: quiet,
    forkImpl: () => {
      const p = fakeUtility()
      procs.push(p)
      return p
    },
  })
  const first = sup.start()
  await new Promise((r) => setTimeout(r, 50))
  // A second start while the first backend is alive adds nothing.
  await sup.start()
  assert.equal(procs.length, 1)
  await sup.stop()
  await first
  const second = sup.start()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(procs.length, 2)
  await sup.stop()
  await second
})

// -- the credential store, with a fake safeStorage ---------------------------

import credentials from './lib/credentials.cjs'
import { readFileSync } from 'node:fs'

const fakeSafe = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
  decryptString: (b) => {
    const t = b.toString()
    if (!t.startsWith('enc:')) throw new Error('not ours')
    return Buffer.from(t.slice(4), 'hex').toString()
  },
})

test('credentials: stored encrypted, read back, never in plain text', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  const store = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(), log: quiet })
  assert.equal(store.load(), null)
  assert.equal(store.save({ kind: 'token', value: 'jvs_token_0123456789abcdef' }), true)
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /jvs_token/)
  assert.deepEqual(store.load(), { kind: 'token', value: 'jvs_token_0123456789abcdef' })
})

test('credentials: no encryption, no storage; bad values refused', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  const plain = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(false), log: quiet })
  assert.equal(plain.save({ kind: 'token', value: 'jvs_token_0123456789abcdef' }), false)
  assert.equal(plain.load(), null)
  const store = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(), log: quiet })
  assert.equal(store.save({ kind: 'token', value: 'short' }), false)
  assert.equal(store.save({ kind: 'password', value: 'jvs_token_0123456789abcdef' }), false)
  assert.equal(store.save({ kind: 'token', value: 'has a space in it 0123456789' }), false)
})

test('credentials: a file another account encrypted is ignored, not trusted', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  writeFileSync(path.join(dir, 'ai-credential.json'), JSON.stringify({ v: 1, kind: 'token', data: Buffer.from('someone else').toString('base64') }))
  const store = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(), log: quiet })
  assert.equal(store.load(), null)
})

test('credentials: a token handed over in the environment is stored and removed from it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  const store = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(), log: quiet })
  const env = { JARVIS_AI_TOKEN: ' jvs_token_0123456789abcdef ', OTHER: '1' }
  assert.equal(store.importFromEnv(env), true)
  assert.deepEqual(env, { OTHER: '1' })
  assert.equal(store.load().value, 'jvs_token_0123456789abcdef')
})

test('credentials: a write that fails is logged and refused, never thrown', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  const broken = { ...fakeSafe(), encryptString: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) } }
  const warnings = []
  const store = credentials.createCredentialStore({ dir, safeStorage: broken, log: { ...quiet, warn: (m) => warnings.push(m) } })
  const env = { JARVIS_AI_TOKEN: 'jvs_token_0123456789abcdef' }
  assert.equal(store.importFromEnv(env), false)
  assert.equal(env.JARVIS_AI_TOKEN, undefined)
  assert.match(warnings.join(), /ENOSPC/)
  assert.doesNotMatch(warnings.join(), /jvs_token/)
})

test("a backend keyed to another launch is not reused: this window's key would be refused", async () => {
  const http = await import('node:http')
  const other = http.createServer((req, res) => res.end(JSON.stringify({ ok: true, keyed: true })))
  await new Promise((r) => other.listen(0, '127.0.0.1', r))
  try {
    let forks = 0
    const sup = bridge.createBridgeSupervisor({
      config: { ...embedded, url: `http://127.0.0.1:${other.address().port}` },
      log: quiet,
      bridgeLog: quiet,
      forkImpl: () => (forks++, fakeUtility()),
    })
    const s = await sup.start()
    assert.equal(s.state, 'failed')
    assert.match(s.detail, /another JARVIS backend/)
    assert.equal(forks, 0)
  } finally {
    other.close()
  }
})

test('credentials: Settings sees only the kind, never the value; a key can be removed', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-cred-'))
  const store = credentials.createCredentialStore({ dir, safeStorage: fakeSafe(), log: quiet })
  assert.deepEqual(store.info(), { stored: false, kind: null, encryption: true })
  store.save({ kind: 'apiKey', value: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' })
  const info = store.info()
  assert.deepEqual(info, { stored: true, kind: 'apiKey', encryption: true })
  assert.doesNotMatch(JSON.stringify(info), /sk-ant/)
  assert.equal(store.clear(), true)
  assert.equal(store.load(), null)
  assert.equal(store.clear(), true)
})

// -- Settings → Claude AI (lib/ai-setup.cjs) ----------------------------------

import aiSetup from './lib/ai-setup.cjs'

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'

test('claude ai: only an Anthropic API key is accepted, tidied of the spaces a paste brings', () => {
  assert.equal(aiSetup.normaliseApiKey(`  ${KEY}\n`), KEY)
  for (const bad of ['', 'sk-ant-short', 'sk-proj-abcdefghijklmnopqrstuvwxyz0123', `${KEY} extra`, null, 42]) {
    assert.equal(aiSetup.normaliseApiKey(bad), null)
  }
})

test('claude ai: Test Connection lists models (not billed) and never puts the key in what it says', async () => {
  const seen = []
  const fetchImpl = (status) => async (url, opts) => {
    seen.push({ url, opts })
    if (status === 'down') throw new TypeError('fetch failed')
    return { ok: status === 200, status }
  }
  const credential = { kind: 'apiKey', value: KEY }

  const ok = await aiSetup.testCredential({ credential, fetchImpl: fetchImpl(200) })
  assert.equal(ok.ok, true)
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/models?limit=1')
  assert.equal(seen[0].opts.method, undefined) // a GET: nothing is asked of Claude
  assert.equal(seen[0].opts.headers['x-api-key'], KEY)
  assert.equal(seen[0].opts.redirect, 'error')

  const results = [
    ok,
    await aiSetup.testCredential({ credential, fetchImpl: fetchImpl(401) }),
    await aiSetup.testCredential({ credential, fetchImpl: fetchImpl(403) }),
    await aiSetup.testCredential({ credential, fetchImpl: fetchImpl(503) }),
    await aiSetup.testCredential({ credential, fetchImpl: fetchImpl('down') }),
  ]
  assert.deepEqual(
    results.map((r) => r.code),
    ['ok', 'unauthorized', 'forbidden', 'service', 'network'],
  )
  for (const r of results) assert.doesNotMatch(JSON.stringify(r), /sk-ant/)
})

test('claude ai: with no key it says "not configured" and sends nothing', async () => {
  let sent = false
  const r = await aiSetup.testCredential({ credential: null, fetchImpl: async () => ((sent = true), { ok: true, status: 200 }) })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'not_configured')
  assert.match(r.message, /not configured/)
  assert.equal(sent, false)
})

// -- the Voice ID profile store ------------------------------------------------

import voiceprint from './lib/voiceprint.cjs'

const profile = (over = {}) => ({
  v: 1,
  model: 'wespeaker-voxceleb-resnet34-LM',
  vector: Array.from({ length: 256 }, (_, i) => Math.sin(i) / 16),
  clips: 6,
  threshold: 0.42,
  enrolledAt: '2026-11-05T12:00:00.000Z',
  ...over,
})

test('voice profile: stored encrypted, read back, deleted', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-voice-'))
  const store = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(), log: quiet })
  assert.deepEqual(store.load(), { encryption: true, profile: null, unreadable: false })
  assert.equal(store.save(profile()).ok, true)
  const onDisk = readFileSync(store.file, 'utf8')
  assert.doesNotMatch(onDisk, /wespeaker|vector|0\.0[0-9]{3}/, 'nothing about the voice in plain text')
  assert.deepEqual(store.load().profile, profile())
  assert.equal(store.clear().ok, true)
  assert.deepEqual(store.load(), { encryption: true, profile: null, unreadable: false })
})

test('voice profile: the audio path it was enrolled through is kept, and an older profile is not given one', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-voice-'))
  const store = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(), log: quiet })
  store.save({ ...profile(), audio: 2 })
  assert.equal(store.load().profile.audio, 2)
  store.save(profile())
  assert.equal('audio' in store.load().profile, false)
  assert.equal(store.load().profile.threshold, profile().threshold)
})

test('voice profile: no encryption, no storage; malformed profiles refused', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-voice-'))
  const plain = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(false), log: quiet })
  assert.equal(plain.save(profile()).ok, false)
  assert.throws(() => readFileSync(plain.file), /ENOENT/, 'nothing written')
  const store = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(), log: quiet })
  for (const bad of [null, profile({ v: 2 }), profile({ vector: [1, 2, 3] }), profile({ vector: new Array(256).fill(Number.NaN) }), profile({ model: '../x y' })]) {
    assert.equal(store.save(bad).ok, false)
  }
  // A threshold outside the range is held to it, not trusted.
  assert.equal(store.save(profile({ threshold: 0.05 })).ok, true)
  assert.equal(store.load().profile.threshold, 0.25)
})

test("voice profile: another account's, a corrupt or an undecryptable file is not trusted — and not mistaken for no profile", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-voice-'))
  const file = path.join(dir, 'voice-profile.json')
  const store = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(), log: quiet })
  writeFileSync(file, JSON.stringify({ v: 1, data: Buffer.from('someone else').toString('base64') }))
  assert.deepEqual(store.load(), { encryption: true, profile: null, unreadable: true })
  writeFileSync(file, '{not json')
  assert.equal(store.load().unreadable, true)
  assert.equal(store.save(profile()).ok, true)
  const noCrypto = voiceprint.createVoiceprintStore({ dir, safeStorage: fakeSafe(false), log: quiet })
  assert.deepEqual(noCrypto.load(), { encryption: false, profile: null, unreadable: true }, 'encryption gone with a profile stored: paused, not open')
  assert.equal(store.clear().ok, true)
  assert.equal(noCrypto.load().unreadable, false, 'deleted: genuinely none')
})

test('voice profile: one per-user home for the product, whatever the build is called; tests keep their own', () => {
  const appData = 'C:\\Users\\me\\AppData\\Roaming'
  const at = (o) => voiceprint.voiceprintDir({ appData, userData: 'U', appId: voiceprint.STABLE_APP_ID, isolated: false, ...o })
  assert.equal(at({}), path.join(appData, 'JARVIS'))
  assert.equal(at({ userData: path.join(appData, 'JARVIS Renamed') }), path.join(appData, 'JARVIS'), 'a renamed build finds the same profile')
  assert.equal(at({ isolated: true, userData: 'C:\\Temp\\voice-test\\profile' }), 'C:\\Temp\\voice-test\\profile', 'a test profile never touches the real one')
  assert.equal(at({ appId: 'ai.jarvis.automotive.updatetest', userData: 'T' }), 'T', 'the update-test channel keeps its own')
})

test('voice profile survives upgrades and reinstalls: per-user install, app data kept on uninstall, dev install replaces only the program', () => {
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(yml, /^\s*deleteAppDataOnUninstall:\s*false\s*$/m)
  assert.match(yml, /^\s*perMachine:\s*false\s*$/m)
  const dev = readFileSync(new URL('./scripts/install-dev-win.mjs', import.meta.url), 'utf8')
  assert.match(dev, /Programs\\\\JARVIS-Dev/)
  assert.equal(dev.includes('GetFolderPath("ApplicationData")'), false, 'the dev install never resolves roaming app data')
  assert.equal(/AppData[\\/]+Roaming|voice-profile/i.test(dev), false, 'nor names it, or the profile')
  const builder = yml.split('\n').filter((l) => /^\s*-\s/.test(l)).join('\n')
  assert.doesNotMatch(builder, /voice-profile/, 'no profile is ever packaged')
})
