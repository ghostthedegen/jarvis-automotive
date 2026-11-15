import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import v8 from 'node:v8'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const { createPythonBackend } = require('./lib/python-backend.cjs')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PY_ARGV = ['-s', '-B', '-X', 'utf8', '-m', 'jarvis_backend', '--serve']
const EXE = '/opt/fake/bin/python3'
const WORKER = '/repo/python/src'
const CANARY = 'CANARY-secret-7f3a91'
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r))
}

function defaultScript(msg, child) {
  if (msg.method === 'health') child.reply({ id: msg.id, ok: true, result: { status: 'ok', python: '3.12.3', protocol: 1 } })
  else if (msg.method === 'validate_snapshot') child.reply({ id: msg.id, ok: true, result: { echoed: true } })
  else if (msg.method === 'shutdown') {
    child.reply({ id: msg.id, ok: true, result: { status: 'shutting_down' } })
    if (child.exitOnShutdown) setImmediate(() => child.emit('exit', 0, null))
  }
}

function fakeChild(index) {
  const c = new EventEmitter()
  Object.assign(c, { pid: 4000 + index, killed: [], written: [], stdinEnded: false, dieOnKill: true, exitOnShutdown: true })
  c.stdin = new PassThrough()
  c.stdout = new PassThrough()
  c.stderr = new PassThrough()
  c.script = defaultScript
  let buf = ''
  c.stdin.on('data', (d) => {
    buf += d.toString('utf8')
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      const msg = JSON.parse(line)
      c.written.push(msg)
      setImmediate(() => c.script(msg, c)) // a real worker answers asynchronously
    }
  })
  c.stdin.on('end', () => (c.stdinEnded = true))
  c.kill = (sig) => {
    c.killed.push(sig)
    if (c.dieOnKill) setImmediate(() => c.emit('exit', null, sig))
    return true
  }
  c.reply = (obj) => c.stdout.write(`${JSON.stringify(obj)}\n`)
  return c
}

// Builds the strict JSON the new preflight expects, from the exe it was called with.
const probeOut = (exe, ctx, over = {}) => {
  const real = ctx.links.get(exe) ?? exe
  return `${JSON.stringify({
    impl: 'cpython', major: 3, minor: 12, prefix: '/usr', base_prefix: '/usr',
    executable: exe, base_executable: real, real_executable: real, real_base_executable: real, ...over,
  })}\n`
}
// Stock exec fake: answers with `over` merged into a valid probe.
const probing = (over, delay = true) => (e, a, o, cb, ctx) => {
  const go = () => cb(null, probeOut(e, ctx, over))
  if (delay) setImmediate(go)
  else go()
}

const live = []

function setup(over = {}, { configure = [], env, exec } = {}) {
  const ctx = { calls: [], children: [], timers: [], logs: [], exists: [], fsCalls: [], execCalls: [], links: new Map(), dirs: new Set() }
  ctx.exec = exec ?? probing()
  const present = new Set([EXE, path.posix.join(WORKER, 'jarvis_backend', '__main__.py')])
  ctx.present = present
  const realpathFake = (p) => {
    ctx.fsCalls.push(['realpath', p])
    const real = ctx.links.get(p) ?? p
    if (!present.has(p) && !ctx.links.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return real
  }
  const backend = createPythonBackend({
    enabled: true,
    isPackaged: false,
    workerDir: WORKER,
    platform: 'linux',
    env: env ?? { PATH: '/opt/fake/bin', JARVIS_PYTHON_EXE: EXE, ANTHROPIC_API_KEY: CANARY, HOME: '/home/x' },
    existsSync: (p) => (ctx.exists.push(p), present.has(p)),
    realpathSync: realpathFake,
    realpathNativeSync: realpathFake, // win32 resolves through realpath.native
    lstatSync: (p) => ({ isDirectory: () => !String(p).endsWith('.py'), isFile: () => String(p).endsWith('.py'), isSymbolicLink: () => false }),
    statSync: (p) => {
      ctx.fsCalls.push(['stat', p])
      return { isFile: () => !ctx.dirs.has(p), dev: 1, ino: 2, size: 3 }
    },
    execFileImpl: (exe, args, opts, cb) => {
      ctx.execCalls.push({ exe, args, opts })
      return ctx.exec(exe, args, opts, cb, ctx)
    },
    spawnImpl: (exe, args, opts) => {
      ctx.calls.push({ exe, args, opts })
      const child = fakeChild(ctx.children.length)
      ctx.children.push(child)
      configure[ctx.children.length - 1]?.(child)
      return child
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false, fired: false }
      ctx.timers.push(t)
      return t
    },
    clearTimer: (t) => {
      if (t) t.cleared = true
    },
    log: (level, message) => ctx.logs.push(`${level}: ${message}`),
    idFactory: (n) => `id-${n}`,
    timeoutMs: 1000,
    startupTimeoutMs: 2000,
    graceMs: 1500,
    ...over,
  })
  ctx.backend = backend
  ctx.fire = (ms) => {
    const t = ctx.timers.filter((x) => !x.cleared && !x.fired && x.ms === ms).at(-1)
    assert.ok(t, `no live timer of ${ms}ms`)
    t.fired = true
    t.fn()
  }
  ctx.fireAll = () => {
    for (const t of ctx.timers.filter((x) => !x.cleared && !x.fired)) {
      t.fired = true
      t.fn()
    }
  }
  live.push(ctx)
  return ctx
}

async function ready(over, opts) {
  const ctx = setup(over, opts)
  const res = await ctx.backend.start()
  assert.deepEqual(res, { ok: true })
  return ctx
}

afterEach(async () => {
  for (const ctx of live.splice(0)) {
    ctx.children.forEach((c) => (c.dieOnKill = true))
    const p = ctx.backend.stop().catch(() => {})
    await flush()
    ctx.fireAll()
    await Promise.race([p, flush()])
  }
})

const rejects = async (promise, code) => {
  const err = await promise.then(
    () => assert.fail('expected rejection'),
    (e) => e,
  )
  assert.equal(err.code, code)
  return err
}

describe('feature flag and refusal', () => {
  test('disabled: no spawn, no lookup, state disabled', async () => {
    for (const enabled of [false, undefined, '1', 1, 'true']) {
      const ctx = setup({ enabled })
      assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'disabled' })
      assert.equal(ctx.calls.length, 0)
      assert.equal(ctx.exists.length, 0)
      assert.equal(ctx.backend.state().status, 'disabled')
      await rejects(ctx.backend.health(), 'not_ready')
    }
  })

  test('packaged app refuses without spawning or looking for an interpreter', async () => {
    const ctx = setup({ isPackaged: true, loadPin: () => null })
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'packaged' })
    assert.equal(ctx.calls.length, 0)
    assert.equal(ctx.exists.length, 0)
  })

  test('win32 without JARVIS_PYTHON_EXE refuses and never searches PATH', async () => {
    const ctx = setup(
      { platform: 'win32', workerDir: 'C:\\repo\\python\\src' },
      { env: { PATH: 'C:\\Windows;C:\\Python312', SystemRoot: 'C:\\Windows' } },
    )
    ctx.present.add('C:\\repo\\python\\src\\jarvis_backend\\__main__.py')
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'no_interpreter' })
    assert.equal(ctx.calls.length, 0)
    assert.equal(ctx.exists.filter((p) => /python/i.test(p) && !/jarvis_backend/.test(p)).length, 0)
  })

  test('wsl.exe, bash, cmd, \\\\wsl paths and relative or missing interpreters are refused', async () => {
    const bad = [
      ['linux', '/mnt/c/Windows/System32/wsl.exe'],
      ['win32', 'C:\\Windows\\System32\\wsl.exe'],
      ['win32', '\\\\wsl$\\Ubuntu\\usr\\bin\\python3'],
      ['win32', '\\\\wsl.localhost\\Ubuntu\\usr\\bin\\python3'],
      ['linux', '/usr/bin/bash'],
      ['win32', 'C:\\Windows\\System32\\cmd.exe'],
      ['linux', 'python3'],
      ['linux', '/opt/fake/bin/does-not-exist'],
    ]
    for (const [platform, exe] of bad) {
      const winWorker = platform === 'win32' ? 'C:\\repo\\python\\src' : WORKER
      const ctx = setup({ platform, workerDir: winWorker }, { env: { PATH: '/opt/fake/bin', JARVIS_PYTHON_EXE: exe } })
      if (!exe.includes('does-not-exist')) ctx.present.add(exe)
      ctx.present.add(platform === 'win32' ? `${winWorker}\\jarvis_backend\\__main__.py` : path.posix.join(WORKER, 'jarvis_backend', '__main__.py'))
      assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'no_interpreter' }, `${platform} ${exe}`)
      assert.equal(ctx.calls.length, 0, exe)
    }
  })

  test('bad worker directories are refused', async () => {
    for (const workerDir of ['relative/dir', '\\\\wsl$\\Ubuntu\\repo\\python\\src', '/nowhere/python/src', undefined]) {
      const ctx = setup({ workerDir })
      assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'bad_worker' })
      assert.equal(ctx.calls.length, 0)
    }
  })

  test('an explicit JARVIS_PYTHON_EXE that is not usable has no fallback to PATH', async () => {
    const ctx = setup({}, { env: { PATH: '/opt/fake/bin', JARVIS_PYTHON_EXE: '/missing/python3' } })
    ctx.present.add('/opt/fake/bin/python3')
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'no_interpreter' })
    assert.equal(ctx.calls.length, 0)
  })

  test('requests before start or after failure reject not_ready', async () => {
    const ctx = setup()
    await rejects(ctx.backend.health(), 'not_ready')
    await rejects(ctx.backend.validateSnapshot({}), 'not_ready')
  })

  test('python older than 3.11 is unhealthy: worker killed, state failed', async () => {
    const ctx = setup({}, {
      configure: [(c) => (c.script = (m, ch) => ch.reply({ id: m.id, ok: true, result: { status: 'ok', python: '3.10.9', protocol: 1 } }))],
    })
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'unhealthy' })
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
    assert.equal(ctx.backend.state().status, 'failed')
  })

  test('spawn failures: thrown spawn and error event both give spawn_failed', async () => {
    const thrown = setup({ spawnImpl: () => { throw new Error('boom') } })
    assert.deepEqual(await thrown.backend.start(), { ok: false, reason: 'spawn_failed' })
    const evented = setup({}, {
      configure: [(c) => { c.script = () => {}; setImmediate(() => c.emit('error', new Error('ENOENT'))) }],
    })
    assert.deepEqual(await evented.backend.start(), { ok: false, reason: 'spawn_failed' })
    assert.equal(evented.backend.state().status, 'failed')
  })
})

