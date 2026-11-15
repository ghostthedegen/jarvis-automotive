import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createPythonBackend, EXPECTED_PROTOCOL, PACKAGED_EXE, PACKAGED_ARGS } = require('./lib/python-backend.cjs')

const RES = 'C:\\Program Files\\JARVIS\\resources'
const ROOT = 'C:\\Program Files\\JARVIS\\resources\\python-worker'
const PIN = { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10' }
const GOOD = { status: 'ok', python: '3.12.10', protocol: 1, service: 'jarvis_backend', version: '0.1.0' }
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r))
}

function fakeChild(index, health) {
  const c = new EventEmitter()
  Object.assign(c, { pid: 7000 + index, killed: [] })
  c.stdin = new PassThrough()
  c.stdout = new PassThrough()
  c.stderr = new PassThrough()
  let buf = ''
  c.stdin.on('data', (d) => {
    buf += d.toString('utf8')
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const msg = JSON.parse(buf.slice(0, nl))
      buf = buf.slice(nl + 1)
      setImmediate(() => {
        if (msg.method === 'health') c.stdout.write(`${JSON.stringify({ id: msg.id, ok: true, result: health })}\n`)
        else if (msg.method === 'shutdown') setImmediate(() => c.emit('exit', 0, null))
      })
    }
  })
  c.kill = (sig) => {
    c.killed.push(sig)
    setImmediate(() => c.emit('exit', null, sig))
    return true
  }
  return c
}

