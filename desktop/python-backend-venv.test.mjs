import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import os from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const { createPythonBackend } = require('./lib/python-backend.cjs')

const WORKER = '/repo/python/src'
const MAIN = path.posix.join(WORKER, 'jarvis_backend', '__main__.py')

const info = (real, over = {}) =>
  JSON.stringify({
    impl: 'cpython', major: 3, minor: 12, prefix: '/usr', base_prefix: '/usr',
    executable: real, base_executable: real, real_executable: real, real_base_executable: real, ...over,
  })

function fakeChild() {
  const c = new EventEmitter()
  c.pid = 4242
  c.stdin = new PassThrough()
  c.stdout = new PassThrough()
  c.stderr = new PassThrough()
  c.kill = () => (setImmediate(() => c.emit('exit', null, 'SIGKILL')), true)
  let buf = ''
  c.stdin.on('data', (d) => {
    buf += d.toString()
    for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
      const msg = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      const result = msg.method === 'health' ? { status: 'ok', python: '3.12.3', protocol: 1 } : { status: 'shutting_down' }
      setImmediate(() => {
        c.stdout.write(`${JSON.stringify({ id: msg.id, ok: true, result })}\n`)
        if (msg.method === 'shutdown') setImmediate(() => c.emit('exit', 0, null))
      })
    }
  })
  return c
}