describe('startup and requests', () => {
  test('successful startup sends one health request and is ready', async () => {
    const ctx = await ready()
    assert.equal(ctx.calls.length, 1)
    assert.deepEqual(ctx.children[0].written.map((m) => m.method), ['health'])
    const s = ctx.backend.state()
    assert.equal(s.status, 'ready')
    assert.equal(s.restarts, 0)
    assert.equal(s.pending, 0)
    assert.equal(s.pid, 4000)
  })

  test('startup is idempotent: a second start() does not spawn again', async () => {
    const ctx = await ready()
    await ctx.backend.start()
    assert.equal(ctx.calls.length, 1)
  })

  test('health request returns the worker result', async () => {
    const ctx = await ready()
    assert.deepEqual(await ctx.backend.health(), { status: 'ok', python: '3.12.3', protocol: 1 })
  })

  test('valid diagnostic request sends the snapshot as params', async () => {
    const ctx = await ready()
    const snap = { dtcs: ['P0301'], battery_voltage: 12.6 }
    assert.deepEqual(await ctx.backend.validateSnapshot(snap), { echoed: true })
    const sent = ctx.children[0].written.at(-1)
    assert.equal(sent.method, 'validate_snapshot')
    assert.deepEqual(sent.params, snap)
    assert.equal(typeof sent.id, 'string')
  })

  test('multiple sequential requests resolve in order with distinct ids', async () => {
    const ctx = await ready()
    const results = []
    for (let i = 0; i < 4; i++) results.push(await ctx.backend.validateSnapshot({ n: i }))
    assert.equal(results.length, 4)
    const ids = ctx.children[0].written.map((m) => m.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  test('requests are serialised: the second is written only after the first resolves', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const a = ctx.backend.validateSnapshot({ n: 1 })
    const b = ctx.backend.validateSnapshot({ n: 2 })
    await flush()
    const sent = ctx.children[0].written.filter((m) => m.method === 'validate_snapshot')
    assert.equal(sent.length, 1)
    ctx.children[0].reply({ id: sent[0].id, ok: true, result: 'a' })
    assert.equal(await a, 'a')
    await flush()
    const sent2 = ctx.children[0].written.filter((m) => m.method === 'validate_snapshot')
    assert.equal(sent2.length, 2)
    ctx.children[0].reply({ id: sent2[1].id, ok: true, result: 'b' })
    assert.equal(await b, 'b')
  })

  test('worker error responses reject with the worker code and issues', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => m.method === 'health'
        ? defaultScript(m, ch)
        : ch.reply({ id: m.id, ok: false, error: { code: 'invalid_params', message: 'x', issues: [{ code: 'a', path: 'b', message: 'c' }] } }))],
    })
    const err = await rejects(ctx.backend.validateSnapshot({}), 'invalid_params')
    assert.deepEqual(err.issues, [{ code: 'a', path: 'b', message: 'c' }])
    assert.equal(ctx.backend.state().status, 'ready')
  })

  test('partial stdout chunks are reassembled', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        const text = `${JSON.stringify({ id: m.id, ok: true, result: { v: 42 } })}\n`
        for (let i = 0; i < text.length; i += 5) ch.stdout.write(text.slice(i, i + 5))
      })],
    })
    assert.deepEqual(await ctx.backend.validateSnapshot({}), { v: 42 })
  })

  test('multi-byte characters split across chunks survive', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        const buf = Buffer.from(`${JSON.stringify({ id: m.id, ok: true, result: { s: 'caf\u00e9 \u20ac' } })}\n`, 'utf8')
        const cut = buf.indexOf(0xc3) + 1
        ch.stdout.write(buf.subarray(0, cut))
        setImmediate(() => ch.stdout.write(buf.subarray(cut)))
      })],
    })
    assert.deepEqual(await ctx.backend.validateSnapshot({}), { s: 'caf\u00e9 \u20ac' })
  })

  test('several responses in one chunk are all delivered', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        // id-2 is this request, id-3 the next one (deterministic idFactory)
        if (m.id === 'id-2') {
          ch.stdout.write(`${JSON.stringify({ id: 'id-2', ok: true, result: 'first' })}\n${JSON.stringify({ id: 'id-3', ok: true, result: 'second' })}\n`)
        }
      })],
    })
    const a = ctx.backend.validateSnapshot({})
    const b = ctx.backend.validateSnapshot({})
    assert.equal(await a, 'first')
    assert.equal(await b, 'second')
  })

  test('unknown, null, duplicate and missing response ids are ignored', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        ch.stdout.write(`${JSON.stringify({ id: 'nope', ok: true, result: 'bad' })}\n`)
        ch.stdout.write(`${JSON.stringify({ id: null, ok: false, error: { code: 'invalid_json' } })}\n`)
        ch.stdout.write(`${JSON.stringify({ ok: true, result: 'noid' })}\n`)
        ch.reply({ id: m.id, ok: true, result: 'good' })
        ch.reply({ id: m.id, ok: true, result: 'duplicate' })
      })],
    })
    assert.equal(await ctx.backend.validateSnapshot({}), 'good')
    await flush()
    assert.equal(ctx.backend.state().status, 'ready')
    assert.deepEqual(await ctx.backend.health(), { status: 'ok', python: '3.12.3', protocol: 1 })
  })

  test('malformed worker output is ignored and the next good response still works', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        for (const junk of ['{not json', 'null', '[]', '5', '"str"', '{"id":', '\ufffd\ufffd']) ch.stdout.write(`${junk}\n`)
        ch.stdout.write(Buffer.from([0xff, 0xfe, 0x0a]))
        ch.reply({ id: m.id, ok: true, result: 'fine' })
      })],
    })
    assert.equal(await ctx.backend.validateSnapshot({}), 'fine')
    assert.equal(ctx.backend.state().status, 'ready')
  })

  test('an oversized worker line is discarded; a second one kills the worker', async () => {
    const ctx = await ready({ maxLineBytes: 200 }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        ch.stdout.write(`${'x'.repeat(500)}\n`)
        if (m.id === 'id-2') ch.reply({ id: m.id, ok: true, result: 'survived' })
      })],
    })
    assert.equal(await ctx.backend.validateSnapshot({}), 'survived')
    assert.deepEqual(ctx.children[0].killed, [])
    await rejects(ctx.backend.validateSnapshot({}), 'worker_exited')
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
  })

  test('a huge worker line streamed without a newline is discarded without growing memory', async () => {
    const ctx = await ready({ maxLineBytes: 200 }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        for (let i = 0; i < 50; i++) ch.stdout.write('y'.repeat(100))
        ch.stdout.write('\n')
        ch.reply({ id: m.id, ok: true, result: 'after-flood' })
      })],
    })
    assert.equal(await ctx.backend.validateSnapshot({}), 'after-flood')
  })

  test('stderr is capped and neither stderr nor request contents are logged', async () => {
    const ctx = await ready({ maxStderrBytes: 64 }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        ch.stderr.write(`${CANARY}${'e'.repeat(1000)}`)
        ch.reply({ id: m.id, ok: true, result: 'ok' })
      })],
    })
    await ctx.backend.validateSnapshot({ secret: CANARY })
    await flush()
    assert.deepEqual(ctx.backend.state().stderr, { bytes: CANARY.length + 1000, truncated: true, category: 'output' })
    assert.equal(ctx.backend.state().lastStderr, undefined)
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.ok(ctx.logs.length > 0)
    assert.ok(ctx.logs.every((l) => !l.includes(CANARY) && !l.includes('eeee')), ctx.logs.join('\n'))
  })

  test('too many queued requests reject busy', async () => {
    const ctx = await ready({ maxPending: 3 }, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const held = [1, 2, 3].map(() => ctx.backend.validateSnapshot({}).catch((e) => e.code))
    await rejects(ctx.backend.validateSnapshot({}), 'busy')
    ctx.children[0].emit('exit', 1, null)
    assert.deepEqual(await Promise.all(held), ['worker_exited', 'worker_exited', 'worker_exited'])
  })
})

describe('timeouts, crashes and the single restart', () => {
  test('request timeout rejects with timeout and kills the worker', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const p = ctx.backend.validateSnapshot({})
    await flush()
    ctx.fire(1000)
    await rejects(p, 'timeout')
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
  })

  test('worker crash rejects the pending request with worker_exited', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const p = ctx.backend.validateSnapshot({})
    await flush()
    ctx.children[0].emit('exit', 1, null)
    await rejects(p, 'worker_exited')
  })

  test('every pending and queued request is rejected on exit and none are left', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const all = [1, 2, 3].map(() => ctx.backend.validateSnapshot({}).then(() => 'resolved', (e) => e.code))
    await flush()
    assert.equal(ctx.backend.state().pending, 3)
    ctx.children[0].emit('exit', 1, null)
    assert.deepEqual(await Promise.all(all), ['worker_exited', 'worker_exited', 'worker_exited'])
    await flush() // the only thing still pending is the restarted worker own health check
    assert.ok(ctx.backend.state().pending <= 1)
  })

  test('exactly one restart after a crash, then failed with no further spawns', async () => {
    const ctx = await ready()
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.calls.length, 2)
    assert.equal(ctx.backend.state().status, 'ready')
    assert.equal(ctx.backend.state().restarts, 1)
    assert.equal(await ctx.backend.validateSnapshot({}).then(() => 'ok'), 'ok')
    ctx.children[1].emit('exit', 1, null)
    await flush()
    ctx.fireAll()
    await flush()
    assert.equal(ctx.calls.length, 2)
    assert.equal(ctx.backend.state().status, 'failed')
    await rejects(ctx.backend.health(), 'not_ready')
    await flush()
    assert.equal(ctx.calls.length, 2)
  })

  test('the restart budget also counts a timeout kill as the first failure', async () => {
    const silent = (c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))
    const ctx = await ready({}, { configure: [silent, silent] })
    const first = ctx.backend.validateSnapshot({})
    await flush()
    ctx.fire(1000)
    await rejects(first, 'timeout')
    await flush()
    assert.equal(ctx.calls.length, 2)
    assert.equal(ctx.backend.state().status, 'ready')
    const second = ctx.backend.validateSnapshot({})
    await flush()
    ctx.fire(1000)
    await rejects(second, 'timeout')
    await flush()
    ctx.fireAll()
    await flush()
    assert.equal(ctx.calls.length, 2)
    assert.equal(ctx.backend.state().status, 'failed')
    assert.equal(ctx.backend.state().restarts, 1)
  })

  test('a restart whose worker is unhealthy ends failed without a third spawn', async () => {
    const ctx = await ready({}, { configure: [null, (c) => (c.script = () => {})].map((f) => f ?? (() => {})) })
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.calls.length, 2)
    ctx.fire(2000)
    await flush()
    ctx.fireAll()
    await flush()
    assert.equal(ctx.calls.length, 2)
    assert.equal(ctx.backend.state().status, 'failed')
  })

  test('a crash before ever becoming ready is not restarted', async () => {
    const ctx = setup({}, { configure: [(c) => { c.script = () => {}; setImmediate(() => c.emit('exit', 1, null)) }] })
    const res = await ctx.backend.start()
    assert.equal(res.ok, false)
    await flush()
    assert.equal(ctx.calls.length, 1)
    assert.equal(ctx.backend.state().status, 'failed')
  })
})

