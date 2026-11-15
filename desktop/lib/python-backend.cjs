'use strict'
/**
 * Optional, dev-only Python diagnostics worker, supervised.
 *
 * A separate Python process (python/src/jarvis_backend, run with --serve) that
 * answers one JSON request per line on stdin/stdout. Nothing here reaches the
 * window: no preload, no IPC, no UI. It is inert unless main.cjs enables it
 * (JARVIS_PYTHON_BACKEND=1). A packaged app refuses ('packaged') unless the build
 * carried a pin (package.json key jarvisPythonWorker, JARVIS_PACK_PYTHON_WORKER=1);
 * then it runs only the hash-verified resources\python-worker (worker-integrity.cjs).
 *
 * Ownership rules:
 *   - Spawned with an explicit absolute executable and an argv array, never a
 *     shell and never a command string. WSL Python is never used from Windows.
 *   - The worker gets a minimal environment, nothing else is forwarded.
 *   - One request at a time, each with its own timeout. A worker that times
 *     out, dies, or floods stdout is considered dead and is killed.
 *   - At most ONE restart for the lifetime of this object, whatever the cause.
 *     A second failure leaves it 'failed' for good: no backoff loop.
 *   - Request and response contents are never logged. Worker stderr is never
 *     retained or logged: only a byte count, an overflow flag and a category.
 *   - The interpreter must be a regular file named like python. Its canonical
 *     (realpath) target is VALIDATED (name, denylist, file type), but the
 *     ORIGINALLY CONFIGURED path is what gets preflighted and spawned.
 *     Why: on POSIX a venv's bin/python3 is a symlink to the base interpreter.
 *     CPython finds the venv by looking for pyvenv.cfg next to (or one above)
 *     the executable path it was started with, so spawning the realpath loses
 *     the venv (sys.prefix, site-packages). On Windows the venv's
 *     Scripts\python.exe is a small redirector that reads pyvenv.cfg, so the
 *     configured path must be kept there too.
 *   - A bounded identity preflight (run isolated with -I, no shell, small
 *     JSON output, CPython >= 3.11) runs against the configured path and
 *     reports sys.executable's own realpath. The bridge requires it to equal
 *     the validated canonical path, proving the configured launcher leads to
 *     the binary that was checked. The canonical target is re-resolved and
 *     compared (path, dev, ino, size) after the preflight and again right
 *     before spawn; any change refuses the start (bad_interpreter).
 *   - Residual risk: there is no spawn-by-file-descriptor in Node, so a
 *     window of a few milliseconds remains between the last re-check and
 *     exec, and a same-user attacker who can rewrite the interpreter,
 *     pyvenv.cfg or site-packages can already run code as that user. This
 *     narrows swaps; it is not tamper-proof against the same user.
 *   - Requests are serialised and size-checked BEFORE they are registered, so an
 *     oversized or unserialisable request is rejected locally and never touches
 *     the worker, the queue or the restart budget.
 *   - stop() asks the worker to shut down, closes its stdin, and kills it
 *     after a grace period, so it cannot outlive the app.
 */

const { spawn, execFile } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const workerIntegrity = require('./worker-integrity.cjs')

// Packaged mode: a pinned, hash-verified worker under resources\python-worker.
// Executable name and argv are constants here, never read from the manifest.
const EXPECTED_PROTOCOL = 1
const PACKAGED_DIR = 'python-worker'
const PACKAGED_EXE = 'python.exe'
const PACKAGED_ARGS = ['-I', '-B', '-u', '-X', 'utf8', '-m', 'jarvis_backend', '--serve']
const PIN_KEY = 'jarvisPythonWorker'
const PIN_FIELDS = ['manifestSha256', 'protocol', 'pythonVersion']
/** The pin as pack.mjs carries it in the app's own package.json (extraMetadata), or null. */
function pinFromPackageJson(pkg) {
  const pin = pkg && typeof pkg === 'object' ? pkg[PIN_KEY] : undefined
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) return null
  const keys = Object.keys(pin).sort()
  if (keys.length !== PIN_FIELDS.length || !PIN_FIELDS.slice().sort().every((k, i) => k === keys[i])) return null
  const ok = typeof pin.manifestSha256 === 'string' && typeof pin.protocol === 'number' && typeof pin.pythonVersion === 'string'
  return ok ? { manifestSha256: pin.manifestSha256, protocol: pin.protocol, pythonVersion: pin.pythonVersion } : null
}
const loadPinDefault = (readText = (f) => require('node:fs').readFileSync(f, 'utf8')) => {
  try {
    return pinFromPackageJson(JSON.parse(readText(require('node:path').join(__dirname, '..', '..', 'package.json'))))
  } catch {
    return null
  }
}