// Fake file system: links maps a path to its canonical target; files maps canonical path -> stat.
function harness({ platform = 'linux', configured = '/opt/fake/bin/python3', links = {}, probe, env, stat = {}, dirs = [] } = {}) {
  const ctx = { spawns: [], execs: [], realpaths: [], links: { ...links }, stat: { ...stat } }
  const worker = platform === 'win32' ? 'C:\\repo\\python\\src' : WORKER
  const main = (platform === 'win32' ? path.win32 : path.posix).join(worker, 'jarvis_backend', '__main__.py')
  const known = new Set([configured, ...Object.values(links), main])
  const real = (p) => ctx.links[p] ?? p
  const realpathFake = (p) => {
    ctx.realpaths.push(p)
    if (!known.has(p) && !(p in ctx.links)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return real(p)
  }
  const backend = createPythonBackend({
    enabled: true, isPackaged: false, workerDir: worker, platform,
    pythonPath: configured || undefined, env: env ?? { PATH: '/opt/fake/bin' },
    existsSync: (p) => known.has(p),
    realpathSync: realpathFake,
    realpathNativeSync: realpathFake, // win32 resolves through realpath.native
    lstatSync: (p) => ({ isDirectory: () => !String(p).endsWith('.py'), isFile: () => String(p).endsWith('.py'), isSymbolicLink: () => false }),
    statSync: (p) => ({ isFile: () => !dirs.includes(p), dev: 1, ino: 100, size: 10, ...(ctx.stat[p] ?? {}) }),
    execFileImpl: (exe, args, opts, cb) => {
      ctx.execs.push({ exe, args, opts })
      const out = probe ? probe(exe, ctx) : info(real(configured))
      setImmediate(() => cb(null, out))
    },
    spawnImpl: (exe, args, opts) => (ctx.spawns.push({ exe, args, opts }), fakeChild()),
    setTimer: (fn, ms) => ({ fn, ms }),
    clearTimer: () => {},
    timeoutMs: 1000, startupTimeoutMs: 2000, graceMs: 100,
  })
  ctx.backend = backend
  return ctx
}

const reasonOf = async (ctx) => (await ctx.backend.start()).reason
const stopAll = (ctx) => ctx.backend.stop()

describe('interpreter identity: configured path is preflighted and spawned', () => {
  test('1 spawn receives the configured path, not the realpath, when a symlink resolves elsewhere', async () => {
    const ctx = harness({ configured: '/venv/bin/python3', links: { '/venv/bin/python3': '/usr/bin/python3.12' } })
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    assert.equal(ctx.spawns.length, 1)
    assert.equal(ctx.spawns[0].exe, '/venv/bin/python3')
    await stopAll(ctx)
  })

  test('2 the preflight runs against the configured path', async () => {
    const ctx = harness({ configured: '/venv/bin/python3', links: { '/venv/bin/python3': '/usr/bin/python3.12' }, probe: () => info('/usr/bin/python3.12', { prefix: '/venv' }) })
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    assert.equal(ctx.execs[0].exe, '/venv/bin/python3')
    assert.equal(ctx.execs[0].args[0], '-I')
    assert.equal(ctx.execs[0].opts.shell, false)
    assert.ok(ctx.execs[0].opts.maxBuffer <= 4096)
    await stopAll(ctx)
  })

  test('3 refused when realpath(sys.executable) is not the validated target', async () => {
    const ctx = harness({ probe: () => info('/somewhere/else/python3') })
    assert.equal(await reasonOf(ctx), 'bad_interpreter')
    assert.equal(ctx.spawns.length, 0)
  })

  test('4 refused when a non-venv interpreter reports a different base executable', async () => {
    const ctx = harness({ probe: () => info('/opt/fake/bin/python3', { real_base_executable: '/elsewhere/python3' }) })
    assert.equal(await reasonOf(ctx), 'bad_interpreter')
    assert.equal(ctx.spawns.length, 0)
  })

  test('4b a venv whose base differs from its launcher target is accepted (copies / Windows redirector)', async () => {
    const ctx = harness({ probe: () => info('/opt/fake/bin/python3', { prefix: '/venv', real_base_executable: '/usr/bin/python3.12' }) })
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    await stopAll(ctx)
  })

  test('5 retarget between validation and spawn (path changes) is refused', async () => {
    const ctx = harness({ configured: '/venv/bin/python3', links: { '/venv/bin/python3': '/usr/bin/python3.12' }, probe: (_e, c) => ((c.links['/venv/bin/python3'] = '/tmp/evil/python3'), info('/usr/bin/python3.12')) })
    assert.equal(await reasonOf(ctx), 'bad_interpreter')
    assert.equal(ctx.spawns.length, 0)
  })

  test('6 re-resolution happens again after the preflight (a retarget during it is caught)', async () => {
    const ctx = harness({ configured: '/venv/bin/python3', links: { '/venv/bin/python3': '/usr/bin/python3.12' }, probe: (_e, c) => info('/usr/bin/python3.12', { _n: c.realpaths.length }) })
    await ctx.backend.start()
    const calls = ctx.realpaths.filter((p) => p === '/venv/bin/python3').length
    assert.ok(calls >= 2, `expected validation plus re-resolve, saw ${calls}`)
    await stopAll(ctx)
  })

  test('7 same path but changed inode or size is refused', async () => {
    for (const change of [{ ino: 999 }, { size: 11 }, { dev: 2 }]) {
      const ctx = harness({ probe: (_e, c) => ((c.stat['/opt/fake/bin/python3'] = change), info('/opt/fake/bin/python3')) })
      assert.equal(await reasonOf(ctx), 'bad_interpreter', JSON.stringify(change))
      assert.equal(ctx.spawns.length, 0)
    }
  })

  test('8 denylist applies to configured AND canonical basenames; directories are refused', async () => {
    assert.equal(await reasonOf(harness({ configured: '/usr/bin/bash' })), 'no_interpreter')
    assert.equal(await reasonOf(harness({ configured: '/x/python3', links: { '/x/python3': '/usr/bin/bash' } })), 'no_interpreter')
    assert.equal(await reasonOf(harness({ configured: '/x/python3', links: { '/x/python3': '/usr/bin/node' } })), 'no_interpreter')
    assert.equal(await reasonOf(harness({ configured: '/x/python3', dirs: ['/x/python3'] })), 'no_interpreter')
    assert.equal(await reasonOf(harness({ configured: 'python3' })), 'no_interpreter')
    assert.equal(await reasonOf(harness({ configured: '//wsl$/Ubuntu/usr/bin/python3' })), 'no_interpreter')
  })

  test('9 win32: ADS, trailing dot/space, device/long prefixes and UNC are refused; case variants accepted', async () => {
    const bad = [
      'C:\\py\\python.exe:stream', 'C:\\py\\python.exe.', 'C:\\py\\python.exe ', 'C:\\py \\python.exe',
      '\\\\?\\C:\\py\\python.exe', '\\\\.\\C:\\py\\python.exe', '\\\\srv\\share\\python.exe', '\\\\?\\UNC\\srv\\s\\python.exe',
      'C:\\py\\python', 'C:python.exe', 'C:\\py\\cmd.exe',
    ]
    for (const configured of bad) {
      const ctx = harness({ platform: 'win32', configured })
      assert.equal(await reasonOf(ctx), 'no_interpreter', configured)
      assert.equal(ctx.spawns.length + ctx.execs.length, 0, configured)
    }
    for (const configured of ['C:\\Py\\Scripts\\python.exe', 'C:\\Py\\PYTHON.EXE']) {
      const ctx = harness({ platform: 'win32', configured, probe: () => info(configured, { prefix: 'C:\\Py', base_prefix: 'C:\\Py' }) })
      assert.deepEqual(await ctx.backend.start(), { ok: true }, configured)
      assert.equal(ctx.spawns[0].exe, configured)
      await stopAll(ctx)
    }
  })

  test('10 win32: comparisons are case-insensitive and tolerate a canonical \\\\?\\C:\\ prefix', async () => {
    const configured = 'C:\\Py\\python.exe'
    const ctx = harness({ platform: 'win32', configured, links: { [configured]: '\\\\?\\c:\\PY\\Python.exe' }, probe: () => info('C:\\py\\python.exe') })
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    await stopAll(ctx)
  })

  test('11 preflight output must be strict JSON from cpython >= 3.11', async () => {
    const real = '/opt/fake/bin/python3'
    const outputs = [
      'cpython 3 12\n', '', 'not json', '[]', 'null', info(real, { impl: 'pypy' }), info(real, { major: 2 }), info(real, { minor: 10 }),
      info(real, { minor: '12' }), info(real, { real_executable: undefined }), info(real, { prefix: 7 }),
    ]
    for (const out of outputs) {
      const ctx = harness({ probe: () => out })
      assert.equal(await reasonOf(ctx), 'bad_interpreter', String(out))
      assert.equal(ctx.spawns.length, 0)
    }
    const ctx = harness({ probe: () => info(real, { minor: 11 }) })
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    await stopAll(ctx)
  })

  test('12 PATH scan (non-win32) yields the configured PATH entry, not its realpath; win32 never scans', async () => {
    const ctx = harness({ configured: '/opt/fake/bin/python3', links: { '/opt/fake/bin/python3': '/usr/bin/python3.12' }, probe: () => info('/usr/bin/python3.12') })
    const scanning = createPythonBackend({
      enabled: true, isPackaged: false, workerDir: WORKER, platform: 'linux', env: { PATH: '/opt/fake/bin' },
      existsSync: (p) => p === MAIN, realpathSync: (p) => (p === '/opt/fake/bin/python3' ? '/usr/bin/python3.12' : (() => { throw new Error('ENOENT') })()),
      lstatSync: (p) => ({ isDirectory: () => !String(p).endsWith('.py'), isFile: () => String(p).endsWith('.py'), isSymbolicLink: () => false }),
      statSync: () => ({ isFile: () => true, dev: 1, ino: 1, size: 1 }),
      execFileImpl: (e, a, o, cb) => (ctx.execs.push({ exe: e }), setImmediate(() => cb(null, info('/usr/bin/python3.12')))),
      spawnImpl: (exe) => (ctx.spawns.push({ exe }), fakeChild()), setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {},
    })
    assert.deepEqual(await scanning.start(), { ok: true })
    assert.equal(ctx.spawns[0].exe, '/opt/fake/bin/python3')
    await scanning.stop()
    const w = harness({ platform: 'win32', configured: null, env: { PATH: 'C:\\Py' } })
    assert.equal(await reasonOf(w), 'no_interpreter')
  })

  test('13 packaged refusal comes first and nothing is resolved', async () => {
    const ctx = harness()
    const b = createPythonBackend({ enabled: true, isPackaged: true, loadPin: () => null, workerDir: WORKER, pythonPath: '/opt/fake/bin/python3', realpathSync: () => { throw new Error('touched') } })
    assert.deepEqual(await b.start(), { ok: false, reason: 'packaged' })
    assert.equal(ctx.spawns.length, 0)
  })
})

/* ---- real POSIX venv integration ---- */

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, ...opts })