describe('clean shutdown', () => {
  test('stop sends shutdown, ends stdin, resolves on exit, without SIGKILL', async () => {
    const ctx = await ready()
    await ctx.backend.stop()
    const c = ctx.children[0]
    assert.equal(c.written.at(-1).method, 'shutdown')
    assert.equal(c.stdinEnded, true)
    assert.deepEqual(c.killed, [])
    assert.equal(ctx.backend.state().status, 'stopped')
    assert.equal(ctx.calls.length, 1)
  })

  test('SIGKILL after the grace period when the worker will not exit', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.exitOnShutdown = false)] })
    let done = false
    const p = ctx.backend.stop().then(() => (done = true))
    await flush()
    assert.equal(done, false)
    assert.deepEqual(ctx.children[0].killed, [])
    ctx.fire(1500)
    await p
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
  })

  test('stop is idempotent and never restarts the worker', async () => {
    const ctx = await ready()
    const a = ctx.backend.stop()
    const b = ctx.backend.stop()
    await Promise.all([a, b])
    await ctx.backend.stop()
    await flush()
    assert.equal(ctx.calls.length, 1)
    assert.equal(ctx.children[0].written.filter((m) => m.method === 'shutdown').length, 1)
    assert.equal(ctx.backend.state().restarts, 0)
  })

  test('requests during and after stop reject stopped; start after stop does not spawn', async () => {
    const ctx = await ready()
    const s = ctx.backend.stop()
    await rejects(ctx.backend.health(), 'stopped')
    await s
    await rejects(ctx.backend.health(), 'stopped')
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'stopped' })
    assert.equal(ctx.calls.length, 1)
  })

  test('stop rejects a pending request with stopped', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })
    const p = ctx.backend.validateSnapshot({})
    await flush()
    const s = ctx.backend.stop()
    await rejects(p, 'stopped')
    ctx.fireAll()
    await s
  })

  test('stop with no worker (never started, disabled, failed) resolves immediately', async () => {
    await setup().backend.stop()
    await setup({ enabled: false }).backend.stop()
    const failed = setup({ isPackaged: true, loadPin: () => null })
    await failed.backend.start()
    await failed.backend.stop()
  })

  test('a worker that crashes while stopping is not restarted', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.exitOnShutdown = false)] })
    const s = ctx.backend.stop()
    await flush()
    ctx.children[0].emit('exit', 1, null)
    await s
    await flush()
    assert.equal(ctx.calls.length, 1)
  })

  test('stop always settles within bounded time when the child emits error (no exit)', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.exitOnShutdown = false)] })
    let done = false
    const s = ctx.backend.stop().then(() => (done = true))
    await flush()
    ctx.children[0].emit('error', new Error('EPERM'))
    await flush()
    ctx.fireAll()
    await flush()
    ctx.fireAll()
    await flush()
    assert.equal(done, true, 'stop() never settled after an error event with no exit')
    void s
  })

  test('stop always settles within bounded time when the child ignores SIGKILL', async () => {
    const ctx = await ready({}, { configure: [(c) => { c.exitOnShutdown = false; c.dieOnKill = false }] })
    let done = false
    ctx.backend.stop().then(() => (done = true))
    await flush()
    ctx.fireAll() // grace timer: SIGKILL is sent
    await flush()
    ctx.fireAll() // any follow-up timer a bounded stop() would arm
    await flush()
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
    assert.equal(done, true, 'stop() never settled although the child never exits after SIGKILL')
  })

  const unmatched = (ctx) => ctx.logs.filter((l) => l.includes('unmatched'))
  const lingeringWorker = { configure: [(c) => (c.exitOnShutdown = false)] }

  test('a normal shutdown reply is expected and logs no "unmatched"', async () => {
    const ctx = await ready()
    await ctx.backend.stop()
    await flush()
    assert.equal(ctx.children[0].written.at(-1).method, 'shutdown')
    assert.deepEqual(unmatched(ctx), [])
  })

  test('an unrelated unknown id during shutdown still warns', async () => {
    const ctx = await ready({}, lingeringWorker)
    const s = ctx.backend.stop()
    await flush()
    ctx.children[0].reply({ id: 'someone-else', ok: true, result: {} })
    await flush()
    assert.equal(unmatched(ctx).length, 1)
    ctx.fireAll()
    await s
  })

  test('the shutdown id is accepted only once: a duplicate reply warns', async () => {
    const ctx = await ready({}, lingeringWorker)
    const s = ctx.backend.stop()
    await flush()
    const id = ctx.children[0].written.at(-1).id
    assert.deepEqual(unmatched(ctx), []) // the scripted reply was accepted
    ctx.children[0].reply({ id, ok: true, result: {} })
    await flush()
    assert.equal(unmatched(ctx).length, 1)
    ctx.fireAll()
    await s
  })

  test('a restarted worker still warns for stale ids and accepts only its shutdown reply', async () => {
    const ctx = await ready({}, { configure: [() => {}, (c) => (c.exitOnShutdown = false)] })
    const old = ctx.children[0]
    const staleId = old.written[0].id
    old.emit('exit', 1, null)
    await flush()
    assert.equal(ctx.backend.state().status, 'ready')
    const current = ctx.children[1]
    current.reply({ id: staleId, ok: true, result: {} })
    assert.equal(unmatched(ctx).length, 1)
    const s = ctx.backend.stop()
    await flush()
    assert.equal(unmatched(ctx).length, 1)
    const id = current.written.at(-1).id
    assert.notEqual(id, staleId)
    current.reply({ id, ok: true, result: {} })
    assert.equal(unmatched(ctx).length, 2)
    ctx.fireAll()
    await s
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'stopped' })
  })
})

describe('stopWithin', () => {
  test('a synchronous cap clears its returned handle; null timer options still resolve', async () => {
    const { settleWithin } = require('./lib/python-backend.cjs')
    const cleared = []
    await settleWithin(() => Promise.reject(new Error('late')), 50, {
      setTimer: (fn) => { fn(); return 7 }, clearTimer: (handle) => cleared.push(handle),
    })
    assert.deepEqual(cleared, [7])
    await settleWithin(() => Promise.resolve(), 50, null)
  })

  test('the default quit cap is 1500ms and Promise.all accepts an absent backend', async () => {
    const ctx = await ready()
    await ctx.backend.stopWithin()
    assert.ok(ctx.timers.some((t) => t.ms === 1500 && t.cleared))
    await Promise.all([Promise.resolve(), Promise.resolve(), undefined])
  })

  test('settleWithin resolves even when timer creation or cleanup throws', async () => {
    const { settleWithin } = require('./lib/python-backend.cjs')
    let called = 0
    await settleWithin(() => { called++; return Promise.reject(new Error('late')) }, 50, {
      setTimer: () => { throw new Error('timer') }, clearTimer: () => {},
    })
    assert.equal(called, 1)
    await settleWithin(() => Promise.resolve(), 50, {
      setTimer: () => 1, clearTimer: () => { throw new Error('cleanup') },
    })
    await flush() // any unhandled background rejection fails the test runner
  })

  test('settleWithin handles a rejection after its cap and clears only once', async () => {
    const { settleWithin } = require('./lib/python-backend.cjs')
    let cap, rejectStop, clears = 0
    const p = settleWithin(() => new Promise((_, reject) => { rejectStop = reject }), 50, {
      setTimer: (fn) => { cap = fn; return 1 }, clearTimer: () => { clears++ },
    })
    cap()
    await p
    rejectStop(new Error('after cap'))
    await flush()
    assert.equal(clears, 1)
  })

  test('a normal worker resolves without a kill and clears the cap timer', async () => {
    const ctx = await ready()
    await ctx.backend.stopWithin(300)
    assert.deepEqual(ctx.children[0].killed, [])
    const cap = ctx.timers.filter((t) => t.ms === 300)
    assert.equal(cap.length, 1)
    assert.equal(cap[0].cleared, true)
    assert.equal(ctx.backend.state().status, 'stopped')
  })

  test('a worker ignoring shutdown: the cap resolves first, the hard kill still follows', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.exitOnShutdown = false)] })
    let done = false
    const p = ctx.backend.stopWithin(300).then(() => (done = true))
    await flush()
    assert.equal(done, false)
    ctx.fire(300)
    await p
    assert.equal(ctx.backend.state().status, 'stopping')
    assert.deepEqual(ctx.children[0].killed, [])
    ctx.fire(1500)
    await flush()
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
    ctx.fireAll()
  })

  test('a disabled backend resolves immediately', async () => {
    await setup({ enabled: false }).backend.stopWithin(300)
  })

  test('settleWithin resolves for rejecting, throwing and never-settling functions', async () => {
    const { settleWithin } = require('./lib/python-backend.cjs')
    const timers = []
    const hooks = { setTimer: (fn, ms) => (timers.push({ fn, ms, cleared: false }), timers.at(-1)), clearTimer: (t) => (t.cleared = true) }
    await settleWithin(() => Promise.reject(new Error('x')), 50, hooks)
    await settleWithin(() => { throw new Error('sync') }, 50, hooks)
    assert.ok(timers.every((t) => t.cleared))
    let done = false
    const p = settleWithin(() => new Promise(() => {}), 50, hooks).then(() => (done = true))
    await flush()
    assert.equal(done, false)
    timers.at(-1).fn()
    await p
    assert.equal(done, true)
  })
})

