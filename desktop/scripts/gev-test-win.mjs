/**
 * The built-in God's Eye tab, tested on the packaged app in an isolated copy.
 *
 *   JARVIS_GEV_OUT=desktop/gev-build JARVIS_PACK_GEV=1 JARVIS_PACK_OUT=release-gev-<stamp> node desktop/scripts/pack.mjs   (after npm run build)
 *   JARVIS_PACK_OUT=release-gev-<stamp> node desktop/scripts/gev-test-win.mjs            # copy, launch, check, leave running
 *   node desktop/scripts/gev-test-win.mjs --run=<wsl path of an earlier run folder>      # check the running copy again
 *
 * Runs from WSL. Everything happens in a NEW %TEMP%\jarvis-gev-<stamp> folder: a robocopy of the
 * package and one profile (--always-ready-test=<run>\profile, Always Ready off). The real JARVIS
 * and JARVIS-Dev and their data are not touched. JARVIS_GEV=1 reaches the app through WSLENV.
 * The old standalone God's Eye (port 4173) must not be running, before or during: both are proven.
 * Nothing is deleted. The app is left running; quit it with the printed command.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { safeStatus } from './gev-safe-log.mjs'

const ps = (script, { allowFail = false } = {}) => {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, WSLENV: `${process.env.WSLENV ?? ''}:JARVIS_GEV`.replace(/^:/, ''), JARVIS_GEV: '1' } }).replace(/\r/g, '').trim()
  } catch (err) {
    if (allowFail) return ''
    throw err
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const toWin = (p) => execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim()
const listening = (port) => Number(ps(`@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).Count`))
const gevCtl = () => {
  try {
    return execFileSync(`${process.env.HOME}/gods-eye-view-install/bin/gev-ctl.sh`, ['status'], { encoding: 'utf8' }).trim()
  } catch (e) {
    return String(e.stdout ?? e.message).trim()
  }
}
const result = {}
const say = (_k, v) => {
  const safe = safeStatus(v)
  result[`check${Object.keys(result).length + 1}`] = safe
  console.log(JSON.stringify(safe))
}

const runArg = process.argv.find((a) => a.startsWith('--run='))?.slice(6)
let run
let runWin
if (runArg) {
  run = runArg
  runWin = toWin(run)
} else {
  const out = process.env.JARVIS_PACK_OUT
  if (!out || !existsSync(`${out}/win-unpacked/JARVIS.exe`)) throw new Error('JARVIS_PACK_OUT must name a packed folder with win-unpacked/JARVIS.exe')
  if (!existsSync(`${out}/win-unpacked/resources/gev/manifest.json`)) throw new Error('that package has no resources/gev: pack it with JARVIS_PACK_GEV=1')
  // Proof 1: the old standalone server is not there before launch.
  const before = { port4173: listening(4173), port8787: listening(8787), gevCtl: gevCtl() }
  say('before launch', before)
  if (before.port4173 !== 0 || before.port8787 !== 0 || /state=running/.test(before.gevCtl)) throw new Error('port 4173 or 8787 is in use, or the standalone God\'s Eye is running: stop it first')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-gev-${stamp}`
  run = toWsl(runWin)
  mkdirSync(path.join(run, 'profile'), { recursive: true })
  console.log('run folder created')
  const src = toWin(path.resolve(`${out}/win-unpacked`))
  const rc = ps(`robocopy ${q(src)} ${q(`${runWin}\\app`)} /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null; $LASTEXITCODE`)
  if (Number(rc.split('\n').pop()) >= 8) throw new Error(`robocopy failed (${rc})`)
  say('release folder', path.resolve(out))
  const exeWin = `${runWin}\\app\\JARVIS.exe`
  const pid = Number(ps(`(Start-Process -FilePath ${q(exeWin)} -ArgumentList ${q(`--always-ready-test=${runWin}\\profile`)} -PassThru).Id`))
  say('launched JARVIS.exe pid', String(pid))
  writeFileSync(path.join(run, 'main-pid.txt'), String(pid))
}
const profile = path.join(run, 'profile')

// -- command channels -------------------------------------------------------------
const eventsOf = (file) => {
  try {
    return readFileSync(path.join(profile, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
async function waitEvent(file, pred, ms) {
  for (let i = Math.ceil(ms / 250); i > 0; i--) {
    const e = eventsOf(file).find(pred)
    if (e) return e
    await sleep(250)
  }
  return null
}
let tagN = Date.now()
async function gev(cmd, ms = 60000) {
  const tag = `t${++tagN}`
  writeFileSync(path.join(profile, 'gev-command.json'), JSON.stringify({ ...cmd, tag }))
  return waitEvent('gev-events.jsonl', (e) => e.tag === tag, ms)
}
async function main(cmd, ms = 15000) {
  const t = Date.now()
  writeFileSync(path.join(profile, 'command.json'), JSON.stringify(cmd))
  return waitEvent('events.jsonl', (e) => e.type === cmd.cmd && e.t >= t - 1000, ms)
}

// -- the checks -------------------------------------------------------------------
if (!(await waitEvent('gev-events.jsonl', (e) => e.type === 'gev-selftest-ready', 90000))) throw new Error('the globe test hooks never came up (is JARVIS_GEV=1 reaching the app?)')
say('gev hooks', 'ready (JARVIS_GEV=1 reached the app)')
for (let i = 0; i < 40 && !(await main({ cmd: 'power-on' }, 3000))?.result; i++) await sleep(1500)
await gev({ cmd: 'gev-call', req: { action: 'capabilities' } }).then((e) => say('capabilities', e?.result))
// JARVIS's main thread is busy while the voice engine loads (about a minute): typing waits for it.
for (let i = 0; i < 90; i++) {
  const log = existsSync(path.join(profile, 'logs/main.log')) ? readFileSync(path.join(profile, 'logs/main.log'), 'utf8') : ''
  if (/voice engine ready|voice engine failed|voice: engine/i.test(log)) break
  await sleep(2000)
}
// The composer is opened with "/" and typed into with real key events, like a person at the keyboard (path: text).
const keys = (text) => [...text].flatMap((c) => [{ type: 'keyDown', keyCode: c === ' ' ? 'Space' : c }, { type: 'char', keyCode: c }, { type: 'keyUp', keyCode: c === ' ' ? 'Space' : c }])
await main({ cmd: 'input', events: keys('/') }, 30000)
await sleep(1500)
await main({ cmd: 'input', events: [...keys("open God's Eye"), { type: 'keyDown', keyCode: 'Enter' }, { type: 'char', keyCode: '\r' }, { type: 'keyUp', keyCode: 'Enter' }] }, 30000)
say('typed', "open God's Eye (real key events into the composer)")

let state = null
for (let i = 0; i < 90; i++) {
  state = (await gev({ cmd: 'gev-state' }, 10000))?.state
  if (state?.phase === 'ready' || state?.phase === 'failed' || state?.phase === 'unavailable') break
  await sleep(2000)
}
say('globe state', state)
const server = await gev({ cmd: 'gev-server' })
say('globe data process', { state: server?.state, pid: server?.pid, port: server?.port, utilityNode: server?.nodeVersion })
if (server?.port) say('who owns that port', ps(`Get-NetTCPConnection -LocalPort ${server.port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { (Get-Process -Id $_.OwningProcess).ProcessName + ' pid ' + $_.OwningProcess + ' ' + $_.LocalAddress + ':' + $_.LocalPort }`))
say('during run', { port4173: listening(4173), port8787: listening(8787) })
await gev({ cmd: 'gev-probe', kind: 'gumInstall' })
say('loader probe', (await gev({ cmd: 'gev-probe', kind: 'loader' }))?.result)
say('protocol stats', (await gev({ cmd: 'gev-protocol' }))?.stats)
say('page console (warnings and errors)', eventsOf('gev-events.jsonl').filter((e) => e.type === 'gev-console' || e.type === 'gev-page-gone' || e.type === 'gev-load-fail').slice(0, 25).map((e) => `${e.type} ${e.level ?? ''} ${e.text ?? e.reason ?? e.desc ?? ''} [${e.source ?? ''}]`))
say('origin probe', (await gev({ cmd: 'gev-probe', kind: 'origin' }))?.result)
say('status', (await gev({ cmd: 'gev-call', req: { action: 'status' } }))?.result)
say('flyTo London 51.5074,-0.1278', (await gev({ cmd: 'gev-call', req: { action: 'flyTo', lat: 51.5074, lon: -0.1278, rangeM: 150000 } }, 120000))?.result)
await sleep(1500)
say('S10/S7 shapes', (await gev({ cmd: 'gev-probe', kind: 'shapes' }))?.result)
say('S11 microphone', (await gev({ cmd: 'gev-probe', kind: 'gum' }))?.result)
say('S9 hidden state', (await gev({ cmd: 'gev-probe', kind: 'origin' }))?.result?.hidden)
say('metrics', (await gev({ cmd: 'gev-metrics' }))?.processes)
say('view screenshot', (await gev({ cmd: 'gev-view-shot', name: 'gev-view' }))?.file)
await main({ cmd: 'screenshot', name: 'jarvis-page' })
const shotWin = `${runWin}\\profile\\jarvis-window-gev.png`
ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $bmp.Save(${q(shotWin)}); $g.Dispose(); $bmp.Dispose()`)
say('screen capture', shotWin)
const pids = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} } | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.Name }`, { allowFail: true })
say('processes of this run', pids.split('\n'))
console.log('Isolated run left running.')
writeFileSync(path.join(run, 'results.json'), JSON.stringify(result, null, 1))
