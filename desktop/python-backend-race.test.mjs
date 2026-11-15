import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

process.setMaxListeners(2000) // seeded runs leave unconfirmed-child exit backstops by design
const require = createRequire(import.meta.url)
const { createPythonBackend, EXPECTED_PROTOCOL } = require('./lib/python-backend.cjs')

// Fully deterministic: fake child, fake timers, manual preflight/verify, microtask-only awaits.
const EXE = '/opt/fake/bin/python3'
const WORKER = '/repo/python/src'
const MAIN = `${WORKER}/jarvis_backend/__main__.py`
const PIN = { manifestSha256: 'a'.repeat(64), protocol: 1, pythonVersion: '3.12.10' }
const GOOD_MANIFEST = { protocol: 1, package: { version: '0.1.0' } }
const ticks = async (n = 40) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

function fakeChild(i, r) {
  const c = new EventEmitter()
  Object.assign(c, { pid: 500 + i, killed: [], written: [], answered: new Set(), exited: false, dieOnKill: true })
  c.stdin = Object.assign(new EventEmitter(), { write: (line) => (c.written.push(JSON.parse(line)), true), end() {} })
  c.stdout = new EventEmitter()
  c.stderr = new EventEmitter()
  c.kill = (sig) => (c.killed.push(sig), true)
  c.die = (code = null, sig = null) => {
    if (c.exited) return
    c.exited = true
    c.emit('exit', code, sig)
    c.emit('close')
  }
  c.send = (obj) => c.stdout.emit('data', Buffer.from(`${JSON.stringify(obj)}\n`))
  c.result = (method) => {
    if (method === 'health') return r.healthFor(c)
    return method === 'shutdown' ? { status: 'shutting_down' } : { status: 'ok', warnings: [] }
  }
  c.answer = (msg, error) => {
    c.answered.add(msg.id)
    c.send(error ? { id: msg.id, ok: false, error: { code: error } } : { id: msg.id, ok: true, result: c.result(msg.method) })
  }
  c.open = () => c.written.filter((m) => !c.answered.has(m.id) && m.method !== 'shutdown')
  c.answerNext = (error) => {
    const m = c.open()[0]
    if (m) c.answer(m, error)
    return m
  }
  return c
}

function fakeProbe() {
  const p = Object.assign(new EventEmitter(), { pid: 900, exitCode: null, signalCode: null, killed: [], exited: false, ignoreKill: false })
  p.kill = (sig) => (p.killed.push(sig), true)
  p.die = () => {
    if (p.exited) return
    p.exited = true
    p.signalCode = 'SIGKILL'
    p.emit('exit', null, 'SIGKILL')
    p.emit('close')
  }
  return p
}

const PROBE = (exe, over = {}) =>
  JSON.stringify({ impl: 'cpython', major: 3, minor: 12, prefix: '/usr', base_prefix: '/usr', executable: exe, base_executable: exe, real_executable: exe, real_base_executable: exe, ...over })