describe('spawn safety', () => {
  test('exact executable, argv, options and minimal environment, no shell', async () => {
    const ctx = await ready()
    const { exe, args, opts } = ctx.calls[0]
    assert.equal(exe, EXE)
    assert.ok(path.isAbsolute(exe))
    assert.deepEqual(args, PY_ARGV)
    assert.ok(Array.isArray(args))
    assert.ok(!opts.shell, 'shell must be false or absent')
    assert.equal(opts.cwd, WORKER)
    assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'pipe'])
    assert.equal(opts.windowsHide, true)
    assert.deepEqual(Object.keys(opts.env).sort(), ['PATH', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONUNBUFFERED'])
    assert.equal(opts.env.PYTHONDONTWRITEBYTECODE, '1')
    assert.ok(!JSON.stringify(opts.env).includes(CANARY))
    assert.equal(opts.env.ANTHROPIC_API_KEY, undefined)
    assert.equal(opts.env.HOME, undefined)
    assert.ok(!args.includes('-c'))
  })

  test('win32 passes only SystemRoot extra and an absolute exe', async () => {
    const winExe = 'C:\\Tools\\Python312\\python.exe'
    const winWorker = 'C:\\repo\\python\\src'
    const ctx = setup({ platform: 'win32', workerDir: winWorker }, {
      env: { PATH: 'C:\\Windows', SystemRoot: 'C:\\Windows', JARVIS_PYTHON_EXE: winExe, ANTHROPIC_API_KEY: CANARY, USERPROFILE: 'C:\\Users\\x' },
    })
    ctx.present.add(winExe)
    ctx.present.add(`${winWorker}\\jarvis_backend\\__main__.py`)
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    const { exe, args, opts } = ctx.calls[0]
    assert.equal(exe, winExe)
    assert.deepEqual(args, PY_ARGV)
    assert.ok(!opts.shell)
    assert.deepEqual(Object.keys(opts.env).sort(), ['PATH', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONUNBUFFERED', 'SystemRoot'])
  })

  test('pythonPath option takes precedence over JARVIS_PYTHON_EXE', async () => {
    const other = '/opt/other/python3.12'
    const ctx = setup({ pythonPath: other })
    ctx.present.add(other)
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    assert.equal(ctx.calls[0].exe, other)
  })

  test('on non-win32 without JARVIS_PYTHON_EXE the PATH is scanned and an absolute path is spawned', async () => {
    const ctx = setup({}, { env: { PATH: 'relative/bin:/usr/local/bin:/usr/bin', ANTHROPIC_API_KEY: CANARY } })
    ctx.present.add('/usr/bin/python3')
    ctx.present.add('relative/bin/python3')
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    assert.equal(ctx.calls[0].exe, '/usr/bin/python3')
  })

  test('no stdout or error output ever reaches the log verbatim from the worker', async () => {
    const ctx = await ready()
    ctx.children[0].stdout.write(`${CANARY}\n`)
    await flush()
    assert.ok(ctx.logs.every((l) => !l.includes(CANARY)))
  })
})

describe('main.cjs wiring (static)', () => {
  const main = readFileSync(path.join(HERE, 'main.cjs'), 'utf8')

  test('python-backend.cjs is required once, only inside the JARVIS_PYTHON_BACKEND === "1" guard', () => {
    const hits = [...main.matchAll(/python-backend\.cjs/g)]
    assert.equal(hits.length, 1)
    const idx = hits[0].index
    const guard = main.lastIndexOf("process.env.JARVIS_PYTHON_BACKEND === '1'", idx)
    assert.ok(guard !== -1, 'guard not found before the require')
    assert.ok(idx - guard < 120, 'require is not directly guarded')
    assert.ok(/\?\s*require\(/.test(main.slice(guard, idx + 40)), 'require must be the true branch of the ternary')
    assert.ok(/:\s*null/.test(main.slice(idx, idx + 600)), 'false branch must be null')
    assert.ok(!/^(const|let|var)\s.*require\(['"]\.\/lib\/python-backend/m.test(main), 'no top-level require')
  })

  test('the flag is compared strictly and is the only way to enable it', () => {
    const code = main.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    assert.equal([...code.matchAll(/JARVIS_PYTHON_BACKEND/g)].length, 1)
    assert.ok(main.includes("JARVIS_PYTHON_BACKEND === '1'"))
    assert.ok(/isPackaged:\s*app\.isPackaged/.test(main))
  })

  test('a bounded stopWithin() is called in the before-quit handler', () => {
    const start = main.indexOf("app.on('before-quit'")
    assert.ok(start !== -1)
    const end = main.indexOf('\n  })', start)
    const body = main.slice(start, end)
    assert.ok(body.includes('pythonBackend?.stopWithin('))
    assert.ok(!body.includes('pythonBackend?.stop().catch'))
  })

  test('the bridge is not exposed to the preload or renderer', () => {
    for (const f of ['preload.cjs', 'always-ready-preload.cjs']) {
      assert.ok(!/python/i.test(readFileSync(path.join(HERE, f), 'utf8')), f)
    }
  })
})


/* ===================== regression suite ===================== */

const BAD_START = (reason) => ({ ok: false, reason })
const silentValidate = (m, ch) => m.method === 'health' && defaultScript(m, ch)
const winSetup = (exe, over = {}, env = {}) => {
  const workerDir = 'C:\\repo\\python\\src'
  const ctx = setup({ platform: 'win32', workerDir, ...over }, { env: { PATH: 'C:\\Windows;C:\\Python312', SystemRoot: 'C:\\Windows', JARVIS_PYTHON_EXE: exe, ...env } })
  ctx.present.add(exe)
  ctx.present.add(`${workerDir}\\jarvis_backend\\__main__.py`)
  return ctx
}
const noSpawnNoProbe = (ctx, label) => {
  assert.equal(ctx.calls.length, 0, `${label}: spawned`)
  assert.equal(ctx.execCalls.length, 0, `${label}: preflight ran`)
}
const withinTick = (promise) =>
  Promise.race([promise.then(() => 'resolved', (e) => e.code), new Promise((r) => setImmediate(() => r('not-immediate')))])

describe('interpreter validation', () => {
  test('a symlink named python3 that resolves to bash is refused (canonical path is checked)', async () => {
    const ctx = setup()
    ctx.links.set(EXE, '/bin/bash')
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'symlink to bash')
    assert.ok(ctx.fsCalls.some(([k, p]) => k === 'realpath' && p === EXE), 'realpath was never consulted')
  })

  test('canonical targets that are shells, nodes, wsl or not python-named are refused; the configured name is checked too', async () => {
    for (const target of ['/usr/bin/zsh', '/usr/bin/node', '/usr/bin/sh', '/usr/bin/dash', '/mnt/c/Windows/System32/wsl.exe', '/usr/bin/perl']) {
      const ctx = setup()
      ctx.links.set(EXE, target)
      assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'), target)
      noSpawnNoProbe(ctx, target)
    }
    // configured name is a shell although it resolves to a real python: still refused
    const ctx = setup({}, { env: { PATH: '/x', JARVIS_PYTHON_EXE: '/opt/fake/bin/bash' } })
    ctx.present.add('/opt/fake/bin/bash')
    ctx.links.set('/opt/fake/bin/bash', '/usr/bin/python3')
    ctx.present.add('/usr/bin/python3')
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'bash->python')
  })

  test('the worker is spawned and preflighted from the configured path of a legitimate symlink (the canonical target is validated)', async () => {
    const ctx = setup()
    ctx.links.set(EXE, '/usr/bin/python3.12')
    assert.deepEqual(await ctx.backend.start(), { ok: true })
    assert.equal(ctx.calls[0].exe, EXE)
    assert.equal(ctx.execCalls[0].exe, EXE)
  })

  test('a directory (or any non-regular file) as interpreter is refused and never spawned', async () => {
    const ctx = setup()
    ctx.dirs.add(EXE)
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'directory')
    assert.equal(ctx.backend.state().status, 'failed')
    const viaPath = setup({}, { env: { PATH: '/opt/fake/bin' } })
    viaPath.dirs.add(EXE)
    assert.deepEqual(await viaPath.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(viaPath, 'directory on PATH')
  })

  test('a statSync that throws is a refusal, not a crash', async () => {
    const ctx = setup({ statSync: () => { throw new Error('EACCES') } })
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'stat throws')
  })

  test('win32 requires a .exe interpreter, on the configured and on the canonical path', async () => {
    const noExe = winSetup('C:\\Tools\\Python312\\python3')
    assert.deepEqual(await noExe.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(noExe, 'no .exe')
    const resolvesToNoExe = winSetup('C:\\Tools\\python.exe')
    resolvesToNoExe.links.set('C:\\Tools\\python.exe', 'C:\\Tools\\python3.bat')
    assert.deepEqual(await resolvesToNoExe.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(resolvesToNoExe, 'canonical not .exe')
    const ok = winSetup('C:\\Tools\\Python312\\python.exe')
    assert.deepEqual(await ok.backend.start(), { ok: true })
  })

  test('win32 UNC, WSL and device-namespace forms are refused', async () => {
    const forms = [
      '\\\\?\\UNC\\server\\share\\python.exe',
      '\\\\wsl$\\Ubuntu\\usr\\bin\\python.exe',
      '\\\\wsl.localhost\\Ubuntu\\usr\\bin\\python.exe',
      '\\\\server\\share\\python.exe',
      '\\\\?\\C:\\Python312\\python.exe',
      '\\\\.\\C:\\Python312\\python.exe',
    ]
    for (const exe of forms) {
      const ctx = winSetup(exe)
      assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'), exe)
      noSpawnNoProbe(ctx, exe)
    }
    const ctx = winSetup('C:\\Tools\\python.exe')
    ctx.links.set('C:\\Tools\\python.exe', '\\\\server\\share\\python.exe')
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'canonical UNC')
  })

  test('denylisted names are refused on both platforms: sh zsh powershell pwsh node bash cmd wsl', async () => {
    for (const name of ['sh', 'zsh', 'powershell', 'pwsh', 'node', 'bash', 'cmd', 'wsl']) {
      const lin = setup({}, { env: { PATH: '/x', JARVIS_PYTHON_EXE: `/usr/bin/${name}` } })
      lin.present.add(`/usr/bin/${name}`)
      assert.deepEqual(await lin.backend.start(), BAD_START('no_interpreter'), name)
      noSpawnNoProbe(lin, name)
      const win = winSetup(`C:\\Windows\\System32\\${name}.exe`)
      assert.deepEqual(await win.backend.start(), BAD_START('no_interpreter'), `${name}.exe`)
      noSpawnNoProbe(win, `${name}.exe`)
    }
  })

  test('win32 never scans PATH: no fs probing of PATH-derived candidates', async () => {
    const ctx = setup(
      { platform: 'win32', workerDir: 'C:\\repo\\python\\src' },
      { env: { PATH: 'C:\\Windows;C:\\Python312;C:\\Users\\x\\AppData\\Local\\Programs\\Python', SystemRoot: 'C:\\Windows' } },
    )
    ctx.present.add('C:\\repo\\python\\src\\jarvis_backend\\__main__.py')
    ctx.present.add('C:\\Python312\\python.exe')
    ctx.present.add('C:\\Python312\\python3.exe')
    assert.deepEqual(await ctx.backend.start(), BAD_START('no_interpreter'))
    noSpawnNoProbe(ctx, 'win32 no config')
    const probed = [...ctx.exists, ...ctx.fsCalls.map(([, p]) => p)]
    assert.deepEqual(probed.filter((p) => /python|Windows|Programs/i.test(p) && !/jarvis_backend/.test(p)), [])
    assert.equal(ctx.fsCalls.length, 0)
  })

  test('preflight: execFile, no shell, argv array, bounded timeout and buffer, minimal env', async () => {
    const ctx = await ready()
    assert.equal(ctx.execCalls.length, 1)
    const { exe, args, opts } = ctx.execCalls[0]
    assert.equal(exe, EXE)
    assert.ok(Array.isArray(args) && args.every((a) => typeof a === 'string'))
    assert.ok(!opts.shell, 'shell must be off')
    assert.ok(Number.isFinite(opts.timeout) && opts.timeout > 0 && opts.timeout <= 10000, `timeout ${opts.timeout}`)
    assert.equal(opts.maxBuffer, 2048)
    assert.equal(args[0], '-I', 'isolated mode')
    assert.equal(args[1], '-c')
    assert.equal(args.length, 3, 'only -I -c <probe>')
    assert.deepEqual(Object.keys(opts.env).sort(), ['PATH', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONUNBUFFERED'])
    assert.ok(!JSON.stringify(opts).includes(CANARY))
    assert.ok(ctx.calls.length === 1 && ctx.timers.some((t) => t.ms === 3000 + 1500), 'a guard timer of preflightTimeoutMs + graceMs must be armed')
    const custom = await ready({ preflightTimeoutMs: 250 })
    assert.equal(custom.execCalls[0].opts.timeout, 250)
    assert.ok(custom.timers.some((t) => t.ms === 250 + 1500))
  })

  test('preflight: anything but strict JSON for cpython 3.N (N>=11) naming the validated file is bad_interpreter, no spawn', async () => {
    const good = (e, c, over = {}) => JSON.parse(probeOut(e, c, over))
    const raw = (fn) => (e, a, o, cb, c) => setImmediate(() => cb(null, fn(e, c)))
    const variants = {
      'too old 3.10': (e, c) => probeOut(e, c, { minor: 10 }),
      'too old 3.9': (e, c) => probeOut(e, c, { minor: 9 }),
      'python 2': (e, c) => probeOut(e, c, { major: 2, minor: 7 }),
      'python 4': (e, c) => probeOut(e, c, { major: 4, minor: 0 }),
      pypy: (e, c) => probeOut(e, c, { impl: 'pypy' }),
      'minor as string': (e, c) => probeOut(e, c, { minor: '12' }),
      'minor fractional': (e, c) => probeOut(e, c, { minor: 12.5 }),
      'real_executable is another file (spoof)': (e, c) => probeOut(e, c, { real_executable: '/bin/bash' }),
      'non-venv base is another file (spoof)': (e, c) => probeOut(e, c, { real_base_executable: '/bin/bash' }),
      'missing field': (e, c) => { const o = good(e, c); delete o.real_executable; return JSON.stringify(o) },
      'non-string field': (e, c) => probeOut(e, c, { prefix: 5 }),
      'legacy text output': () => 'cpython 3 12\n',
      'trailing garbage': (e, c) => `${probeOut(e, c)}extra`,
      'array': () => '[]',
      null: () => 'null',
      'not json': () => 'garbage',
      empty: () => '',
      undefined: () => undefined,
    }
    for (const [name, fn] of Object.entries(variants)) {
      const ctx = setup({}, { exec: raw(fn) })
      assert.deepEqual(await ctx.backend.start(), BAD_START('bad_interpreter'), name)
      assert.equal(ctx.calls.length, 0, `spawned for ${name}`)
      assert.equal(ctx.backend.state().status, 'failed')
    }
    const accepted = {
      'minor 11': { minor: 11 },
      'minor 13': { minor: 13 },
      'venv: prefix differs, base elsewhere': { prefix: '/venv', base_prefix: '/usr', real_base_executable: '/usr/bin/python3.12' },
    }
    for (const [name, over] of Object.entries(accepted)) {
      const ctx = setup({}, { exec: probing(over) })
      assert.deepEqual(await ctx.backend.start(), { ok: true }, name)
    }
  })

  test('preflight: an execFile error, a non-zero exit, a synchronous throw or a hang is bad_interpreter, no spawn', async () => {
    for (const exec of [
      (e, a, o, cb) => setImmediate(() => cb(new Error('ENOENT'), '')),
      (e, a, o, cb, c) => setImmediate(() => cb(Object.assign(new Error('exit 1'), { code: 1 }), probeOut(e, c))),
      () => { throw new Error('sync boom') },
    ]) {
      const ctx = setup({}, { exec })
      assert.deepEqual(await ctx.backend.start(), BAD_START('bad_interpreter'))
      assert.equal(ctx.calls.length, 0)
    }
    const hang = setup({}, { exec: () => {} }) // callback never called
    let result
    const p = hang.backend.start().then((r) => (result = r))
    await flush()
    assert.equal(result, undefined, 'must wait for the guard timer')
    assert.equal(hang.backend.state().status, 'starting')
    hang.fire(3000 + 1500)
    await p
    assert.deepEqual(result, BAD_START('bad_interpreter'))
    assert.equal(hang.calls.length, 0)
    assert.equal(hang.backend.state().status, 'failed')
  })

  test('a late preflight callback after the guard fired does not spawn or change the result', async () => {
    let late
    const ctx = setup({}, { exec: (e, a, o, cb) => (late = cb) })
    const p = ctx.backend.start()
    await flush()
    ctx.fire(4500)
    assert.deepEqual(await p, BAD_START('bad_interpreter'))
    late(null, probeOut(EXE, ctx))
    await flush()
    assert.equal(ctx.calls.length, 0)
  })

  test('packaged refuses before any fs or execFile call', async () => {
    const ctx = setup({ isPackaged: true, loadPin: () => null })
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'packaged' })
    assert.deepEqual(ctx.fsCalls, [])
    assert.deepEqual(ctx.exists, [])
    noSpawnNoProbe(ctx, 'packaged')
  })

  test('stop() while the preflight is pending: no spawn afterwards', async () => {
    let cb
    const ctx = setup({}, { exec: (e, a, o, c) => (cb = c) })
    const p = ctx.backend.start()
    await flush()
    await ctx.backend.stop()
    cb(null, probeOut(EXE, ctx))
    assert.deepEqual(await p, { ok: false, reason: 'stopped' })
    assert.equal(ctx.calls.length, 0)
  })
})

describe('request size limit (UTF-8 bytes including the newline)', () => {
  const LIMIT = 65536
  // a validate_snapshot line whose total size is exactly `bytes`, padded with 2-byte characters
  const paramsForBytes = (id, bytes) => {
    const overhead = Buffer.byteLength(`${JSON.stringify({ id, method: 'validate_snapshot', params: { s: '' } })}\n`)
    const room = bytes - overhead
    return { s: 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2) }
  }
  const lineBytes = (id, params) => Buffer.byteLength(`${JSON.stringify({ id, method: 'validate_snapshot', params })}\n`)

  test('just below and exactly at the limit are sent; one byte above is rejected request_too_large', async () => {
    for (const [delta, accepted] of [[-1, true], [0, true], [1, false]]) {
      const ctx = await ready({}, { configure: [(c) => (c.script = defaultScript)] })
      const params = paramsForBytes('id-2', LIMIT + delta)
      assert.equal(lineBytes('id-2', params), LIMIT + delta)
      if (accepted) assert.deepEqual(await ctx.backend.validateSnapshot(params), { echoed: true }, `delta ${delta}`)
      else await rejects(ctx.backend.validateSnapshot(params), 'request_too_large')
      assert.equal(ctx.children[0].written.filter((m) => m.method === 'validate_snapshot').length, accepted ? 1 : 0)
    }
  })

  test('the limit counts bytes, not characters: fewer than 64K characters can be too large', async () => {
    const ctx = await ready()
    const params = { s: 'é'.repeat(LIMIT / 2 - 10) } // ~32K chars, ~64K+ bytes with overhead
    assert.ok(params.s.length < LIMIT / 2)
    assert.ok(lineBytes('id-2', params) > LIMIT)
    await rejects(ctx.backend.validateSnapshot(params), 'request_too_large')
    const emoji = { s: '😀'.repeat(LIMIT / 4) } // 4 bytes each
    await rejects(ctx.backend.validateSnapshot(emoji), 'request_too_large')
  })

  test('a newline-less body of exactly limit bytes is still too large (newline counts)', async () => {
    const ctx = await ready()
    const overhead = Buffer.byteLength(JSON.stringify({ id: 'id-2', method: 'validate_snapshot', params: { s: '' } }))
    const params = { s: 'a'.repeat(LIMIT - overhead) } // body == LIMIT, line == LIMIT + 1
    await rejects(ctx.backend.validateSnapshot(params), 'request_too_large')
  })

  test('over-limit is rejected immediately, writes nothing, leaves pending/worker/restarts alone, later requests work', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = silentValidate)] })
    const child = ctx.children[0]
    const a = ctx.backend.validateSnapshot({ n: 1 })
    await flush()
    const writtenBefore = child.written.length
    assert.equal(ctx.backend.state().pending, 1)
    const big = paramsForBytes('whatever', LIMIT * 4)
    assert.equal(await withinTick(ctx.backend.validateSnapshot(big)), 'request_too_large')
    await flush()
    assert.equal(child.written.length, writtenBefore, 'nothing may be written for a rejected request')
    assert.equal(ctx.backend.state().pending, 1)
    assert.equal(ctx.backend.state().restarts, 0)
    assert.equal(ctx.backend.state().status, 'ready')
    assert.deepEqual(child.killed, [])
    assert.equal(ctx.calls.length, 1)
    child.reply({ id: child.written.at(-1).id, ok: true, result: 'a' })
    assert.equal(await a, 'a')
    assert.deepEqual(await ctx.backend.health(), { status: 'ok', python: '3.12.3', protocol: 1 })
    assert.equal(ctx.backend.state().pending, 0)
  })

  test('a custom maxLineBytes is honoured for requests', async () => {
    const ctx = await ready({ maxLineBytes: 300 })
    await rejects(ctx.backend.validateSnapshot({ s: 'x'.repeat(400) }), 'request_too_large')
    assert.deepEqual(await ctx.backend.validateSnapshot({ s: 'x' }), { echoed: true })
  })
})