const PY_ARGS = ['-s', '-B', '-X', 'utf8', '-m', 'jarvis_backend', '--serve']
const MAX_OVERSIZED_LINES = 2
const MIN_PYTHON = [3, 11]
// Obviously fictional, diagnostics-only snapshot for the opt-in self-check. No
// customer, registration, VIN or vehicle identity.
const SELFTEST_FIXTURE = Object.freeze({ dtcs: ['P0171', 'P0300'], battery_voltage: 12.4, coolant_c: 88, engine_rpm: 850 })
const SELFTEST_FLAG = 'JARVIS_PYTHON_BACKEND_SELFTEST'
// A local drive path: refuses drive-less rooted (\foo), UNC and device prefixes.
const LOCAL_DRIVE = /^[A-Za-z]:[\\/]/
const SAFE_CODE = /^[a-z_]{1,40}$/

const fail = (code) => Object.assign(new Error(code), { code })
const isWsl = (p) => /^[\\/]{2}wsl(\$|\.localhost)/i.test(p)
const isUnc = (p) => /^[\\/]{2}/.test(p) // \\server\share, \\?\..., \\.\..., \\wsl$, //host/...
const DENIED_NAME = /^(wsl|bash|cmd|sh|zsh|powershell|pwsh|node)(?![a-z])/i
const PYTHON_NAME = /^python(3(\.\d+)?)?(\.exe)?$/i
const PROBE_CODE =
  'import sys,os,json;print(json.dumps({"impl":sys.implementation.name,"major":sys.version_info[0],"minor":sys.version_info[1],' +
  '"prefix":sys.prefix,"base_prefix":sys.base_prefix,"executable":sys.executable,"base_executable":sys._base_executable,' +
  '"real_executable":os.path.realpath(sys.executable),"real_base_executable":os.path.realpath(sys._base_executable)}))'
const PROBE_ARGS = ['-I', '-c', PROBE_CODE]
const PROBE_MAX_BUFFER = 2048
// \\?\C:\... long-path form, only ever tolerated on a canonical (resolved) path.
const stripLongPrefix = (s) => s.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')

// Resolves when fn() settles (either way, or throws) or after ms. Never rejects.
function settleWithin(fn, ms, timers = {}) {
  return new Promise((resolve) => {
    let timer = null
    let settled = false
    let clearTimer = clearTimeout
    const done = () => {
      if (settled) return
      settled = true
      try {
        if (timer !== null) clearTimer(timer)
      } catch {
        /* timer cleanup must never prevent quit */
      }
      timer = null
      resolve()
    }
    try {
      const setTimer = timers.setTimer ?? setTimeout
      clearTimer = timers.clearTimer ?? clearTimeout
      const handle = setTimer(done, ms)
      if (settled) {
        // An injected timer may fire synchronously before returning its handle.
        try { clearTimer(handle) } catch { /* already settled */ }
      } else timer = handle
    } catch {
      done()
    }
    try {
      Promise.resolve(fn()).then(done, done)
    } catch {
      done()
    }
  })
}

