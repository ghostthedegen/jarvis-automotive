import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { createPythonBackend } = require('./lib/python-backend.cjs')
const { register, CHANNEL, MAX_SNAPSHOT_BYTES } = require('./lib/diagnostics-ipc.cjs')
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


for (const scenario of ['valid', 'invalid', 'out-of-range', 'timeout', 'malformed']) {
  test(`trusted IPC through createPythonBackend fakeChild: ${scenario}`, async () => {
    const ctx = await ready({}, { configure: [(child) => {
      child.script = (msg, c) => {
        if (msg.method !== 'validate_snapshot') return defaultScript(msg, c)
        c.stderr.write(CANARY)
        if (scenario === 'timeout') {
          c.stdout.write(`${CANARY} malformed JSON\n`)
          return
        }
        const result = {
          schema_version: 1, status: scenario === 'out-of-range' ? 'warnings' : 'ok',
          dtcs: ['P0299'], missing: ['battery_voltage', 'engine_rpm'],
          readings: { coolant_c: { value: scenario === 'out-of-range' ? 500 : 90, unit: 'C', state: scenario === 'out-of-range' ? 'out_of_range' : 'ok' } },
          warnings: scenario === 'out-of-range' ? [{ code: 'out_of_range', path: 'coolant_c', message: 'check the reading or unit' }] : [],
          extra: CANARY,
        }
        c.reply(scenario === 'invalid'
          ? { id: msg.id, ok: false, error: { code: 'invalid_params', message: CANARY, issues: [{ code: 'invalid_dtc', path: 'dtcs[0]', message: 'not a valid DTC code' }] } }
          : { id: msg.id, ok: true, result: scenario === 'malformed' ? { ...result, readings: CANARY } : result })
      }
    }] })
    const handlers = new Map()
    register({ ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, isTrusted: (u) => u === 'app://jarvis', backend: ctx.backend, log: (...a) => ctx.logs.push(a) })
    const raw = { dtcs: [scenario === 'invalid' ? 'zzz' : ' p0299 '], coolant_c: scenario === 'out-of-range' ? 500 : 90 }
    const promise = handlers.get(CHANNEL)({ senderFrame: { url: 'app://jarvis' } }, raw)
    await flush()
    if (scenario === 'timeout') ctx.fire(1000)
    const result = await promise
    assert.equal(result.state, ({ valid: 'ok', invalid: 'invalid', 'out-of-range': 'warnings', timeout: 'timeout', malformed: 'malformed-reply' })[scenario])
    assert.deepEqual(ctx.children[0].written.find((m) => m.method === 'validate_snapshot').params, raw)
    if (scenario === 'valid') assert.deepEqual(result.dtcs, ['P0299'])
    if (scenario === 'invalid') assert.equal(result.issues[0].code, 'invalid_dtc')
    if (scenario === 'out-of-range') {
      assert.equal(result.readings.coolant_c.state, 'out_of_range')
      assert.equal(result.warnings[0].code, 'out_of_range')
    }
    assert.ok(!JSON.stringify(result).includes(CANARY))
    await ctx.backend.stop()
    assert.ok(!JSON.stringify(ctx.logs).includes(CANARY))
  })
}

test('4096-byte request cap rejects escaped DTCs before reaching backend', async () => {
  // JSON escaping exceeds the byte cap while count and string lengths remain valid.
  const raw = { dtcs: Array(64).fill('\u0000'.repeat(16)) }
  assert.ok(Buffer.byteLength(JSON.stringify(raw)) > MAX_SNAPSHOT_BYTES)
  let calls = 0
  const handlers = new Map()
  register({ ipcMain: { handle: (c, f) => handlers.set(c, f) }, isTrusted: () => true,
    backend: { validateSnapshot: () => { calls++; throw new Error(CANARY) } }, log: () => {} })
  assert.deepEqual(await handlers.get(CHANNEL)({ senderFrame: { url: 'app://jarvis' } }, raw), { state: 'invalid-request' })
  assert.equal(calls, 0)
})