describe('stderr is never retained, logged or surfaced', () => {
  const SECRET = 'SECRET-MARKER-7731'
  const collect = () => {
    const raw = []
    return { raw, log: (...args) => raw.push(args) }
  }

  test('small stderr: counted by bytes only, marker appears nowhere', async () => {
    const sink = collect()
    const ctx = await ready({ log: sink.log }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        ch.stderr.write(`${SECRET}\n`)
        ch.reply({ id: m.id, ok: true, result: 'ok' })
      })],
    })
    await ctx.backend.validateSnapshot({})
    await flush()
    assert.deepEqual(ctx.backend.state().stderr, { bytes: SECRET.length + 1, truncated: false, category: 'output' })
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.ok(sink.raw.length > 0)
    assert.ok(!JSON.stringify(sink.raw).includes(SECRET))
    assert.ok(!JSON.stringify(ctx.backend.state()).includes(SECRET))
  })

  test('no stderr: category none, zero bytes, not truncated', async () => {
    const ctx = await ready()
    assert.deepEqual(ctx.backend.state().stderr, { bytes: 0, truncated: false, category: 'none' })
  })

  test('huge stderr (8 MB, marker split across chunks): bounded state, marker never leaks anywhere', async () => {
    const sink = collect()
    const errors = []
    const ctx = await ready({ log: sink.log }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        const half = Math.floor(SECRET.length / 2)
        ch.stderr.write(SECRET.slice(0, half))
        ch.stderr.write(SECRET.slice(half))
        const chunk = Buffer.from(`${SECRET}${'z'.repeat(65536 - SECRET.length)}`)
        for (let i = 0; i < 128; i++) ch.stderr.write(chunk)
        // the request then fails, with the worker dying noisily
      })],
    })
    const total = SECRET.length + 128 * 65536
    const p = ctx.backend.validateSnapshot({}).catch((e) => errors.push(e))
    for (let i = 0; i < 200 && ctx.backend.state().stderr.bytes < total; i++) await new Promise((r) => setImmediate(r))
    const st = ctx.backend.state()
    ctx.children[0].emit('exit', 1, null)
    await p
    await flush()
    assert.ok(!JSON.stringify(ctx.backend.state()).includes(SECRET))
    assert.deepEqual(st.stderr, { bytes: total, truncated: true, category: 'output' })
    assert.ok(!JSON.stringify(st).includes(SECRET))
    assert.ok(!JSON.stringify(sink.raw).includes(SECRET))
    assert.ok(!JSON.stringify(sink.raw).includes('zzzz'))
    assert.equal(errors.length, 1)
    for (const e of errors) assert.ok(!`${e.message} ${e.stack} ${JSON.stringify(e)} ${Object.values(e).join(' ')}`.includes(SECRET))
  })

  test('huge stderr while the worker stays alive: exact byte count, truncated, no marker', async () => {
    const sink = collect()
    const ctx = await ready({ log: sink.log, maxStderrBytes: 4096 }, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        const chunk = Buffer.from(`${SECRET}${'z'.repeat(65536 - SECRET.length)}`)
        for (let i = 0; i < 128; i++) ch.stderr.write(chunk)
        ch.reply({ id: m.id, ok: true, result: 'ok' })
      })],
    })
    assert.equal(await ctx.backend.validateSnapshot({}), 'ok')
    await flush()
    assert.deepEqual(ctx.backend.state().stderr, { bytes: 128 * 65536, truncated: true, category: 'output' })
    assert.ok(!JSON.stringify(ctx.backend.state()).includes(SECRET))
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.ok(!JSON.stringify(sink.raw).includes(SECRET))
  })

  test('rejection messages of every local failure never carry stderr', async () => {
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        ch.stderr.write(SECRET)
      })],
    })
    const p = ctx.backend.validateSnapshot({}).catch((e) => e)
    await flush()
    ctx.fire(1000)
    const err = await p
    assert.equal(err.code, 'timeout')
    assert.ok(!`${err.message}${err.stack}${JSON.stringify(err)}`.includes(SECRET))
  })
})