function rig({ mode = 'dev', exec = 'sync', verify = 'sync', env = {}, links = {}, exe = EXE, platform, stat, backendOpts = {} } = {}) {
  const r = { timers: [], children: [], execCbs: [], execCalls: 0, verifyWaiters: [], verifyCalls: 0, logs: [], probes: [], spawns: 0, spawnAfterStop: 0, stopBegan: false, badProto: false, plainRealpath: 0, statCalls: [] }
  r.healthFor = (c) => {
    const proto = c.badProto || r.badProto ? EXPECTED_PROTOCOL + 1 : EXPECTED_PROTOCOL
    return mode === 'packaged'
      ? { status: 'ok', python: '3.12.10', protocol: proto, service: 'jarvis_backend', version: '0.1.0' }
      : { status: 'ok', python: '3.12.3', protocol: proto }
  }
  const win = platform === 'win32'
  const common = {
    enabled: true,
    platform: platform ?? (mode === 'packaged' ? 'win32' : 'linux'),
    log: (l, m) => r.logs.push(`${l}: ${m}`),
    idFactory: (n) => `id-${n}`,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false, fired: false }
      r.timers.push(t)
      return t
    },
    clearTimer: (t) => {
      if (t) t.cleared = true
    },
    spawnImpl: () => {
      r.spawns += 1
      if (r.stopBegan) r.spawnAfterStop += 1
      const c = fakeChild(r.children.length, r)
      r.children.push(c)
      return c
    },
  }
  if (mode === 'packaged') {
    const good = { ok: true, root: 'C:\\res\\python-worker', manifest: GOOD_MANIFEST }
    Object.assign(common, {
      isPackaged: true,
      resourcesPath: 'C:\\res',
      env: { SystemRoot: 'C:\\Windows', ...env },
      loadPin: () => PIN,
      integrity: {
        verifyWorker: () => {
          r.verifyCalls += 1
          if (verify === 'sync') return good
          return new Promise((res) => r.verifyWaiters.push(() => res(good)))
        },
      },
    })
  } else {
    const present = new Set([exe, MAIN, ...Object.values(links)])
    const resolve = (p) => {
      if (!present.has(p) && !(p in links)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return links[p] ?? p
    }
    Object.assign(common, {
      isPackaged: false,
      workerDir: win ? 'C:\\repo\\python\\src' : WORKER,
      env: { PATH: '/x', JARVIS_PYTHON_EXE: exe, ...env },
      existsSync: (p) => present.has(p) || p.endsWith('__main__.py'),
      realpathSync: (p) => (win ? (r.plainRealpath++, resolve(p)) : resolve(p)),
      realpathNativeSync: resolve,
      lstatSync: (p) => ({ isDirectory: () => !String(p).endsWith('.py'), isFile: () => String(p).endsWith('.py'), isSymbolicLink: () => false }),
      statSync: (p, o) => (r.statCalls.push(o), stat ? stat(p) : { isFile: () => true, dev: 1n, ino: 2n, size: 3n }),
      execFileImpl: (e, a, o, cb) => {
        r.execCalls += 1
        const out = () => PROBE(links[e] ?? e)
        if (exec === 'sync') return void cb(null, out())
        const probe = fakeProbe()
        r.probes.push(probe)
        // early: the callback fires with the process still alive (Node's 'error' path or a failed timeout kill)
        r.execCbs.push((err, early = false) => {
          if (!early) probe.die()
          cb(err ?? null, err ? '' : out())
        })
        return probe
      },
    })
  }
  r.backend = createPythonBackend({ ...common, ...backendOpts })
  r.live = () => r.timers.filter((t) => !t.cleared && !t.fired)
  r.fireAll = () => r.live().forEach((t) => ((t.fired = true), t.fn()))
  r.stop = () => {
    r.stopBegan = true
    return r.backend.stop()
  }
  return r
}

const track = (p, flag = () => false) => {
  const rec = { n: 0 }
  p.then(
    (v) => ((rec.n += 1), (rec.val = v), (rec.afterStop = flag())),
    (e) => ((rec.n += 1), (rec.err = e)),
  )
  return rec
}
// Completes a stop(): lets exits and grace timers run.
async function finish(r, stopP) {
  let done = false
  stopP.then(() => (done = true))
  for (let i = 0; i < 12 && !done; i++) {
    for (const c of r.children) if (!c.exited && c.dieOnKill && (c.killed.length || c.written.some((m) => m.method === 'shutdown'))) c.die(null, 'SIGKILL')
    for (const pr of r.probes) if (!pr.exited && !pr.ignoreKill && pr.killed.includes('SIGKILL')) pr.die()
    await ticks()
    if (done) break
    r.fireAll()
    await ticks()
  }
  assert.ok(done, 'stop() never resolved')
  await ticks()
}
const assertQuiet = (r) => {
  assert.equal(r.live().length, 0, 'timers left pending')
  for (const c of r.children) assert.ok(c.exited || (c.killed.includes('SIGKILL') && r.backend.state().termination === 'unconfirmed'), 'child neither exited nor recorded unconfirmed')
  for (const pr of r.probes) assert.ok(pr.exited || (pr.killed.includes('SIGKILL') && r.backend.state().termination === 'unconfirmed'), 'probe neither exited nor recorded unconfirmed')
  assert.equal(r.backend.state().pending, 0)
  assert.notEqual(r.backend.state().status, 'ready')
}
const STOPPED = { ok: false, reason: 'stopped' }

