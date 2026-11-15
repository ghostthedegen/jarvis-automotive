/**
 * Live check of the bundled Python worker on Windows: the real bridge, in
 * packaged mode, against the real resources\python-worker (health round trip,
 * one rejected request, clean stop).
 *
 *   <Windows node>.exe desktop\scripts\python-worker-live-win.mjs [worker folder]
 *
 * The folder defaults to <JARVIS_PACK_OUT or release>\win-unpacked\resources\python-worker
 * and must sit directly inside a resources folder. The pin is read from
 * JARVIS_PYTHON_WORKER_PIN (JSON: manifestSha256, protocol, pythonVersion) or from the
 * same JSON in the file named by JARVIS_PYTHON_WORKER_PIN_FILE. Windows only. It
 * touches no installed JARVIS, no microphone and no profile, and deletes nothing.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { classifyRoundTrip } from './python-worker-live-logic.mjs'

if (process.platform !== 'win32') {
  console.error('python-worker-live-win.mjs runs on Windows only (it starts the Windows python.exe).')
  process.exit(2)
}

const require = createRequire(import.meta.url)
const { createPythonBackend, EXPECTED_PROTOCOL } = require('../lib/python-backend.cjs')

const root = path.resolve(process.argv[2] ?? `${process.env.JARVIS_PACK_OUT || 'release'}/win-unpacked/resources/python-worker`)
const resourcesPath = path.dirname(root)
if (path.basename(root) !== 'python-worker') throw new Error('the worker folder must be named python-worker')

const loadPin = () => {
  if (process.env.JARVIS_PYTHON_WORKER_PIN) return JSON.parse(process.env.JARVIS_PYTHON_WORKER_PIN)
  if (process.env.JARVIS_PYTHON_WORKER_PIN_FILE) return JSON.parse(readFileSync(path.resolve(process.env.JARVIS_PYTHON_WORKER_PIN_FILE), 'utf8'))
  throw new Error('set JARVIS_PYTHON_WORKER_PIN (JSON) or JARVIS_PYTHON_WORKER_PIN_FILE')
}

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed += 1
}

const backend = createPythonBackend({ enabled: true, isPackaged: true, resourcesPath, loadPin, env: process.env, log: () => {} })
const started = await backend.start()
check('start', started.ok === true, started.reason ?? '')
if (started.ok) {
  const h = await backend.health()
  check('health protocol', h.protocol === EXPECTED_PROTOCOL, `protocol ${h.protocol}`)
  check('health service', h.service === 'jarvis_backend')
  check('health python', typeof h.python === 'string' && h.python.startsWith('3.12.'), h.python)
  const outcome = await backend.validateSnapshot({}).then(
    (value) => ({ ok: true, value }),
    (err) => ({ ok: false, err }),
  )
  check('request round trip', classifyRoundTrip(outcome), outcome.ok ? 'resolved' : `rejected:${outcome.err?.code}`)
}
await backend.stop()
const s = backend.state()
check('stopped cleanly', s.status === 'stopped' && s.termination === 'none' && s.pid === null, `${s.status}, stderr ${s.stderr.bytes} bytes`)
console.log(failed === 0 ? 'python worker live check: all passed' : `python worker live check: ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