describe('restart error handling', () => {
  const scenarios = {
    'spawn throws on the restart': { configure: [null, () => { throw new Error('spawn boom') }], spawns: 2 },
    'preflight fails on the restart': { after: (ctx) => (ctx.exec = (e, a, o, cb) => setImmediate(() => cb(new Error('bad')))), spawns: 1 },
    'preflight reports a too-old python on the restart': { after: (ctx) => (ctx.exec = probing({ minor: 8 })), spawns: 1 },
    'execFile throws synchronously on the restart': { after: (ctx) => (ctx.exec = () => { throw new Error('exec boom') }), spawns: 1 },
    'the interpreter has vanished on the restart': { after: (ctx) => ctx.present.delete(EXE), spawns: 1 },
    'preflight hangs on the restart': { after: (ctx) => (ctx.exec = () => {}), hang: true, spawns: 1 },
  }
  for (const [name, sc] of Object.entries(scenarios)) {
    test(`${name}: no unhandled errors, each request rejected once, failed, no third spawn`, async () => {
      const events = []
      const onRej = (e) => events.push(['unhandledRejection', e])
      const onExc = (e) => events.push(['uncaughtException', e])
      process.on('unhandledRejection', onRej)
      process.on('uncaughtException', onExc)
      try {
        const configure = (sc.configure ?? []).map((f) => f ?? (() => {}))
        configure[0] = (c) => (c.script = silentValidate)
        const ctx = await ready({}, { configure })
        const outcomes = []
        const reqs = [1, 2, 3].map((n) => ctx.backend.validateSnapshot({ n }).then((v) => outcomes.push(['resolved', v]), (e) => outcomes.push([e.code])))
        await flush()
        sc.after?.(ctx)
        ctx.children[0].emit('exit', 1, null)
        await Promise.all(reqs)
        await flush()
        if (sc.hang) {
          assert.equal(ctx.backend.state().status, 'starting')
          ctx.fire(4500)
          await flush()
        }
        ctx.fireAll()
        await flush()
        await new Promise((r) => setTimeout(r, 30))
        assert.deepEqual(outcomes, [['worker_exited'], ['worker_exited'], ['worker_exited']])
        assert.equal(ctx.backend.state().status, 'failed')
        assert.equal(ctx.backend.state().pending, 0)
        assert.equal(ctx.calls.length, sc.spawns, 'no third (or extra) spawn')
        await rejects(ctx.backend.health(), 'not_ready')
        await new Promise((r) => setTimeout(r, 10))
        assert.equal(ctx.calls.length, sc.spawns)
        assert.deepEqual(events, [])
      } finally {
        process.removeListener('unhandledRejection', onRej)
        process.removeListener('uncaughtException', onExc)
      }
    })
  }
})

describe("a child that emits 'error' but never 'exit'", () => {
  test('is kept, killed with escalation, reported unconfirmed, failed, backstopped and stop() still settles', async () => {
    const before = new Set(process.listeners('exit'))
    const ctx = await ready({}, { configure: [(c) => { c.script = silentValidate; c.dieOnKill = false; c.exitOnShutdown = false }] })
    const child = ctx.children[0]
    const added = process.listeners('exit').filter((l) => !before.has(l))
    try {
      assert.ok(added.length >= 1, 'a process exit backstop must be registered while a worker runs')
      const p = ctx.backend.validateSnapshot({}).then(() => 'resolved', (e) => e.code)
      await flush()
      child.emit('error', new Error('EPERM'))
      assert.equal(await p, 'worker_exited')
      await flush()
      assert.ok(child.killed.length >= 1, 'a kill attempt must be made')
      assert.ok([undefined, 'SIGTERM'].includes(child.killed[0]), `first signal ${child.killed[0]}`)
      assert.ok(!child.killed.includes('SIGKILL'), 'SIGKILL only after the grace period')
      assert.equal(ctx.backend.state().pid, child.pid, 'the child reference must be kept')
      assert.equal(ctx.backend.state().termination, 'none')
      ctx.fire(1500)
      assert.ok(child.killed.includes('SIGKILL'))
      ctx.fire(1500) // deadline for confirmation
      assert.equal(ctx.backend.state().termination, 'unconfirmed')
      assert.equal(ctx.backend.state().status, 'failed')
      assert.equal(ctx.backend.state().pid, child.pid)
      assert.equal(ctx.calls.length, 1, 'no restart on error')
      assert.ok(process.listeners('exit').some((l) => added.includes(l)), 'backstop must stay registered')
      const killsBefore = child.killed.length
      for (const l of added) l()
      assert.ok(child.killed.length > killsBefore, 'the process-exit backstop must kill the unconfirmed worker')
      assert.equal(child.killed.at(-1), 'SIGKILL')
      // stop() settles in bounded time even though the child never exits
      let done = false
      const s = ctx.backend.stop().then(() => (done = true))
      await flush()
      ctx.fireAll()
      await flush()
      ctx.fireAll()
      await s
      assert.equal(done, true)
      assert.equal(ctx.backend.state().status, 'stopped')
      assert.equal(ctx.backend.state().termination, 'unconfirmed')
      assert.ok(process.listeners('exit').some((l) => added.includes(l)), 'backstop is kept for the unconfirmed process')
      // once it finally exits the state is confirmed clean
      child.emit('exit', null, 'SIGKILL')
      await flush()
      assert.equal(ctx.backend.state().termination, 'none')
    } finally {
      for (const l of added) process.removeListener('exit', l)
    }
  })

  test('an error from a worker that never started (no pid) is treated as gone and fails the start', async () => {
    const ctx = setup({}, { configure: [(c) => { c.pid = undefined; c.script = () => {}; setImmediate(() => c.emit('error', new Error('ENOENT'))) }] })
    assert.deepEqual(await ctx.backend.start(), BAD_START('spawn_failed'))
    assert.equal(ctx.backend.state().pid, null)
  })
})