function createPythonBackend({
  enabled = false,
  isPackaged = true,
  pythonPath,
  workerDir,
  env = process.env,
  resourcesPath = process.resourcesPath,
  integrity = workerIntegrity,
  loadPin = loadPinDefault,
  platform = process.platform,
  spawnImpl = spawn,
  existsSync = fs.existsSync,
  realpathSync = fs.realpathSync,
  realpathNativeSync = fs.realpathSync.native,
  statSync = fs.statSync,
  lstatSync = fs.lstatSync,
  execFileImpl = execFile,
  preflightTimeoutMs = 3000,
  log = () => {},
  timeoutMs = 5000,
  maxLineBytes = 65536,
  maxStderrBytes = 4096,
  maxPending = 32,
  graceMs = 1500,
  startupTimeoutMs = 5000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  idFactory = (n) => `jb-${n}-${crypto.randomBytes(6).toString('hex')}`,
} = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  let status = enabled === true ? 'stopped' : 'disabled'
  let child = null
  let restarts = 0
  let counter = 0
  let shutdownId = null // id of the shutdown request; its one reply is expected, not 'unmatched'
  let stopping = false
  let startPromise = null
  let stopPromise = null
  let exitHook = null
  let stderrBytes = 0 // metadata only: stderr content is never kept
  let lingering = null // a process we could not confirm dead
  let termination = 'none' // 'none' | 'unconfirmed'
  const pending = new Map() // id -> { resolve, reject, timer }
  const queue = [] // requests not yet written
  let inflight = null
  let abortPreflight = null
  let onProbeRelease = null
  const probes = new Set() // preflight probe processes not yet confirmed gone
  let selfChecked = false
  let activePin = null // packaged mode only: the pin this run started under

  const note = (level, message) => {
    try {
      log(level, `python backend: ${message}`)
    } catch {
      /* logging must never break the bridge */
    }
  }

  /* ---- paths ---- */

  // A real directory (not a symlink or junction-like link), by lstat.
  const realDir = (d) => {
    const st = lstatSync(d)
    return st.isDirectory() && !st.isSymbolicLink()
  }

  function workerOk() {
    if (typeof workerDir !== 'string' || !p.isAbsolute(workerDir) || isWsl(workerDir)) return false
    const main = p.join(workerDir, 'jarvis_backend', '__main__.py')
    try {
      if (!existsSync(main) || !realDir(workerDir) || !realDir(p.join(workerDir, 'jarvis_backend'))) return false
      const st = lstatSync(main)
      return st.isFile() && !st.isSymbolicLink()
    } catch {
      return false
    }
  }

  // Pure string checks, applied to both the configured and the canonical path.
  function acceptable(exe) {
    if (typeof exe !== 'string' || !p.isAbsolute(exe) || isWsl(exe)) return false
    if (platform === 'win32') {
      if (!LOCAL_DRIVE.test(exe) || isUnc(exe) || !/\.exe$/i.test(exe)) return false
      if (exe.slice(2).includes(':')) return false // alternate data stream / drive-relative tricks
      // Win32 silently strips trailing dots and spaces from a segment.
      if (exe.split(/[\\/]/).some((seg) => seg !== '.' && seg !== '..' && /[. ]$/.test(seg))) return false
    }
    const base = p.basename(exe)
    return !DENIED_NAME.test(base) && PYTHON_NAME.test(base)
  }

  // On win32 the canonical path comes from realpath.native (GetFinalPathNameByHandle),
  // which resolves subst drives and redirected drives; a network-mapped drive should
  // therefore come back as \\?\UNC\server\share\... and be refused by acceptable().
  // LIMITATION: mapped-network-drive detection is UNTESTED on a real mapped drive (none
  // could be created on the test machine); it relies on that OS behaviour and fails
  // closed (any UNC canonical path is refused). No drive-type probing is attempted.
  const resolveReal = (exe) => (platform === 'win32' ? stripLongPrefix(realpathNativeSync(exe)) : realpathSync(exe))
  // bigint stat (no precision loss for Windows file ids), compared as strings.
  const fileId = (real) => {
    const st = statSync(real, { bigint: true })
    return st.isFile() ? { dev: String(st.dev), ino: String(st.ino), size: String(st.size) } : null
  }

  // Returns { configured, real, dev, ino, size } for a regular, python-named
  // file, else null. The canonical target is validated; the configured path
  // is what is later preflighted and spawned (see header).
  function canonical(exe) {
    if (!acceptable(exe)) return null
    try {
      const real = resolveReal(exe)
      if (!acceptable(real)) return null
      const id = fileId(real)
      return id ? { configured: exe, real, ...id } : null
    } catch {
      return null
    }
  }

  const norm = (s) => (platform === 'win32' ? stripLongPrefix(String(s)).replace(/\//g, '\\').toLowerCase() : String(s))

  // True only if the configured path still resolves to the validated file.
  function unchanged(rec) {
    try {
      const real = resolveReal(rec.configured)
      if (norm(real) !== norm(rec.real)) return false
      const id = fileId(real)
      return !!id && id.dev === rec.dev && id.ino === rec.ino && id.size === rec.size
    } catch {
      return false
    }
  }

  function findInterpreter() {
    const chosen = pythonPath || env.JARVIS_PYTHON_EXE
    if (chosen) return canonical(chosen)
    if (platform === 'win32') return null
    for (const name of ['python3', 'python']) {
      for (const dir of String(env.PATH || '').split(p.delimiter)) {
        const rec = dir && p.isAbsolute(dir) ? canonical(p.join(dir, name)) : null
        if (rec) return rec
      }
    }
    return null
  }

  // Bounded identity check: no shell, isolated mode, tiny output, hard timeout.
  function preflight(exe) {
    return new Promise((resolve) => {
      let done = false
      let guard = null
      let rec = null
      const finish = (ok) => {
        if (done) return
        done = true
        clearTimer(guard)
        abortPreflight = null
        resolve(ok)
      }
      // stop() ends a running preflight at once (no guard timer left); it then kills the probe.
      abortPreflight = () => finish(false) // stop() kills and awaits the probe itself
      // Expiry keeps ownership of the probe: SIGTERM, then SIGKILL, until it is confirmed gone.
      guard = setTimer(() => {
        finish(false)
        terminateProbe(rec)
      }, preflightTimeoutMs + graceMs)
      const opts = { shell: false, windowsHide: true, env: minimalEnv(), timeout: preflightTimeoutMs, maxBuffer: PROBE_MAX_BUFFER, encoding: 'utf8' }
      try {
        const cp = execFileImpl(exe.configured, PROBE_ARGS, opts, (err, stdout) => {
          finish(!err && identityOk(stdout, exe))
          if (rec) probeCalledBack(rec, err)
        })
        if (!done) rec = trackProbe(cp)
      } catch {
        finish(false)
      }
    })
  }

  function trackProbe(cp) {
    if (!cp || typeof cp.kill !== 'function' || typeof cp.once !== 'function') return null // no handle to own
    const rec = { proc: cp, released: false, timers: [] }
    probes.add(rec)
    ensureHook()
    const gone = () => releaseProbe(rec)
    cp.once('exit', gone)
    cp.once('close', gone)
    cp.on?.('error', () => {
      if (cp.pid === undefined) releaseProbe(rec) // never started: nothing to wait for
    })
    return rec
  }

  // The execFile callback is NOT proof the process is gone (Node also calls it from the
  // 'error' handler or when its own timeout kill fails). Ownership ends only on a
  // confirmed exit/close, or when the process demonstrably never ran / already ended.
  function probeCalledBack(rec, err) {
    const cp = rec.proc
    const ended = (cp.exitCode ?? null) !== null || (cp.signalCode ?? null) !== null
    if (ended || cp.pid === undefined) return releaseProbe(rec)
    if (err) terminateProbe(rec) // may still be alive: SIGTERM -> SIGKILL -> unconfirmed
  }

  function releaseProbe(rec) {
    if (rec.released) return
    rec.released = true
    rec.timers.forEach(clearTimer)
    rec.timers = []
    probes.delete(rec)
    if (termination === 'unconfirmed' && !lingering && !child && probes.size === 0) termination = 'none'
    dropHook()
    onProbeRelease?.()
  }

  function killProbe(rec, sig) {
    try {
      rec.proc.kill(sig)
    } catch {
      /* already gone */
    }
  }

  function terminateProbe(rec) {
    if (!rec || rec.released || rec.terminating || stopping) return // once stopping, stop() owns the kill
    rec.terminating = true
    note('warn', 'probe terminating')
    killProbe(rec, 'SIGTERM')
    rec.timers.push(
      setTimer(() => {
        killProbe(rec, 'SIGKILL')
        rec.timers.push(
          setTimer(() => {
            if (rec.released) return
            termination = 'unconfirmed'
            note('error', 'probe exit unconfirmed after SIGKILL')
          }, graceMs),
        )
      }, graceMs),
    )
  }

  // Strict parse of the preflight JSON, then identity against the validated file.
  function identityOk(stdout, rec) {
    let r
    try {
      r = JSON.parse(String(stdout))
    } catch {
      return false
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false
    for (const k of ['impl', 'prefix', 'base_prefix', 'executable', 'base_executable', 'real_executable', 'real_base_executable']) {
      if (typeof r[k] !== 'string') return false
    }
    if (r.impl !== 'cpython' || r.major !== MIN_PYTHON[0] || !Number.isInteger(r.minor) || r.minor < MIN_PYTHON[1]) return false
    // The configured launcher must lead to the binary that was validated.
    if (norm(r.real_executable) !== norm(rec.real)) return false
    // A non-venv interpreter is its own base; a venv's base is legitimately elsewhere
    // (copies, Windows redirector), so it is only enforced when not in a venv.
    if (norm(r.prefix) === norm(r.base_prefix) && norm(r.real_base_executable) !== norm(rec.real)) return false
    return true
  }

  function minimalEnv() {
    const out = { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PATH: env.PATH || '' }
    if (platform === 'win32' && env.SystemRoot) out.SystemRoot = env.SystemRoot
    return out
  }

  /* ---- requests ---- */

  function settle(id, fn, value) {
    const entry = pending.get(id)
    if (!entry) return false
    pending.delete(id)
    clearTimer(entry.timer)
    if (inflight === id) inflight = null
    if (fn === 'resolve') entry.resolve(value)
    else entry.reject(value)
    return true
  }

  function rejectAll(code) {
    for (const id of [...pending.keys()]) settle(id, 'reject', fail(code))
    for (const item of queue.splice(0)) item.reject(fail(code))
  }

  function pump() {
    if (inflight || !child || child.terminating || queue.length === 0) return
    const item = queue.shift()
    const id = item.id
    const timer = setTimer(() => {
      if (settle(id, 'reject', fail('timeout'))) {
        note('warn', 'request timed out; worker killed')
        killChild()
      }
    }, item.timeout)
    pending.set(id, { resolve: item.resolve, reject: item.reject, timer })
    inflight = id
    try {
      child.stdin.write(item.line)
    } catch {
      settle(id, 'reject', fail('worker_exited'))
    }
  }

  // Serialise and size-check before anything is registered.
  function encode(id, method, params) {
    let line
    try {
      line = `${JSON.stringify({ id, method, params: params ?? {} })}\n`
    } catch {
      return { error: 'invalid_params' } // circular, BigInt, throwing toJSON...
    }
    if (typeof line !== 'string') return { error: 'invalid_params' }
    return Buffer.byteLength(line, 'utf8') > maxLineBytes ? { error: 'request_too_large' } : { line }
  }

  function send(method, params, timeout = timeoutMs) {
    return new Promise((resolve, reject) => {
      if (stopping) return reject(fail('stopped'))
      if (!child || child.terminating) return reject(fail('not_ready'))
      if (queue.length + pending.size >= maxPending) return reject(fail('busy'))
      const id = idFactory(++counter)
      const encoded = encode(id, method, params)
      if (encoded.error) return reject(fail(encoded.error))
      queue.push({ id, line: encoded.line, timeout, resolve, reject })
      pump()
    })
  }

  function onLine(line) {
    let msg
    try {
      msg = JSON.parse(line.toString('utf8'))
    } catch {
      return note('warn', 'unparseable line ignored')
    }
    const id = msg && typeof msg.id === 'string' ? msg.id : null
    if (id !== null && id === shutdownId) {
      shutdownId = null // the shutdown reply is accepted once
      return
    }
    if (id === null || !pending.has(id)) return note('warn', 'unmatched response ignored')
    if (msg.ok === true) settle(id, 'resolve', msg.result)
    else {
      const err = fail(msg.error && typeof msg.error.code === 'string' ? msg.error.code : 'internal_error')
      if (msg.error && Array.isArray(msg.error.issues)) err.issues = msg.error.issues
      settle(id, 'reject', err)
    }
    pump()
  }

  /* ---- worker process ---- */

  function killChild(target = child) {
    try {
      target?.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }

  function readStdout(proc) {
    let buf = Buffer.alloc(0)
    let discarding = false
    let oversized = 0
    const tooLong = () => {
      if (++oversized >= MAX_OVERSIZED_LINES) killChild()
      note('warn', 'oversized line discarded')
    }
    return (chunk) => {
      if (proc !== child) return
      buf = Buffer.concat([buf, chunk])
      for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10)) {
        const line = buf.subarray(0, nl)
        buf = buf.subarray(nl + 1)
        if (discarding) discarding = false
        else if (line.length > maxLineBytes) tooLong()
        else if (line.length > 0) onLine(line)
      }
      if (buf.length > maxLineBytes) {
        if (!discarding) tooLong()
        discarding = true
        buf = Buffer.alloc(0)
      } else if (discarding) buf = Buffer.alloc(0)
    }
  }

  const failIfRunning = () => {
    if (!stopping) status = 'failed'
  }

  function restartOnce() {
    if (stopping) return
    restarts += 1
    status = 'starting'
    note('warn', 'restarting once')
    // launch() is async, but guard every path: a restart must never leak a rejection.
    Promise.resolve()
      .then(() => (activePin ? launchPackaged(activePin) : launch()))
      .then(
        (r) => r.ok || failIfRunning(),
        () => {
          killChild()
          failIfRunning()
        },
      )
  }

  function onGone(proc, detail) {
    if (proc === lingering) {
      lingering = null
      termination = 'none'
      dropHook() // the unconfirmed process is finally gone: release the backstop
    }
    if (proc !== child) return
    child = null
    inflight = null
    proc.termTimers?.forEach(clearTimer)
    termination = 'none'
    note('info', `worker ended (${detail}); stderr ${stderrBytes} bytes`)
    rejectAll(stopping ? 'stopped' : 'worker_exited')
    if (stopping) return
    if (status === 'ready' && restarts < 1) restartOnce()
    else status = 'failed'
  }

  // 'error' does not mean the process is gone. Terminate it with a bounded
  // escalation and only forget it on 'exit'/'close'.
  function onError(proc) {
    if (proc !== child) return
    proc.errored = true
    if (proc.pid === undefined) return onGone(proc, 'error') // never started: nothing to terminate
    if (proc.terminating) return
    proc.terminating = true
    note('warn', 'worker reported an error; terminating')
    rejectAll('worker_exited')
    try {
      proc.kill()
    } catch {
      /* escalate below */
    }
    const t1 = setTimer(() => {
      killChild(proc)
      const t2 = setTimer(() => {
        if (proc !== child) return
        termination = 'unconfirmed'
        failIfRunning()
        note('error', 'worker exit unconfirmed after SIGKILL')
      }, graceMs)
      proc.termTimers.push(t2)
    }, graceMs)
    proc.termTimers = [t1]
  }

  function spawnWorker(exe, args, cwd, procEnv) {
    let proc
    try {
      proc = spawnImpl(exe, args, { cwd, env: procEnv, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true })
    } catch {
      return null
    }
    child = proc
    stderrBytes = 0
    proc.stdout.on('data', readStdout(proc))
    proc.stderr.on('data', (c) => {
      stderrBytes = Math.min(stderrBytes + Buffer.byteLength(c), Number.MAX_SAFE_INTEGER)
    })
    for (const stream of [proc.stdin, proc.stdout, proc.stderr]) stream.on('error', () => {})
    proc.on('error', () => onError(proc))
    proc.on('exit', (code, signal) => onGone(proc, `code ${code}, signal ${signal}`))
    proc.on('close', () => onGone(proc, 'close'))
    ensureHook()
    return proc
  }

  // Process-exit backstop for the worker, a lingering worker and any live probe.
  function ensureHook() {
    if (exitHook) return
    exitHook = () => {
      killChild()
      killChild(lingering)
      for (const rec of probes) killProbe(rec, 'SIGKILL')
    }
    process.once('exit', exitHook)
  }

  const healthy = (r) => {
    const v = String(r && r.python).split('.').map(Number)
    return !!r && r.status === 'ok' && r.protocol === EXPECTED_PROTOCOL && v[0] * 1000 + v[1] >= MIN_PYTHON[0] * 1000 + MIN_PYTHON[1]
  }

  const stoppedResult = { ok: false, reason: 'stopped' }

  async function launch() {
    if (stopping) return stoppedResult
    status = 'starting'
    const rec = findInterpreter()
    if (!rec) return fail_('no_interpreter')
    const verified = await preflight(rec)
    if (stopping) return stoppedResult
    if (!verified) return fail_('bad_interpreter')
    // Re-resolved after the preflight and immediately before spawn (nothing awaits in between).
    if (!unchanged(rec)) return fail_('bad_interpreter')
    if (stopping) return stoppedResult // nothing awaits between this check and the spawn
    return runWorker(spawnWorker(rec.configured, PY_ARGS, workerDir, minimalEnv()), healthy)
  }

  // Packaged: verify the pinned tree, then spawn exactly <root>\python.exe. No
  // pythonPath, JARVIS_PYTHON_EXE or PATH is consulted. Runs again on the restart.
  async function launchPackaged(pin) {
    if (stopping) return stoppedResult
    status = 'starting'
    if (!pin || pin.protocol !== EXPECTED_PROTOCOL) return fail_('bad_worker')
    let checked
    try {
      const root = p.join(resourcesPath, PACKAGED_DIR)
      checked = await integrity.verifyWorker({ root, resourcesPath, pin, expectedProtocol: EXPECTED_PROTOCOL, pathImpl: p })
    } catch {
      return stopping ? stoppedResult : fail_('bad_worker')
    }
    if (stopping) return stoppedResult
    if (!checked || checked.ok !== true || !checked.manifest || checked.manifest.protocol !== EXPECTED_PROTOCOL) return fail_('bad_worker')
    const procEnv = platform === 'win32' && env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}
    const exe = p.join(checked.root, PACKAGED_EXE)
    return runWorker(spawnWorker(exe, PACKAGED_ARGS, checked.root, procEnv), (r) => packagedHealthy(r, pin, checked.manifest))
  }

  const packagedHealthy = (r, pin, manifest) =>
    healthy(r) &&
    r.protocol === EXPECTED_PROTOCOL &&
    r.service === 'jarvis_backend' &&
    r.python === pin.pythonVersion &&
    r.version === manifest.package.version

  async function runWorker(proc, isHealthy) {
    if (!proc) return fail_('spawn_failed')
    // While stopping, stop() owns the child it captured (no spawn happens after
    // it began), so a stopped launch only settles; it never reports ready.
    try {
      const reply = await send('health', {}, startupTimeoutMs)
      if (stopping) return stoppedResult
      if (proc !== child || proc.terminating) return fail_(proc.errored ? 'spawn_failed' : 'unhealthy')
      if (isHealthy(reply)) {
        status = 'ready'
        return { ok: true }
      }
      killChild(proc)
      return fail_('unhealthy')
    } catch {
      if (stopping) return stoppedResult
      const reason = proc.errored ? 'spawn_failed' : 'unhealthy'
      killChild(proc)
      return fail_(reason)
    }
  }

  function fail_(reason) {
    if (!stopping) status = 'failed'
    return { ok: false, reason }
  }

  /* ---- public API ---- */

  function start() {
    if (enabled !== true) return Promise.resolve({ ok: false, reason: 'disabled' })
    const pin = isPackaged ? safePin() : null
    if (isPackaged && !pin) return Promise.resolve({ ok: false, reason: 'packaged' })
    if (stopping) return Promise.resolve({ ok: false, reason: 'stopped' })
    if (startPromise) return startPromise
    if (pin) activePin = pin
    else if (!workerOk()) return Promise.resolve(fail_('bad_worker'))
    startPromise = (pin ? launchPackaged(pin) : launch()).catch(() => fail_('spawn_failed')).then(finishStart)
    return startPromise
  }

  // Last guard: a start that finishes after stop() began is never ready.
  function finishStart(r) {
    if (stopping) return stoppedResult
    if (r.ok) scheduleSelfCheck()
    return r
  }

  // Opt-in (env flag), once, after the first successful start. Never throws,
  // never awaited by start() or stop(); logs one line without any content.
  function scheduleSelfCheck() {
    if (selfChecked || env?.[SELFTEST_FLAG] !== '1') return
    selfChecked = true
    runSelfCheck().then(
      (line) => note('info', line),
      () => note('warn', 'self-check failed: internal_error'),
    )
  }

  async function runSelfCheck() {
    try {
      const h = await request('health')
      const r = await request('validate_snapshot', SELFTEST_FIXTURE)
      const py = /^\d+(\.\d+){0,3}$/.test(String(h?.python)) ? h.python : 'unknown'
      const proto = Number.isInteger(h?.protocol) ? h.protocol : 'unknown'
      const st = SAFE_CODE.test(String(r?.status)) ? r.status : 'unknown'
      const n = Array.isArray(r?.warnings) ? r.warnings.length : 0
      return `self-check: health ok (python ${py}, protocol ${proto}); snapshot status ${st}, ${n} warnings`
    } catch (err) {
      return `self-check failed: ${SAFE_CODE.test(String(err?.code)) ? err.code : 'error'}`
    }
  }

  function safePin() {
    try {
      return loadPin() || null
    } catch {
      return null
    }
  }

  function request(method, params) {
    if (status !== 'ready') return Promise.reject(fail(stopping ? 'stopped' : 'not_ready'))
    return send(method, params)
  }

  function dropHook() {
    if (!exitHook || child || lingering || probes.size > 0) return
    process.removeListener('exit', exitHook)
    exitHook = null
  }

  function stop() {
    if (stopPromise) return stopPromise
    stopping = true
    if (status !== 'disabled') status = 'stopping' // never 'ready' once stop() began
    rejectAll('stopped')
    abortPreflight?.()
    const proc = child
    const owned = [...probes] // preflight probes still alive: stop() must wait for them too
    stopPromise = new Promise((resolve) => {
      let timers = []
      let settled = false
      let exited = !proc
      const probesDone = () => owned.every((rec) => rec.released)
      const settleStop = () => {
        if (settled) return
        settled = true
        timers.forEach(clearTimer)
        timers = []
        proc?.termTimers?.forEach(clearTimer)
        owned.forEach((rec) => rec.timers.splice(0).forEach(clearTimer))
        onProbeRelease = null
        child = null
        if (proc && !exited) lingering = proc // keep the process-exit backstop for an unconfirmed child
        if ((proc && !exited) || !probesDone()) termination = 'unconfirmed'
        dropHook()
        if (status !== 'disabled') status = 'stopped'
        resolve()
      }
      const maybeSettle = () => exited && probesDone() && settleStop()
      onProbeRelease = maybeSettle
      owned.forEach((rec) => (rec.timers.splice(0).forEach(clearTimer), killProbe(rec, 'SIGKILL')))
      if (!proc && probesDone()) return settleStop()
      const armDeadline = () =>
        timers.push(
          setTimer(() => {
            killChild(proc)
            owned.forEach((rec) => killProbe(rec, 'SIGKILL'))
            // Hard deadline: a worker or probe that ignores SIGKILL must not hang stop().
            timers.push(setTimer(settleStop, graceMs))
          }, graceMs),
        )
      if (!proc) return armDeadline()
      const onExit = () => {
        exited = true
        if (lingering === proc) {
          lingering = null
          termination = 'none'
        }
        maybeSettle()
      }
      for (const ev of ['exit', 'close']) proc.once(ev, onExit)
      proc.once('error', () => proc.pid === undefined && onExit()) // never started
      armDeadline()
      try {
        shutdownId = idFactory(++counter)
        proc.stdin.write(`${JSON.stringify({ id: shutdownId, method: 'shutdown', params: {} })}\n`)
        proc.stdin.end()
      } catch {
        killChild(proc)
      }
    })
    return stopPromise
  }

  // Bounded stop for app quit: never waits longer than ms; the hard kill still
  // happens on stop()'s own graceMs deadline if the worker ignores shutdown.
  const stopWithin = (ms = 1500) => settleWithin(stop, ms, { setTimer, clearTimer })

  return {
    start,
    request,
    health: () => request('health'),
    validateSnapshot: (snapshot) => request('validate_snapshot', snapshot),
    stop,
    stopWithin,
    state: () => ({
      status,
      restarts,
      pending: pending.size + queue.length,
      pid: child?.pid ?? null,
      termination,
      stderr: { bytes: stderrBytes, truncated: stderrBytes > maxStderrBytes, category: stderrBytes > 0 ? 'output' : 'none' },
    }),
  }
}

module.exports = { createPythonBackend, settleWithin, EXPECTED_PROTOCOL, loadPinDefault, pinFromPackageJson, PACKAGED_EXE, PACKAGED_ARGS }
