/**
 * Close to tray, restore, Exit JARVIS and the Windows startup entry, on the
 * real packaged app (release/win-unpacked), its real tray, listener and
 * microphone.
 *
 *   npm run desktop:pack && node desktop/scripts/tray-lifecycle-win.mjs
 *
 * Runs from WSL, in a fresh %TEMP%\jarvis-tray-<time> folder: a copy of the app
 * and a profile of its own (--always-ready-test). The installed JARVIS, its
 * data and its startup entry are not touched: the sign-in entry written here
 * has a name of its own (ai.jarvis.automotive.isolated-test) and is removed
 * again by the app's own setting, even if the run fails.
 *
 * Plays a few spoken phrases through the speakers: "Hey Jarvis", and the
 * voice preview sentence to measure each voice.
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ps = (script, { allowFail = false } = {}) => {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 16 * 1024 * 1024 })
      .replace(/\r/g, '')
      .trim()
  } catch (err) {
    if (allowFail) return ''
    throw err
  }
}
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
async function waitFor(fn, ms, every = 250) {
  for (let i = Math.ceil(ms / every); i > 0; i--) {
    const v = fn()
    if (v) return v
    await sleep(every)
  }
  return fn()
}

if (!existsSync('release/win-unpacked/JARVIS.exe')) {
  console.error('No packaged app. Run `npm run desktop:pack` first.')
  process.exit(1)
}
const others = ps("@(Get-Process JARVIS,JarvisWake -ErrorAction SilentlyContinue).Count")
if (others !== '0') {
  console.error('A JARVIS or JarvisWake process is running. Exit it first: this test needs the microphone and port 8787.')
  process.exit(1)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-tray-${stamp}`
const run = toWsl(runWin)
mkdirSync(run, { recursive: true })
console.log(`run folder: ${runWin}`)
cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

const checks = []
const facts = {}
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const section = (title) => console.log(`\n${title}`)

const profileDir = path.join(run, 'profile')
const profileWin = `${runWin}\\profile`
mkdirSync(profileDir, { recursive: true })
writeFileSync(path.join(profileDir, 'always-ready.json'), JSON.stringify({ enabled: true, startWithWindows: false }))

const launchArgs = (extra = []) => [`--always-ready-test=${profileWin}`, ...extra]
const launch = (extra) => ps(`(Start-Process -FilePath ${q(exeWin)} -ArgumentList ${launchArgs(extra).map(q).join(',')} -PassThru).Id`)
const events = () => {
  try {
    return readFileSync(path.join(profileDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const since = (t) => events().filter((e) => e.t >= t)
const nowMs = () => Number(ps('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'))
const command = (cmd) => writeFileSync(path.join(profileDir, 'command.json'), JSON.stringify(cmd))
async function ask(cmd, timeout = 12000) {
  const t = nowMs()
  await waitFor(() => !existsSync(path.join(profileDir, 'command.json')), 4000)
  command(cmd)
  const type = cmd.cmd
  const ev = await waitFor(() => since(t).find((e) => e.type === type), timeout)
  return ev ? (ev.result ?? ev) : null
}
function procs() {
  const out = ps(
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} } | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, ($_.CommandLine -replace '\\|', ' ') }`,
    { allowFail: true },
  )
  return out.split('\n').filter(Boolean).map((l) => {
    const [pid, ppid, name, ...cmd] = l.split('|')
    return { pid: Number(pid), ppid: Number(ppid), name, cmd: cmd.join('|') }
  })
}
const mains = () => procs().filter((p) => p.name === 'JARVIS.exe' && !/--type=/.test(p.cmd))
const listeners = () => procs().filter((p) => p.name === 'JarvisWake.exe')
const visibleWindows = () =>
  ps(`Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} -and $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.MainWindowTitle }`, { allowFail: true })
    .split('\n')
    .filter(Boolean)
const closeWindow = () =>
  ps(`Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} -and $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() | Out-Null }`)
const port8787 = () => ps('@(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue).Count') !== '0'

const SESSIONS_CS = readFileSync('desktop/scripts/always-ready-test-win.mjs', 'utf8').match(/const SESSIONS_CS = `([\s\S]*?)`\n/)[1]
writeFileSync(path.join(run, 'CaptureSessions.cs'), SESSIONS_CS)
execFileSync('/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', ['/nologo', `/out:${runWin}\\CaptureSessions.exe`, `${runWin}\\CaptureSessions.cs`], { cwd: '/mnt/c', stdio: 'inherit' })
function micInUse() {
  const active = execFileSync(path.join(run, 'CaptureSessions.exe'), { encoding: 'utf8', cwd: '/mnt/c' }).replace(/\r/g, '').split('\n').filter(Boolean).map((l) => l.split('|')[1])
  return { active, listener: active.some((n) => n === 'SpeechRuntime' || n === 'JarvisWake'), jarvis: active.includes('JARVIS') }
}

const runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const entryName = 'ai.jarvis.automotive.isolated-test'
const runValues = () => {
  const lines = ps(`(Get-Item -LiteralPath ${q(runKey)}).Property`, { allowFail: true }).split('\n').filter(Boolean)
  return lines
}
const entry = () => ps(`(Get-ItemProperty -LiteralPath ${q(runKey)}).${JSON.stringify(entryName)}`, { allowFail: true })
const installedEntry = () => ps(`(Get-ItemProperty -LiteralPath ${q(runKey)}).${JSON.stringify('ai.jarvis.automotive')}`, { allowFail: true })

// The wake phrase, synthesised to a file and played through the speakers.
function makeClip() {
  writeFileSync(
    path.join(run, 'clip.ps1'),
    `Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
foreach ($v in 'Hazel','David','Zira') {
  $s.SelectVoice("Microsoft $v Desktop")
  $s.SetOutputToWaveFile("${runWin}\\hey-$v.wav")
  $s.Speak('Hey Jarvis.')
}
$s.SetOutputToNull()
$s.Dispose()`,
  )
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${runWin}\\clip.ps1`], { cwd: '/mnt/c' })
}
const playClip = (v) => ps(`(New-Object Media.SoundPlayer ${q(`${runWin}\\hey-${v}.wav`)}).PlaySync()`)

async function bootToDashboard() {
  await waitFor(() => since(0).find((e) => e.type === 'started'), 20000)
  await sleep(1500)
  await ask({ cmd: 'power-on' })
  // Past the loading screen: the boot element has gone.
  for (let i = 0; i < 80; i++) {
    const page = await ask({ cmd: 'read-page-state' })
    if (page && !page.boot && page.phase && !/offline|starting/i.test(page.phase)) return page
    await sleep(500)
  }
  return null
}

const runBefore = runValues()
const installedBefore = installedEntry()

try {
  section('1. Manual launch')
  launch()
  const page = await bootToDashboard()
  check('a manual launch opens the dashboard, not the tray', page && !page.boot, page)
  check('one visible window', visibleWindows().length === 1, visibleWindows())
  const started = events().find((e) => e.type === 'started')
  check('not a background start', started?.background === false)
  check('one JARVIS, one tray icon', mains().length === 1 && events().filter((e) => e.type === 'tray-created').length === 1, { mains: mains().length })
  const heard = await waitFor(() => since(0).find((e) => e.type === 'page-mic' && e.on), 20000)
  check('the window took the microphone', heard)
  await sleep(6000)
  const before = { mark: (await ask({ cmd: 'read-page-state' }))?.mark, count: procs().length }
  facts.car = page?.car
  await ask({ cmd: 'screenshot', name: 'dashboard' })
  await ask({ cmd: 'open-settings' })
  await sleep(1200)
  await ask({ cmd: 'screenshot', name: 'settings' })
  check('dashboard car is drawn at its display size', page?.car?.shown && page.car.natural > 0 && page.car.complete, page?.car)
  check('dashboard mark set for the restore check', typeof before.mark === 'number', before)

  section('2. The X')
  let t = nowMs()
  closeWindow()
  check('the X hides the window', await waitFor(() => since(t).find((e) => e.type === 'window-hidden'), 8000))
  await sleep(3000)
  check('no visible window', visibleWindows().length === 0, visibleWindows())
  check('JARVIS is still running', mains().length === 1)
  check('one wake listener', listeners().length === 1, listeners().length)
  const released = since(t).find((e) => e.type === 'page-mic' && e.on === false)
  check('the window released the microphone', released)
  await waitFor(() => since(t).find((e) => e.type === 'listener' && e.state === 'listening'), 15000)
  await sleep(1500)
  const trayMic = micInUse()
  check('in the tray the listener has the microphone and the window does not', trayMic.listener && !trayMic.jarvis, trayMic)

  section('3. Restore, then close and restore repeatedly')
  t = nowMs()
  command({ cmd: 'tray-open' })
  check('reopened', await waitFor(() => since(t).find((e) => e.type === 'window-shown'), 10000))
  await waitFor(() => visibleWindows().length === 1, 10000, 500)
  const restored = await ask({ cmd: 'read-page-state' })
  check('it is the same page: the loading screen did not replay', restored?.mark === before.mark && restored && !restored.boot, restored)
  const pageMicBack = await waitFor(() => since(t).find((e) => e.type === 'page-mic' && e.on), 20000)
  check('the window took the microphone back', pageMicBack)
  await sleep(1500)
  const backMic = micInUse()
  check('back on screen the window has the microphone and the listener has let go', backMic.jarvis && !backMic.listener, backMic)
  for (let i = 1; i <= 4; i++) {
    const closeAt = nowMs()
    closeWindow()
    await waitFor(() => since(closeAt).find((e) => e.type === 'window-hidden'), 8000)
    await sleep(1200)
    const openAt = nowMs()
    command({ cmd: 'tray-open' })
    await waitFor(() => since(openAt).find((e) => e.type === 'window-shown'), 8000)
    await sleep(800)
  }
  await waitFor(() => visibleWindows().length === 1, 10000, 500)
  check('after repeating it: one window', visibleWindows().length === 1, visibleWindows())
  check('one JARVIS and one listener', mains().length === 1 && listeners().length === 1, { mains: mains().length, listeners: listeners().length })
  check('still the original window: no new one was created', events().filter((e) => e.type === 'window-created').length === 1)
  check('still the original tray icon', events().filter((e) => e.type === 'tray-created').length === 1)
  const after = await ask({ cmd: 'read-page-state' })
  check('still the same page', after?.mark === before.mark, after?.mark)

  section('4. A second manual launch')
  closeWindow()
  await sleep(2000)
  t = nowMs()
  launch()
  await waitFor(() => since(t).find((e) => e.type === 'window-shown'), 15000)
  await waitFor(() => visibleWindows().length === 1, 10000, 500)
  await sleep(2500)
  check('restores the running copy instead of starting another', mains().length === 1 && visibleWindows().length === 1, { mains: mains().length })

  section('5. Explicit Exit JARVIS')
  t = nowMs()
  command({ cmd: 'tray-exit' })
  const gone = await waitFor(() => procs().length === 0, 20000, 500)
  check('Exit JARVIS ends every JARVIS process and the listener', gone, procs().length)
  await sleep(1000)
  const exitMic = micInUse()
  check('the microphone is free', !exitMic.listener && !exitMic.jarvis, exitMic)
  check('nothing listens on port 8787', !port8787())

  section('6. Windows startup entry')
  launch()
  await sleep(4000)
  await waitFor(() => mains().length === 1, 20000, 500)
  await sleep(4000)
  t = nowMs()
  command({ cmd: 'settings', patch: { startWithWindows: true } })
  await waitFor(() => since(t).find((e) => e.type === 'settings-result'), 10000)
  const command1 = entry()
  facts.runEntry = command1
  check('the entry runs this JARVIS.exe hidden', command1.includes(exeWin) && command1.includes('--background'), command1)
  t = nowMs()
  command({ cmd: 'settings', patch: { startWithWindows: true } })
  await waitFor(() => since(t).find((e) => e.type === 'settings-result'), 10000)
  check('turning it on again leaves one entry, unchanged', entry() === command1 && runValues().filter((v) => v.startsWith('ai.jarvis.automotive')).length === 1, runValues())
  check('the installed JARVIS entry is untouched', installedEntry() === installedBefore)
  const trayState = await ask({ cmd: 'tray-state' })
  check('the setting reads what Windows really has', trayState?.startup === true, trayState)

  command({ cmd: 'tray-exit' })
  await waitFor(() => procs().length === 0, 20000, 500)

  section('7. Started through the Windows startup entry')
  const startAt = nowMs()
  // Exactly the command line Windows runs at sign-in: read from the registry.
  ps(`Start-Process -FilePath ${q(exeWin)} -ArgumentList ${q(command1.replace(/^"[^"]*"\s*/, ''))}`)
  const bg = await waitFor(() => since(startAt).find((e) => e.type === 'started'), 25000)
  check('it reports a background start', bg?.background === true, bg)
  check('listening starts', await waitFor(() => since(startAt).find((e) => e.type === 'listener' && e.state === 'listening'), 30000))
  await sleep(6000)
  check('hidden: no window', visibleWindows().length === 0 && !since(startAt).find((e) => e.type === 'window-created'), visibleWindows())
  check('no intro and no backend yet', !port8787() && !since(startAt).find((e) => e.type === 'window-created'))
  check('one JARVIS, one listener', mains().length === 1 && listeners().length === 1)
  const listenState = since(startAt).filter((e) => e.type === 'listener').at(-1)
  facts.microphone = listenState?.device
  check('the listener has a microphone', !!listenState?.device, listenState?.device)

  section('8. Waking it from the tray')
  makeClip()
  let wake = null
  for (let i = 0; i < 12 && !wake; i++) {
    const at = nowMs()
    playClip(['Hazel', 'David', 'Zira'][i % 3])
    wake = await waitFor(() => since(at).find((e) => e.type === 'wake'), 4000)
    if (!wake) await sleep(1000)
  }
  check('"Hey Jarvis" is heard', wake, wake)
  check('opens the dashboard', await waitFor(() => visibleWindows().length === 1, 20000, 500), visibleWindows())
  check('one JARVIS, one listener', mains().length === 1 && listeners().length === 1, { mains: mains().length, listeners: listeners().length })

  section('9. Voices actually offered inside the app')
  const voices = await ask({ cmd: 'voices' }, 20000)
  facts.voices = voices
  console.log(`  ${JSON.stringify(voices)}`)
  const names = (voices ?? []).filter((v) => /^en/i.test(v.lang)).map((v) => v.name)
  const best = names.find((n) => /george/i.test(n))
  check('the recommended British male voice is available', best, names)
  const timing = []
  for (const [rate, pitch] of [[1, 1], [0.8, 1], [0.79, 1], [0.75, 1], [0.7, 1], [0.63, 1], [1.25, 1], [1.26, 1], [1.4, 1], [1.59, 1], [2, 1]]) {
    const m = await ask({ cmd: 'measure-voice', voice: best, rate, pitch, volume: 0 }, 30000)
    timing.push(m)
    console.log(`  ${JSON.stringify(m)}`)
  }
  facts.voiceTiming = timing
  check('the voice speaks through the app', timing[0]?.speakMs > 1000, timing[0])
  writeFileSync(path.join(run, 'voice-measure.json'), JSON.stringify(timing, null, 2))

  section('10. Turning startup off')
  t = nowMs()
  command({ cmd: 'settings', patch: { startWithWindows: false } })
  await waitFor(() => since(t).find((e) => e.type === 'settings-result'), 10000)
  check('removes the entry', !entry())
  const left = runValues()
  check('and only its own entry', JSON.stringify(left) === JSON.stringify(runBefore), { before: runBefore, after: left })

  command({ cmd: 'tray-exit' })
  await waitFor(() => procs().length === 0, 20000, 500)
} finally {
  if (entry()) ps(`Remove-ItemProperty -LiteralPath ${q(runKey)} -Name ${q(entryName)} -ErrorAction SilentlyContinue`, { allowFail: true })
  for (const x of procs()) ps(`Stop-Process -Id ${x.pid} -Force -ErrorAction SilentlyContinue`, { allowFail: true })
}

const passed = checks.filter((c) => c.ok).length
writeFileSync(path.join(run, 'summary.json'), JSON.stringify({ passed, total: checks.length, checks, facts }, null, 2))
console.log(`\n${passed}/${checks.length} checks passed. Details: ${runWin}\\summary.json`)
process.exit(passed === checks.length ? 0 : 1)