describe('serialisation failures', () => {
  const setupBusy = () =>
    ready({}, { configure: [(c) => (c.script = (m, ch) => m.method === 'health' && defaultScript(m, ch))] })

  test('circular params, BigInt and a throwing toJSON reject invalid_params immediately without touching the queue', async () => {
    const ctx = await setupBusy()
    const child = ctx.children[0]
    const a = ctx.backend.validateSnapshot({ n: 1 })
    await flush()
    const circular = { name: 'loop' }
    circular.self = circular
    const bad = [circular, { n: 10n }, { toJSON() { throw new Error('nope') } }]
    for (const params of bad) {
      assert.equal(await withinTick(ctx.backend.validateSnapshot(params)), 'invalid_params')
      assert.equal(ctx.backend.state().pending, 1)
    }
    await flush()
    assert.equal(child.written.filter((m) => m.method === 'validate_snapshot').length, 1)
    assert.deepEqual(child.killed, [])
    assert.equal(ctx.backend.state().restarts, 0)
    child.reply({ id: child.written.at(-1).id, ok: true, result: 'a' })
    assert.equal(await a, 'a')
  })

  test('in-flight A, circular B, health C: C is still dispatched and resolves after A', async () => {
    const ctx = await setupBusy()
    const child = ctx.children[0]
    const a = ctx.backend.validateSnapshot({ n: 1 })
    await flush()
    const circular = {}
    circular.self = circular
    const b = ctx.backend.validateSnapshot(circular).then(() => 'resolved', (e) => e.code)
    const c = ctx.backend.health()
    await flush()
    assert.equal(await b, 'invalid_params')
    assert.equal(ctx.backend.state().pending, 2, 'A in flight + C queued, B never counted')
    assert.deepEqual(child.written.map((m) => m.method), ['health', 'validate_snapshot'], 'C must wait for A')
    child.reply({ id: child.written.at(-1).id, ok: true, result: 'a' })
    assert.equal(await a, 'a')
    assert.deepEqual(await c, { status: 'ok', python: '3.12.3', protocol: 1 })
    assert.deepEqual(child.written.map((m) => m.method), ['health', 'validate_snapshot', 'health'])
    assert.equal(ctx.backend.state().pending, 0)
    assert.equal(ctx.backend.state().status, 'ready')
  })

  test('with nothing in flight a rejected request does not stall the next one', async () => {
    const ctx = await ready()
    await rejects(ctx.backend.validateSnapshot({ n: 1n }), 'invalid_params')
    assert.deepEqual(await ctx.backend.health(), { status: 'ok', python: '3.12.3', protocol: 1 })
  })
})

describe('worker output flood: resource behaviour', () => {
  // Contract (python-backend.cjs): a worker line longer than maxLineBytes is discarded without being
  // retained (the buffer is dropped as soon as it exceeds the limit and everything up to the next
  // newline is ignored). One oversized line is tolerated; the SECOND one kills the worker (SIGKILL).
  // A tolerated oversized line must not disturb the stream: the next valid response is delivered.
  const gcFn = (() => {
    try {
      v8.setFlagsFromString('--expose-gc')
      return vm.runInNewContext('gc')
    } catch {
      return null
    }
  })()
  const used = () => {
    gcFn?.()
    const m = process.memoryUsage()
    return m.heapUsed + (m.arrayBuffers || 0)
  }

  test('50 MB without a newline is one discarded line: memory stays bounded, worker survives, next response delivered', async () => {
    const CHUNK = Buffer.alloc(65536, 0x79)
    const peaks = []
    let baseline = 0
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        if (m.params?.n === 'flood') {
          void (async () => {
            baseline = used()
            for (let i = 0; i < 800; i++) {
              ch.stdout.write(CHUNK)
              if (i % 50 === 49) {
                await new Promise((r) => setImmediate(r))
                peaks.push(used() - baseline)
              }
            }
            ch.stdout.write('\n')
            ch.reply({ id: m.id, ok: true, result: 'after-flood' })
          })()
        } else ch.reply({ id: m.id, ok: true, result: 'next' })
      })],
    })
    const result = await ctx.backend.validateSnapshot({ n: 'flood' })
    assert.equal(result, 'after-flood')
    assert.deepEqual(ctx.children[0].killed, [], 'a single oversized line must not kill the worker')
    assert.equal(ctx.backend.state().restarts, 0)
    assert.equal(ctx.backend.state().status, 'ready')
    assert.equal(peaks.length, 16)
    const bound = gcFn ? 16 * 1024 * 1024 : 45 * 1024 * 1024
    assert.ok(Math.max(...peaks) < bound, `memory grew by ${Math.max(...peaks)} bytes while streaming 50 MB (gc ${!!gcFn})`)
    assert.equal(await ctx.backend.validateSnapshot({ n: 'later' }), 'next')
  })

  test('a second oversized line (no newline needed to detect it) kills the worker and rejects the pending request', async () => {
    const CHUNK = Buffer.alloc(65536, 0x79)
    const ctx = await ready({}, {
      configure: [(c) => (c.script = (m, ch) => {
        if (m.method === 'health') return defaultScript(m, ch)
        for (let i = 0; i < 3; i++) ch.stdout.write(CHUNK)
        ch.stdout.write('\n') // end of the first oversized line
        for (let i = 0; i < 3; i++) ch.stdout.write(CHUNK) // second one, still unterminated
      })],
    })
    await rejects(ctx.backend.validateSnapshot({}), 'worker_exited')
    assert.deepEqual(ctx.children[0].killed, ['SIGKILL'])
  })
})


describe('races and lifecycle invariants', () => {
  const rng = (seed) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const yieldRandom = async (r) => {
    const k = Math.floor(r() * 4)
    if (k === 0) return
    if (k === 1) return Promise.resolve()
    if (k === 2) return new Promise((res) => setImmediate(res))
    await Promise.resolve()
    await Promise.resolve()
  }

  async function scenario(seed, { forceError = false, leaks = [] } = {}) {
    const r = rng(seed)
    const before = new Set(process.listeners('exit'))
    const mode = ['now', 'later', 'hang', 'fail'][Math.floor(r() * 4)]
    const exec = (e, a, o, cb, c) => {
      if (mode === 'now') cb(null, probeOut(e, c))
      else if (mode === 'later') setImmediate(() => cb(null, probeOut(e, c)))
      else if (mode === 'fail') setImmediate(() => cb(new Error('x')))
    }
    const healthMode = Math.floor(r() * 3) // 0 ok, 1 silent, 2 unhealthy
    const script = (m, ch) => {
      if (m.method === 'health') {
        if (healthMode === 1) return
        return ch.reply({ id: m.id, ok: true, result: { status: 'ok', python: healthMode === 2 ? '3.9.0' : '3.12.3', protocol: 1 } })
      }
      if (r() < 0.6) defaultScript(m, ch)
    }
    const cfg = (c) => {
      c.script = script
      c.exitOnShutdown = r() < 0.5
      c.dieOnKill = r() < 0.7
    }
    const ctx = setup({}, { exec, configure: [cfg, cfg, cfg] })
    const settled = []
    const track = (p) => {
      const rec = { n: 0 }
      settled.push(rec)
      p.then(() => rec.n++, () => rec.n++)
      return p
    }
    let stopCalls = -1
    let stopDone = false
    let stopP = null
    const doStop = () => {
      if (!stopP) {
        stopCalls = ctx.calls.length
        stopP = ctx.backend.stop().then(() => (stopDone = true))
      }
    }
    const actions = [
      () => track(ctx.backend.start()),
      () => track(ctx.backend.start()),
      () => track(ctx.backend.health()),
      () => track(ctx.backend.validateSnapshot({ n: r() })),
      () => ctx.children.at(-1)?.emit('exit', 1, null),
      () => ctx.children.at(-1)?.emit('error', new Error('boom')),
      () => ctx.fireAll(),
      doStop,
    ]
    track(ctx.backend.start()).catch(() => {})
    const steps = 4 + Math.floor(r() * 8)
    for (let i = 0; i < steps; i++) {
      await yieldRandom(r)
      const pick = forceError && i === 2 ? 5 : Math.floor(r() * actions.length)
      const out = actions[pick]()
      if (out && typeof out.catch === 'function') out.catch(() => {})
    }
    doStop()
    for (let i = 0; i < 60 && !stopDone; i++) {
      await flush()
      ctx.fireAll()
    }
    assert.ok(stopDone, `seed ${seed}: stop() never settled`)
    for (let i = 0; i < 6; i++) {
      await flush()
      ctx.fireAll()
    }
    for (const c of ctx.children) c.emit('exit', null, 'SIGKILL') // anything unconfirmed finally goes away
    await flush()
    await flush()
    const st = ctx.backend.state()
    try {
      assert.ok(settled.every((x) => x.n === 1), `seed ${seed}: promise settled ${settled.map((x) => x.n)}`)
      assert.equal(st.pending, 0, `seed ${seed}: pending`)
      assert.ok(ctx.calls.length <= 2, `seed ${seed}: ${ctx.calls.length} spawns`)
      assert.equal(ctx.calls.length, stopCalls, `seed ${seed}: spawn after stop()`)
      assert.equal(st.status, 'stopped', `seed ${seed}`)
      assert.equal(st.termination, 'none', `seed ${seed}`)
      const leaked = process.listeners('exit').filter((l) => !before.has(l))
      if (leaked.length) leaks.push(`seed ${seed} (exec ${mode}, health ${healthMode}, spawns ${ctx.calls.length})`)
    } finally {
      for (const l of process.listeners('exit').filter((x) => !before.has(x))) process.removeListener('exit', l)
    }
  }

  const guarded = async (fn) => {
    const events = []
    const a = (e) => events.push(['unhandledRejection', e])
    const b = (e) => events.push(['uncaughtException', e])
    process.on('unhandledRejection', a)
    process.on('uncaughtException', b)
    try {
      await fn()
      await new Promise((res) => setTimeout(res, 20))
      assert.deepEqual(events, [])
    } finally {
      process.removeListener('unhandledRejection', a)
      process.removeListener('uncaughtException', b)
    }
  }

  test('150 randomised interleavings of start/stop/requests/crash/error: all lifecycle invariants hold', async () => {
    await guarded(async () => {
      const leaks = []
      for (let seed = 1; seed <= 150; seed++) await scenario(seed, { leaks })
      assert.deepEqual(leaks, [], 'process exit listener left behind after child exit and stop() settled')
    })
  })

  test('100 randomised interleavings that always include an error event (no exit) before/around stop()', async () => {
    await guarded(async () => {
      const leaks = []
      for (let seed = 1000; seed < 1100; seed++) await scenario(seed, { forceError: true, leaks })
      assert.deepEqual(leaks, [], 'process exit listener left behind after child exit and stop() settled')
    })
  })

  test('stop() at each phase of start: start settles, no spawn after stop in the preflight phase, no leaked listener', async () => {
    for (const phase of ['preflight', 'health']) {
      const before = new Set(process.listeners('exit'))
      let cb
      const ctx = setup({}, {
        exec: (e, a, o, c, x) => (phase === 'preflight' ? (cb = c) : setImmediate(() => c(null, probeOut(e, x)))),
        configure: [(c) => (c.script = () => {})],
      })
      const started = ctx.backend.start()
      for (let i = 0; i < 20 && phase === 'health' && ctx.calls.length === 0; i++) await new Promise((r) => setImmediate(r))
      await flush()
      const spawnedBefore = ctx.calls.length
      const stopped = ctx.backend.stop()
      cb?.(null, probeOut(EXE, ctx))
      await flush()
      ctx.fireAll()
      await flush()
      ctx.fireAll()
      await stopped
      const res = await started
      assert.equal(res.ok, false)
      assert.equal(ctx.calls.length, spawnedBefore)
      assert.equal(ctx.backend.state().pending, 0)
      assert.deepEqual(process.listeners('exit').filter((l) => !before.has(l)), [], phase)
    }
  })

  test('stop() during a restart: no further spawn, no leaked listener, requests settled', async () => {
    const before = new Set(process.listeners('exit'))
    const ctx = await ready({}, { configure: [(c) => (c.script = silentValidate)] })
    const p = ctx.backend.validateSnapshot({}).then(() => 'resolved', (e) => e.code)
    await flush()
    ctx.exec = () => {} // restart preflight hangs
    ctx.children[0].emit('exit', 1, null)
    await flush()
    assert.equal(ctx.backend.state().status, 'starting')
    const s = ctx.backend.stop()
    await flush()
    ctx.fireAll()
    await s
    assert.equal(await p, 'worker_exited')
    assert.equal(ctx.calls.length, 1)
    assert.equal(ctx.backend.state().pending, 0)
    assert.deepEqual(process.listeners('exit').filter((l) => !before.has(l)), [])
  })

  test('two concurrent start() calls share one spawn; start() after stop() never spawns', async () => {
    const ctx = setup()
    const [a, b] = await Promise.all([ctx.backend.start(), ctx.backend.start()])
    assert.deepEqual([a, b], [{ ok: true }, { ok: true }])
    assert.equal(ctx.calls.length, 1)
    assert.equal(ctx.execCalls.length, 1)
    await ctx.backend.stop()
    assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'stopped' })
    assert.equal(ctx.calls.length, 1)
  })

  test('request() racing a crash settles exactly once and later requests are served by the restart', async () => {
    const ctx = await ready({}, { configure: [(c) => (c.script = silentValidate)] })
    const out = []
    const p = ctx.backend.validateSnapshot({}).then((v) => out.push(['ok', v]), (e) => out.push([e.code]))
    ctx.children[0].emit('exit', 1, null) // crash before the request was even written
    await p
    await flush()
    assert.deepEqual(out, [['worker_exited']])
    assert.equal(ctx.backend.state().status, 'ready')
    assert.equal(ctx.calls.length, 2)
    assert.deepEqual(await ctx.backend.validateSnapshot({}), { echoed: true })
  })
})