/* ---------------- deterministic named races ---------------- */

describe('start/stop races (named)', () => {
  test('health reply in the same tick as stop(): start is stopped, never ready', async () => {
    const r = rig()
    const s = track(r.backend.start())
    await ticks()
    const c = r.children[0]
    assert.equal(c.open()[0].method, 'health')
    c.answerNext()
    const sp = r.stop() // same synchronous turn as the reply
    assert.notEqual(r.backend.state().status, 'ready')
    await finish(r, sp)
    assert.deepEqual(s.val, STOPPED)
    assert.equal(s.n, 1)
    assertQuiet(r)
    assert.equal(r.spawnAfterStop, 0)
  })

  test('stop() during preflight: nothing spawns, late probe result is ignored, no timers', async () => {
    const r = rig({ exec: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    assert.equal(r.execCbs.length, 1)
    const sp = r.stop()
    await ticks()
    assert.equal(r.live().filter((t) => t.ms !== 1500).length, 0, 'stop() leaves the preflight guard timer behind')
    r.execCbs[0]() // the probe finishing (and exiting) after stop
    await sp
    await ticks()
    assert.deepEqual(s.val, STOPPED)
    assert.equal(r.spawns, 0)
    assertQuiet(r)
  })

  test('stop() during verify (packaged, async verify): nothing spawns', async () => {
    const r = rig({ mode: 'packaged', verify: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    assert.equal(r.verifyWaiters.length, 1)
    await r.stop()
    r.verifyWaiters[0]()
    await ticks()
    assert.deepEqual(s.val, STOPPED)
    assert.equal(r.spawns, 0)
    assertQuiet(r)
  })

  test('stop() called from inside verify (packaged, sync verify): nothing spawns', async () => {
    const r = rig({ mode: 'packaged' })
    let sp
    const calling = createPythonBackend({
      enabled: true, isPackaged: true, platform: 'win32', resourcesPath: 'C:\\res', env: {}, loadPin: () => PIN,
      spawnImpl: () => (r.spawns++, fakeChild(0, r)),
      integrity: { verifyWorker: () => ((sp = calling.stop()), { ok: true, root: 'C:\\res\\python-worker', manifest: GOOD_MANIFEST }) },
    })
    assert.deepEqual(await calling.start(), STOPPED)
    await sp
    assert.equal(r.spawns, 0)
    assert.equal(calling.state().status, 'stopped')
  })

  test('stop() during restart preflight: no second spawn', async () => {
    const r = rig({ exec: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    r.execCbs[0]()
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
    r.children[0].die(1) // crash -> one restart, parked in preflight
    await ticks()
    assert.equal(r.backend.state().restarts, 1)
    assert.equal(r.execCbs.length, 2)
    const sp = r.stop()
    r.execCbs[1]()
    await finish(r, sp)
    assert.equal(r.spawns, 1)
    assert.equal(r.backend.state().restarts, 1)
    assertQuiet(r)
  })

  test('stop() while the restarted worker is starting: the new child is killed or exited', async () => {
    const r = rig()
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
    r.children[0].die(1)
    await ticks()
    assert.equal(r.children.length, 2)
    const sp = r.stop() // second worker has been asked for health, not answered
    r.children[1].answerNext() // and answers in the same turn
    await finish(r, sp)
    assertQuiet(r)
    assert.equal(r.backend.state().restarts, 1)
    assert.ok(r.children[1].killed.length > 0 || r.children[1].exited)
  })

  test('double stop(): one promise, resolves once, state stays stopped', async () => {
    const r = rig()
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
    const a = r.stop()
    const b = r.stop()
    assert.equal(a, b)
    await finish(r, a)
    assert.equal(r.stop(), a)
    assert.equal(r.backend.state().status, 'stopped')
    assert.deepEqual(await r.backend.start(), STOPPED)
    assertQuiet(r)
  })

  test('request racing stop(): rejects stopped exactly once; late reply ignored; a request after stop is refused', async () => {
    const r = rig()
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
    const q1 = track(r.backend.request('validate_snapshot', {}))
    const q2 = track(r.backend.request('validate_snapshot', {}))
    await ticks()
    const first = r.children[0].open()[0]
    r.children[0].answer(first) // reply and stop in one turn: q1 wins, q2 is stopped
    const sp = r.stop()
    const q3 = track(r.backend.request('validate_snapshot', {}))
    await finish(r, sp)
    assert.equal(q1.n, 1)
    assert.ok(q1.val, 'the already-answered request resolves')
    assert.equal(q2.err?.code, 'stopped')
    assert.equal(q3.err?.code, 'stopped')
    r.children[0].send({ id: 'id-2', ok: true, result: {} }) // a late reply for a rejected request
    await ticks()
    assert.equal(q2.n, 1)
    assertQuiet(r)
  })
})

/* ---------------- randomized interleavings ---------------- */

const prng = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function runSeed(seed) {
  const rnd = prng(seed)
  const pick = (a) => a[Math.floor(rnd() * a.length)]
  const r = rig({ mode: rnd() < 0.35 ? 'packaged' : 'dev', exec: rnd() < 0.5 ? 'sync' : 'manual', verify: rnd() < 0.5 ? 'sync' : 'manual' })
  const starts = []
  const reqs = []
  const bad = []
  let stopP = null
  const live = () => r.children.filter((c) => !c.exited)
  const startOne = () => {
    starts.push(track(r.backend.start(), () => r.stopBegan))
  }
  const ops = {
    start: startOne,
    stop: () => {
      const p = r.stop()
      if (stopP && p !== stopP) bad.push('second stop() returned a different promise')
      stopP = p
    },
    request: () => reqs.push(track(r.backend.request('validate_snapshot', {}))),
    health: () => reqs.push(track(r.backend.health())),
    reply: () => pick([...live(), null])?.answerNext(),
    replyBad: () => {
      const c = pick([...live(), null])
      if (c) c.badProto = true
    },
    exit: () => pick([...live(), null])?.die(rnd() < 0.5 ? 1 : null, 'SIGKILL'),
    error: () => pick([...live(), null])?.emit('error', new Error('boom')),
    noKill: () => {
      const c = pick([...live(), null])
      if (c) c.dieOnKill = false
    },
    stubbornProbe: () => {
      const pr = pick([...r.probes.filter((x) => !x.exited), null])
      if (pr) pr.ignoreKill = rnd() < 0.5
    },
    fire: () => {
      const t = pick([...r.live(), null])
      if (!t) return
      t.fired = true
      t.fn()
    },
    exec: () =>
      r.execCbs.splice(0, 1).forEach((cb) => {
        const roll = rnd()
        if (roll < 0.3) cb(new Error('boom'), true) // error callback before exit/close
        else cb(roll < 0.4 ? new Error('x') : null)
      }),
    verify: () => r.verifyWaiters.splice(0, 1).forEach((f) => f()),
    replyStop: () => {
      pick([...live(), null])?.answerNext()
      ops.stop()
    },
    exitStop: () => {
      pick([...live(), null])?.die(1)
      ops.stop()
    },
    stopStart: () => {
      ops.stop()
      startOne()
    },
    idle: () => {},
  }
  const names = Object.keys(ops)
  const steps = 6 + Math.floor(rnd() * 12)
  for (let i = 0; i < steps; i++) {
    if (i === 0 || rnd() < 0.08) startOne()
    ops[pick(names)]()
    if (rnd() < 0.7) await ticks()
    if (r.stopBegan && r.backend.state().status === 'ready') bad.push(`step ${i}: ready after stop()`)
    if (r.backend.state().restarts > 1) bad.push('restart budget exceeded')
  }
  if (!stopP) ops.stop()
  await ticks()
  if (r.backend.state().status === 'ready') bad.push('ready after stop()')
  await finish(r, stopP)
  r.execCbs.splice(0).forEach((cb) => cb(null)) // late completions must not revive anything
  r.verifyWaiters.splice(0).forEach((f) => f())
  await ticks()
  for (const rec of starts) {
    if (rec.n !== 1) bad.push('a start() never settled')
    if (rec.val?.ok === true && rec.afterStop) bad.push('start resolved ok after stop')
  }
  for (const rec of reqs) if (rec.n !== 1) bad.push('a request never settled')
  if (r.spawnAfterStop) bad.push('spawned after stop()')
  if (r.spawns > 2) bad.push('more than one restart spawned')
  if (r.backend.state().restarts > 1) bad.push('restart budget exceeded')
  try {
    assertQuiet(r)
  } catch (e) {
    bad.push(e.message)
  }
  return bad
}

describe('preflight probe ownership', () => {
  const exitListeners = () => process.listeners('exit').length
  const expire = (r) => r.timers.find((t) => !t.cleared && !t.fired && t.ms === 3000 + 1500)
  const fire = (t) => ((t.fired = true), t.fn())

  test('watchdog expiry: SIGTERM then SIGKILL, start resolves bad_interpreter once, listener removed after exit', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    const probe = r.probes[0]
    assert.equal(exitListeners(), before + 1, 'a live probe is covered by the exit backstop')
    fire(expire(r))
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    assert.equal(s.n, 1)
    assert.deepEqual(probe.killed, ['SIGTERM'])
    r.fireAll() // grace passes, probe ignored SIGTERM
    assert.deepEqual(probe.killed, ['SIGTERM', 'SIGKILL'])
    assert.equal(r.backend.state().termination, 'none')
    r.fireAll() // still not gone after SIGKILL
    assert.equal(r.backend.state().termination, 'unconfirmed')
    probe.die()
    await ticks()
    assert.equal(r.backend.state().termination, 'none')
    assert.equal(exitListeners(), before, 'exit listener leaked')
    assert.equal(r.live().length, 0)
    r.execCbs[0]() // a late callback changes nothing
    await ticks()
    assert.equal(s.n, 1)
    assert.equal(r.spawns, 0)
    await finish(r, r.stop())
  })

  test('stop() after the timeout but before the probe dies kills it and waits for the exit', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    const probe = r.probes[0]
    fire(expire(r))
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    let done = false
    const sp = r.stop()
    sp.then(() => (done = true))
    await ticks()
    assert.ok(probe.killed.includes('SIGKILL'), 'stop escalates straight to SIGKILL')
    assert.equal(done, false, 'stop() must wait for the probe to exit')
    probe.die()
    await ticks()
    assert.equal(done, true)
    assert.equal(r.backend.state().termination, 'none')
    assert.equal(exitListeners(), before)
    assert.equal(r.live().length, 0)
  })

  test('stop() with a probe that never dies records unconfirmed, keeps the backstop, clears timers', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    track(r.backend.start())
    await ticks()
    const probe = r.probes[0]
    probe.ignoreKill = true
    fire(expire(r))
    await ticks()
    const sp = r.stop()
    await finish(r, sp)
    assert.equal(r.backend.state().termination, 'unconfirmed')
    assert.equal(r.live().length, 0)
    assert.equal(exitListeners(), before + 1, 'backstop stays while the probe is alive')
    probe.die()
    await ticks()
    assert.equal(exitListeners(), before)
    assert.equal(r.backend.state().termination, 'none')
  })

  test('stop() during a live preflight kills the probe and waits for it', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const s = track(r.backend.start())
    await ticks()
    const probe = r.probes[0]
    let done = false
    const sp = r.stop()
    sp.then(() => (done = true))
    await ticks()
    assert.deepEqual(s.val, STOPPED)
    assert.ok(probe.killed.includes('SIGKILL'))
    assert.equal(done, false)
    probe.die()
    await ticks()
    assert.equal(done, true)
    assert.equal(exitListeners(), before)
    assert.equal(r.live().length, 0)
  })

  test('a probe that completes normally releases the backstop', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    track(r.backend.start())
    await ticks()
    r.execCbs[0]()
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.equal(exitListeners(), before + 1, 'only the worker backstop remains')
    await finish(r, r.stop())
    assert.equal(exitListeners(), before)
  })
})

describe('probe callback is not proof of exit', () => {
  const exitListeners = () => process.listeners('exit').length
  const expire = (r) => r.timers.find((t) => !t.cleared && !t.fired && t.ms === 3000 + 1500)
  const fire = (t) => ((t.fired = true), t.fn())
  const begin = async (r) => {
    const s = track(r.backend.start())
    await ticks()
    return { s, probe: r.probes[0] }
  }

  test('error callback while alive keeps ownership, terminates, and releases only on the later exit', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const { s, probe } = await begin(r)
    r.execCbs[0](new Error('boom'), true)
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    assert.equal(s.n, 1)
    assert.deepEqual(probe.killed, ['SIGTERM'])
    assert.equal(exitListeners(), before + 1, 'backstop must stay while the probe may be alive')
    r.fireAll()
    assert.deepEqual(probe.killed, ['SIGTERM', 'SIGKILL'])
    probe.die()
    await ticks()
    assert.equal(exitListeners(), before)
    assert.equal(r.live().length, 0)
    assert.equal(r.backend.state().termination, 'none')
    await finish(r, r.stop())
  })

  test('error callback and the probe never exits: unconfirmed, backstop kept, stop() settles with no timers', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const { s, probe } = await begin(r)
    probe.ignoreKill = true
    r.execCbs[0](new Error('boom'), true)
    await ticks()
    r.fireAll()
    r.fireAll()
    assert.equal(r.backend.state().termination, 'unconfirmed')
    await finish(r, r.stop())
    assert.equal(s.n, 1)
    assert.equal(r.live().length, 0)
    assert.equal(r.backend.state().termination, 'unconfirmed')
    assert.equal(exitListeners(), before + 1)
    probe.die()
    await ticks()
    assert.equal(exitListeners(), before)
  })

  test('stop() after an early error callback kills the probe and waits for its exit', async () => {
    const r = rig({ exec: 'manual' })
    const { probe } = await begin(r)
    r.execCbs[0](new Error('boom'), true)
    await ticks()
    let done = false
    const sp = r.stop()
    sp.then(() => (done = true))
    await ticks()
    assert.ok(probe.killed.includes('SIGKILL'))
    assert.equal(done, false)
    probe.die()
    await ticks()
    assert.equal(done, true)
    assert.equal(r.live().length, 0)
  })

  test('kill() throwing on watchdog expiry still escalates to unconfirmed and keeps the backstop', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const { s, probe } = await begin(r)
    let attempts = 0
    probe.kill = () => {
      attempts += 1
      throw new Error('EPERM')
    }
    fire(expire(r))
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    assert.equal(s.n, 1)
    r.fireAll()
    r.fireAll()
    assert.ok(attempts >= 2)
    assert.equal(r.backend.state().termination, 'unconfirmed')
    assert.equal(exitListeners(), before + 1)
    await finish(r, r.stop())
    assert.equal(r.live().length, 0)
    probe.die()
    await ticks()
    assert.equal(exitListeners(), before)
  })

  test('a spawn failure with no pid is released at once: nothing to kill, no listener leak', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const { s, probe } = await begin(r)
    probe.pid = undefined
    r.execCbs[0](Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), true)
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    assert.deepEqual(probe.killed, [])
    assert.equal(exitListeners(), before)
    assert.equal(r.live().length, 0)
    await finish(r, r.stop())
  })

  test('an error event on a handle that never started releases it', async () => {
    const before = exitListeners()
    const r = rig({ exec: 'manual' })
    const { probe } = await begin(r)
    probe.pid = undefined
    probe.emit('error', new Error('spawn ENOENT'))
    await ticks()
    assert.equal(exitListeners(), before)
    await finish(r, r.stop())
  })
})

