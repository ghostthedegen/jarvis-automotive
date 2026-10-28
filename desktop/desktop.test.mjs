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

test('desktop config: defaults to an external bridge on loopback, starting nothing', () => {
  const c = cfg.loadConfig({ userData: '/nonexistent', resources: '/nonexistent', env: {} })
  assert.equal(c.file, null)
  assert.deepEqual(c.bridge, { mode: 'external', url: 'http://127.0.0.1:8787', distro: '', repo: '', node: '', writes: false })
  assert.equal(c.devServerUrl, '')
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
  assert.equal(c.bridge.mode, 'external')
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