describe('lingering process backstop lifecycle', () => {
  test('after an unconfirmed child finally exits following stop(), the process exit listener is removed', async () => {
    const before = new Set(process.listeners('exit'))
    const ctx = await ready({}, { configure: [(c) => { c.dieOnKill = false; c.exitOnShutdown = false }] })
    const child = ctx.children[0]
    const stopP = ctx.backend.stop()
    await flush()
    ctx.fireAll()
    await flush()
    ctx.fireAll()
    await stopP
    assert.equal(ctx.backend.state().termination, 'unconfirmed')
    assert.ok(process.listeners('exit').some((l) => !before.has(l)), 'backstop must exist while the child is unconfirmed')
    child.emit('exit', null, 'SIGKILL')
    await flush()
    const leaked = process.listeners('exit').filter((l) => !before.has(l))
    try {
      assert.equal(ctx.backend.state().termination, 'none')
      assert.deepEqual(leaked, [], 'process exit backstop must be removed once the lingering child has exited')
    } finally {
      for (const l of leaked) process.removeListener('exit', l)
    }
  })

  test('same, via the error-without-exit path, then a late exit', async () => {
    const before = new Set(process.listeners('exit'))
    const ctx = await ready({}, { configure: [(c) => { c.dieOnKill = false; c.exitOnShutdown = false }] })
    const child = ctx.children[0]
    child.emit('error', new Error('EPERM'))
    await flush()
    ctx.fire(1500)
    ctx.fire(1500)
    assert.equal(ctx.backend.state().termination, 'unconfirmed')
    child.emit('exit', null, 'SIGKILL')
    await flush()
    assert.equal(ctx.backend.state().termination, 'none')
    const leaked = process.listeners('exit').filter((l) => !before.has(l))
    try {
      // not stopped yet: the bridge may keep its hook only while a worker/lingering child exists
      const stopP = ctx.backend.stop()
      await flush()
      ctx.fireAll()
      await stopP
      assert.deepEqual(process.listeners('exit').filter((l) => !before.has(l)), [], 'no backstop after stop() with no child')
    } finally {
      for (const l of [...leaked, ...process.listeners('exit').filter((x) => !before.has(x))]) process.removeListener('exit', l)
    }
  })
})

function findPython3() {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const candidate = dir && path.isAbsolute(dir) ? path.join(dir, 'python3') : ''
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

describe('real python process (skipped when python3 is unavailable)', () => {
  test('health, validate_snapshot and stop against the real worker', async (t) => {
    const exe = findPython3()
    const workerDir = path.resolve(HERE, '..', 'python', 'src')
    if (!exe || !existsSync(path.join(workerDir, 'jarvis_backend', '__main__.py'))) return t.skip('python3 or worker not found')
    try {
      execFileSync(exe, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'], { timeout: 10000 })
    } catch {
      return t.skip('python3 older than 3.11 or not runnable')
    }
    const backend = createPythonBackend({ enabled: true, isPackaged: false, workerDir, pythonPath: exe, env: { PATH: process.env.PATH }, timeoutMs: 10000, startupTimeoutMs: 15000 })
    try {
      assert.deepEqual(await backend.start(), { ok: true })
      const health = await backend.health()
      assert.equal(health.service, 'jarvis_backend')
      assert.equal(health.protocol, 1)
      const report = await backend.validateSnapshot({ dtcs: ['P0301'], battery_voltage: 12.6 })
      assert.equal(typeof report, 'object')
      const err = await backend.validateSnapshot({ dtcs: ['ZZZZZ'] }).then(() => null, (e) => e)
      assert.equal(err && err.code, 'invalid_params')
      assert.equal(backend.state().status, 'ready')
    } finally {
      await backend.stop()
    }
    assert.equal(backend.state().status, 'stopped')
  })
})

describe('worker directory must be real (real filesystem)', () => {
  const fresh = () => mkdtempSync(path.join(tmpdir(), 'jarvis-realdir-'))
  const makeWorker = (dir) => {
    mkdirSync(path.join(dir, 'jarvis_backend'), { recursive: true })
    writeFileSync(path.join(dir, 'jarvis_backend', '__main__.py'), '')
    return dir
  }
  const reasonFor = async (workerDir) => {
    const b = createPythonBackend({ enabled: true, isPackaged: false, workerDir, env: { PATH: '' } })
    const r = await b.start()
    await b.stop()
    return r.reason
  }

  test('a real worker directory passes the worker check', async () => {
    const root = fresh()
    assert.notEqual(await reasonFor(makeWorker(path.join(root, 'src'))), 'bad_worker')
  })

  test('a symlinked jarvis_backend is bad_worker', async () => {
    const root = fresh()
    const bad = makeWorker(path.join(root, 'bad_worker'))
    mkdirSync(path.join(root, 'src'))
    symlinkSync(path.join(bad, 'jarvis_backend'), path.join(root, 'src', 'jarvis_backend'), 'dir')
    assert.equal(await reasonFor(path.join(root, 'src')), 'bad_worker')
  })

  test('a symlinked workerDir is bad_worker', async () => {
    const root = fresh()
    const bad = makeWorker(path.join(root, 'bad_worker'))
    symlinkSync(bad, path.join(root, 'src'), 'dir')
    assert.equal(await reasonFor(path.join(root, 'src')), 'bad_worker')
  })

  test('a symlinked __main__.py is bad_worker', async () => {
    const root = fresh()
    const main = path.join(makeWorker(path.join(root, 'real')), 'jarvis_backend', '__main__.py')
    const src = path.join(root, 'src')
    mkdirSync(path.join(src, 'jarvis_backend'), { recursive: true })
    symlinkSync(main, path.join(src, 'jarvis_backend', '__main__.py'))
    assert.equal(await reasonFor(src), 'bad_worker')
  })

  test('win32 rejects junction-like directories before interpreter lookup', async () => {
    const workerDir = 'C:\\repo\\python\\src'
    for (const linked of [workerDir, `${workerDir}\\jarvis_backend`]) {
      const ctx = setup({
        platform: 'win32', workerDir,
        existsSync: () => true,
        lstatSync: (p) => ({ isDirectory: () => true, isSymbolicLink: () => p === linked, isFile: () => false }),
      })
      assert.deepEqual(await ctx.backend.start(), { ok: false, reason: 'bad_worker' })
      assert.equal(ctx.execCalls.length, 0)
      assert.equal(ctx.calls.length, 0)
    }
  })
})