describe('start/stop races (seeded)', () => {
  test('400 seeded interleavings hold every invariant', async () => {
    const failures = []
    for (let seed = 1; seed <= 400; seed++) {
      const bad = await runSeed(seed)
      if (bad.length) failures.push(`seed ${seed}: ${[...new Set(bad)].join('; ')}`)
    }
    assert.deepEqual(failures.slice(0, 5), [])
  })
})

/* ---------------- protocol at runtime ---------------- */

describe('protocol', () => {
  test('dev: a health reply with another protocol is unhealthy and the child is killed', async () => {
    const r = rig()
    r.badProto = true
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'unhealthy' })
    assert.ok(r.children[0].killed.length > 0)
    r.stopBegan = true
    await finish(r, r.backend.stop())
  })

  test('packaged: pin protocol, manifest protocol and health protocol must all equal EXPECTED_PROTOCOL', async () => {
    const run = async (mutate) => {
      const verifyArgs = []
      const b = createPythonBackend({
        enabled: true, isPackaged: true, platform: 'win32', resourcesPath: 'C:\\res', env: {},
        loadPin: () => ({ ...PIN, ...(mutate.pin ?? {}) }),
        integrity: { verifyWorker: (a) => (verifyArgs.push(a), { ok: true, root: 'C:\\res\\python-worker', manifest: { ...GOOD_MANIFEST, ...(mutate.manifest ?? {}) } }) },
        spawnImpl: () => assert.fail('must not spawn'),
      })
      const res = await b.start()
      return { res, verifyArgs }
    }
    assert.deepEqual((await run({ pin: { protocol: 2 } })).res, { ok: false, reason: 'bad_worker' })
    const mm = await run({ manifest: { protocol: 2 } })
    assert.deepEqual(mm.res, { ok: false, reason: 'bad_worker' })
    assert.equal(mm.verifyArgs[0].expectedProtocol, EXPECTED_PROTOCOL)
    const r = rig({ mode: 'packaged' })
    r.badProto = true
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'unhealthy' })
    r.stopBegan = true
    await finish(r, r.backend.stop())
  })
})