function setup({ health = GOOD, verify, pin = PIN, loadPin, integrity, env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\evil', JARVIS_PYTHON_EXE: 'C:\\evil\\python.exe' }, extra = {} } = {}) {
  const ctx = { spawns: [], execs: [], verifies: [], children: [], pins: 0 }
  const manifest = { protocol: 1, package: { version: '0.1.0' } }
  const impl =
    integrity ??
    {
      verifyWorker: (a) => {
        ctx.verifies.push(a)
        return verify ? verify(ctx.verifies.length, a) : { ok: true, root: ROOT, manifest }
      },
    }
  const backend = createPythonBackend({
    enabled: true,
    isPackaged: true,
    platform: 'win32',
    env,
    resourcesPath: RES,
    integrity: impl,
    loadPin: loadPin ?? (() => (ctx.pins++, pin)),
    spawnImpl: (exe, args, opts) => {
      const c = fakeChild(ctx.spawns.length, typeof health === 'function' ? health(ctx.spawns.length) : health)
      ctx.spawns.push({ exe, args, opts })
      ctx.children.push(c)
      return c
    },
    execFileImpl: (...a) => ctx.execs.push(a),
    existsSync: () => (ctx.execs.push('exists'), false),
    realpathSync: () => (ctx.execs.push('realpath'), ''),
    graceMs: 20,
    ...extra,
  })
  return { backend, ctx }
}

describe('packaged mode without a pin', () => {
  test('null pin -> packaged, nothing spawned or executed', async () => {
    const { backend, ctx } = setup({ loadPin: () => null })
    assert.deepEqual(await backend.start(), { ok: false, reason: 'packaged' })
    assert.equal(ctx.spawns.length, 0)
    assert.equal(ctx.execs.length, 0)
    assert.equal(ctx.verifies.length, 0)
  })
  test('throwing loadPin -> packaged, no throw', async () => {
    const { backend, ctx } = setup({ loadPin: () => { throw new Error('nope') } })
    assert.deepEqual(await backend.start(), { ok: false, reason: 'packaged' })
    assert.equal(ctx.spawns.length, 0)
  })
})

describe('packaged mode with a verified worker', () => {
  test('spawns exactly root\\python.exe with constant args and a minimal env', async () => {
    const { backend, ctx } = setup()
    assert.deepEqual(await backend.start(), { ok: true })
    assert.equal(ctx.spawns.length, 1)
    const s = ctx.spawns[0]
    assert.equal(s.exe, path.win32.join(ROOT, PACKAGED_EXE))
    assert.equal(PACKAGED_EXE, 'python.exe')
    assert.deepEqual(s.args, PACKAGED_ARGS)
    assert.deepEqual(PACKAGED_ARGS, ['-I', '-B', '-u', '-X', 'utf8', '-m', 'jarvis_backend', '--serve'])
    assert.equal(s.opts.shell, false)
    assert.equal(s.opts.cwd, ROOT)
    assert.equal(s.opts.windowsHide, true)
    assert.deepEqual(s.opts.env, { SystemRoot: 'C:\\Windows' })
    await backend.stop()
  })
  test('env is {} when SystemRoot is undefined', async () => {
    const { backend, ctx } = setup({ env: { PATH: 'C:\\x' } })
    await backend.start()
    assert.deepEqual(ctx.spawns[0].opts.env, {})
    await backend.stop()
  })
  test('verifyWorker gets pin, expected protocol and resources path', async () => {
    const { backend, ctx } = setup()
    await backend.start()
    const a = ctx.verifies[0]
    assert.equal(a.expectedProtocol, EXPECTED_PROTOCOL)
    assert.equal(a.resourcesPath, RES)
    assert.equal(a.root, ROOT)
    assert.deepEqual(a.pin, PIN)
    await backend.stop()
  })
  test('uses the root the verifier returns (canonical), not the configured one', async () => {
    const real = 'D:\\real\\python-worker'
    const { backend, ctx } = setup({ verify: () => ({ ok: true, root: real, manifest: { protocol: 1, package: { version: '0.1.0' } } }) })
    await backend.start()
    assert.equal(ctx.spawns[0].exe, `${real}\\python.exe`)
    assert.equal(ctx.spawns[0].opts.cwd, real)
    await backend.stop()
  })
  test('pythonPath, workerDir, JARVIS_PYTHON_EXE and PATH are ignored', async () => {
    const { backend, ctx } = setup({ extra: { pythonPath: 'C:\\evil\\python.exe', workerDir: 'C:\\evil\\worker' } })
    await backend.start()
    assert.equal(ctx.spawns[0].exe, `${ROOT}\\python.exe`)
    assert.equal(JSON.stringify(ctx.spawns[0]).includes('evil'), false)
    await backend.stop()
  })
  test('no preflight, no interpreter lookup in packaged mode', async () => {
    const { backend, ctx } = setup()
    await backend.start()
    assert.deepEqual(ctx.execs, [])
    await backend.stop()
  })
  test('ready: requests reach the worker', async () => {
    const { backend } = setup()
    await backend.start()
    assert.equal(backend.state().status, 'ready')
    assert.equal((await backend.health()).protocol, 1)
    await backend.stop()
  })
})

describe('verification failures', () => {
  for (const reason of ['manifest_hash', 'file_set', 'tree_link']) {
    test(`verify fail (${reason}) -> bad_worker, no spawn`, async () => {
      const { backend, ctx } = setup({ verify: () => ({ ok: false, reason }) })
      assert.deepEqual(await backend.start(), { ok: false, reason: 'bad_worker' })
      assert.equal(ctx.spawns.length, 0)
      assert.equal(backend.state().status, 'failed')
    })
  }
  test('malformed verifier result -> bad_worker', async () => {
    for (const r of [undefined, null, {}, { ok: 'yes' }]) {
      const { backend, ctx } = setup({ verify: () => r })
      assert.deepEqual(await backend.start(), { ok: false, reason: 'bad_worker' })
      assert.equal(ctx.spawns.length, 0)
    }
  })
  test('throwing integrity -> no throw from start(), bad_worker', async () => {
    const { backend, ctx } = setup({ integrity: { verifyWorker: () => { throw new Error('boom') } } })
    assert.deepEqual(await backend.start(), { ok: false, reason: 'bad_worker' })
    assert.equal(ctx.spawns.length, 0)
  })
})

describe('health mismatches', () => {
  const cases = {
    protocol: { ...GOOD, protocol: 2 },
    'protocol missing': { ...GOOD, protocol: undefined },
    service: { ...GOOD, service: 'other' },
    'python version': { ...GOOD, python: '3.12.3' },
    'package version': { ...GOOD, version: '9.9.9' },
    'status not ok': { ...GOOD, status: 'bad' },
  }
  for (const [name, health] of Object.entries(cases)) {
    test(`${name} -> unhealthy and the child is killed`, async () => {
      const { backend, ctx } = setup({ health })
      assert.deepEqual(await backend.start(), { ok: false, reason: 'unhealthy' })
      assert.equal(ctx.spawns.length, 1)
      assert.ok(ctx.children[0].killed.length >= 1)
      assert.equal(backend.state().status, 'failed')
      await backend.stop()
    })
  }
})

describe('restart and lifecycle', () => {
  test('restart re-runs verify and spawns a second time', async () => {
    const { backend, ctx } = setup()
    await backend.start()
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.verifies.length, 2)
    assert.equal(ctx.spawns.length, 2)
    assert.equal(backend.state().restarts, 1)
    assert.equal(backend.state().status, 'ready')
    assert.equal(ctx.spawns[1].exe, `${ROOT}\\python.exe`)
    assert.deepEqual(ctx.execs, [])
    await backend.stop()
  })
  test('verify failure on restart -> failed, no second spawn', async () => {
    const { backend, ctx } = setup({ verify: (n) => (n === 1 ? { ok: true, root: ROOT, manifest: { protocol: 1, package: { version: '0.1.0' } } } : { ok: false, reason: 'hash:python.exe' }) })
    await backend.start()
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.verifies.length, 2)
    assert.equal(ctx.spawns.length, 1)
    assert.equal(backend.state().status, 'failed')
    await backend.stop()
  })
  test('throwing verify on restart does not leak a rejection', async () => {
    const { backend, ctx } = setup({ verify: (n) => { if (n === 2) throw new Error('boom'); return { ok: true, root: ROOT, manifest: { protocol: 1, package: { version: '0.1.0' } } } } })
    await backend.start()
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.spawns.length, 1)
    assert.equal(backend.state().status, 'failed')
    await backend.stop()
  })
  test('only one restart even when the second worker dies', async () => {
    const { backend, ctx } = setup()
    await backend.start()
    ctx.children[0].emit('exit', 1, null)
    await flush()
    ctx.children[1].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.spawns.length, 2)
    assert.equal(backend.state().status, 'failed')
    await backend.stop()
  })
  test('start() is idempotent: one verify, one spawn', async () => {
    const { backend, ctx } = setup()
    await Promise.all([backend.start(), backend.start()])
    assert.equal(ctx.verifies.length, 1)
    assert.equal(ctx.spawns.length, 1)
    await backend.stop()
  })
  test('stop() after start leaves nothing running and start refuses', async () => {
    const { backend, ctx } = setup()
    await backend.start()
    await backend.stop()
    assert.equal(backend.state().status, 'stopped')
    assert.deepEqual(await backend.start(), { ok: false, reason: 'stopped' })
    assert.equal(ctx.spawns.length, 1)
  })
})

describe('disabled stays inert', () => {
  test('enabled false: disabled, no pin load, no verify, no spawn', async () => {
    const ctx = { calls: 0 }
    const backend = createPythonBackend({
      enabled: false, isPackaged: true, platform: 'win32', resourcesPath: RES,
      loadPin: () => (ctx.calls++, PIN), integrity: { verifyWorker: () => (ctx.calls++, { ok: false }) },
      spawnImpl: () => { ctx.calls++ },
    })
    assert.deepEqual(await backend.start(), { ok: false, reason: 'disabled' })
    assert.equal(backend.state().status, 'disabled')
    assert.equal(ctx.calls, 0)
  })
})