const STUB = `import sys, json
try:
    import jarvis_venv_probe as m
    probe = m.MARK
except Exception:
    probe = None
for line in sys.stdin:
    msg = json.loads(line)
    if msg["method"] == "health":
        res = {"status": "ok", "protocol": 1, "python": "%d.%d.%d" % sys.version_info[:3], "probe": probe, "prefix": sys.prefix}
    else:
        res = {"status": "shutting_down"}
    sys.stdout.write(json.dumps({"id": msg["id"], "ok": True, "result": res}) + "\\n")
    sys.stdout.flush()
    if msg["method"] == "shutdown":
        break
`

describe('real POSIX venv', () => {
  const skip = process.platform === 'win32' ? 'win32' : false
  test('a venv interpreter keeps its site-packages; the realpath does not', { skip }, async (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'jarvis-venv-it-'))
    console.log(`venv test folder: ${root}`)
    const venv = path.join(root, 'v')
    const made = sh('python3', ['-m', 'venv', '--without-pip', venv])
    const exe = path.join(venv, 'bin', 'python3')
    if (made.status !== 0) return t.skip('venv creation failed')
    const purelib = sh(exe, ['-c', 'import sysconfig;print(sysconfig.get_paths()["purelib"])']).stdout.trim()
    if (!purelib) return t.skip('cannot locate venv site-packages')
    writeFileSync(path.join(purelib, 'jarvis_venv_probe.py'), 'MARK = "probe-loaded"\n')
    const workerDir = path.join(root, 'worker')
    mkdirSync(path.join(workerDir, 'jarvis_backend'), { recursive: true })
    writeFileSync(path.join(workerDir, 'jarvis_backend', '__init__.py'), '')
    writeFileSync(path.join(workerDir, 'jarvis_backend', '__main__.py'), STUB)

    // Negative case, documented: the canonical target has no pyvenv.cfg beside it.
    const real = (await import('node:fs')).realpathSync(exe)
    const viaReal = sh(real, ['-s', '-c', 'import jarvis_venv_probe'])
    console.log(`realpath ${real} import status=${viaReal.status}`)
    assert.notEqual(viaReal.status, 0, 'spawning the realpath must NOT see the venv site-packages')
    assert.equal(sh(exe, ['-s', '-c', 'import jarvis_venv_probe']).status, 0)

    const backend = createPythonBackend({ enabled: true, isPackaged: false, pythonPath: exe, workerDir, env: { PATH: process.env.PATH }, startupTimeoutMs: 20000, preflightTimeoutMs: 20000 })
    const started = await backend.start()
    console.log(`start -> ${JSON.stringify(started)}`)
    try {
      assert.deepEqual(started, { ok: true })
      const h = await backend.health()
      assert.equal(h.probe, 'probe-loaded')
      assert.equal(h.prefix, venv)
    } finally {
      await backend.stop()
    }
  })
})