/* ---------------- file identity ---------------- */

describe('bigint file identity', () => {
  test('stat is requested with bigint and a one-unit difference above 2^53 is a change', async () => {
    let ino = 2n ** 60n
    const r = rig({ exec: 'manual', stat: () => ({ isFile: () => true, dev: 1n, ino, size: 3n }) })
    const s = track(r.backend.start())
    await ticks()
    ino += 1n // numbers would round both to the same value
    r.execCbs[0]()
    await ticks()
    assert.deepEqual(s.val, { ok: false, reason: 'bad_interpreter' })
    assert.ok(r.statCalls.every((o) => o && o.bigint === true))
    assert.equal(r.spawns, 0)
  })

  test('a stat fake that returns plain numbers still works', async () => {
    const r = rig({ stat: () => ({ isFile: () => true, dev: 1, ino: 2, size: 3 }) })
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
    await finish(r, r.stop())
  })
})

/* ---------------- win32 dev interpreter paths ---------------- */

describe('win32 dev interpreter paths', () => {
  const winRig = (exe, links = {}) => rig({ platform: 'win32', exe, links, env: { SystemRoot: 'C:\\Windows' } })
  const refused = [
    '\\Windows\\python.exe', // drive-less rooted
    '\\\\server\\share\\python.exe',
    '//server/share/python.exe',
    '\\\\?\\C:\\Python312\\python.exe',
    '\\\\.\\C:\\python.exe',
    '\\\\wsl$\\Ubuntu\\usr\\bin\\python.exe',
    '\\\\wsl.localhost\\Ubuntu\\python.exe',
    'C:python.exe',
    'python.exe',
    'C:\\Python312\\python.exe:evil',
    'C:\\Python312.\\python.exe',
    'C:\\Python312 \\python.exe',
    'C:\\Python312\\python.exe.',
  ]
  test('configured paths that are not absolute local drive paths are refused with no probe and no spawn', async () => {
    for (const exe of refused) {
      const r = winRig(exe)
      assert.deepEqual(await r.backend.start(), { ok: false, reason: 'no_interpreter' }, exe)
      assert.equal(r.execCalls + r.spawns, 0, exe)
    }
  })

  test('canonical UNC (mapped network drive), device and drive-less results are refused', async () => {
    for (const real of ['\\\\?\\UNC\\srv\\share\\python.exe', '\\\\srv\\share\\python.exe', '\\Windows\\python.exe', '\\\\wsl.localhost\\U\\python.exe']) {
      const r = winRig('N:\\python.exe', { 'N:\\python.exe': real })
      assert.deepEqual(await r.backend.start(), { ok: false, reason: 'no_interpreter' }, real)
      assert.equal(r.execCalls + r.spawns, 0)
    }
  })

  test('normal paths and a subst drive resolved by realpath.native are accepted; plain realpath is never used', async () => {
    for (const [exe, links] of [
      ['C:\\Python312\\python.exe', {}],
      ['C:/Python312/python.exe', {}],
      ['C:\\proj\\.venv\\Scripts\\python.exe', {}],
      ['P:\\python.exe', { 'P:\\python.exe': 'C:\\Real\\python.exe' }],
      ['C:\\v\\Scripts\\python.exe', { 'C:\\v\\Scripts\\python.exe': '\\\\?\\C:\\Py312\\python.exe' }],
    ]) {
      const r = winRig(exe, links)
      const s = track(r.backend.start())
      await ticks()
      r.children[0].answerNext()
      await ticks()
      assert.deepEqual(s.val, { ok: true }, exe)
      assert.equal(r.plainRealpath, 0)
      await finish(r, r.stop())
    }
  })
})

/* ---------------- opt-in self-check ---------------- */

describe('self-check hook', () => {
  const FLAG = { JARVIS_PYTHON_BACKEND_SELFTEST: '1' }
  const lines = (r) => r.logs.filter((l) => l.includes('self-check'))
  const started = async (r) => {
    const s = track(r.backend.start())
    await ticks()
    r.children[0].answerNext()
    await ticks()
    assert.deepEqual(s.val, { ok: true })
  }

  test('flag on: health then the fictional snapshot, one content-free log line, start is not delayed', async () => {
    const r = rig({ env: FLAG })
    await started(r)
    const c = r.children[0]
    assert.equal(c.open()[0].method, 'health')
    c.answerNext()
    await ticks()
    const snap = c.open()[0]
    assert.equal(snap.method, 'validate_snapshot')
    assert.deepEqual(Object.keys(snap.params).sort(), ['battery_voltage', 'coolant_c', 'dtcs', 'engine_rpm'])
    c.answerNext()
    await ticks()
    assert.deepEqual(lines(r), ['info: python backend: self-check: health ok (python 3.12.3, protocol 1); snapshot status ok, 0 warnings'])
    await finish(r, r.stop())
    assert.equal(lines(r).length, 1)
  })

  test('flag off, or any value other than 1: no extra request and no line', async () => {
    for (const env of [{}, { JARVIS_PYTHON_BACKEND_SELFTEST: '0' }, { JARVIS_PYTHON_BACKEND_SELFTEST: 'true' }]) {
      const r = rig({ env })
      await started(r)
      assert.deepEqual(r.children[0].written.map((m) => m.method), ['health'])
      assert.equal(lines(r).length, 0)
      await finish(r, r.stop())
    }
  })

  test('failure path logs only the error code', async () => {
    const r = rig({ env: FLAG })
    await started(r)
    r.children[0].answerNext()
    await ticks()
    r.children[0].answerNext('invalid_input')
    await ticks()
    assert.deepEqual(lines(r), ['info: python backend: self-check failed: invalid_input'])
    await finish(r, r.stop())
  })

  test('runs once: a restart does not repeat it', async () => {
    const r = rig({ env: FLAG })
    await started(r)
    r.children[0].answerNext()
    await ticks()
    r.children[0].answerNext()
    await ticks()
    r.children[0].die(1)
    await ticks()
    r.children[1].answerNext()
    await ticks()
    assert.deepEqual(r.children[1].written.map((m) => m.method), ['health'])
    assert.equal(lines(r).length, 1)
    await finish(r, r.stop())
  })

  test('stop() during the self-check: stop is not delayed, one line, nothing leaks', async () => {
    const r = rig({ env: FLAG })
    await started(r)
    const sp = r.stop()
    await finish(r, sp)
    assert.deepEqual(lines(r), ['info: python backend: self-check failed: stopped'])
    assertQuiet(r)
  })
})
