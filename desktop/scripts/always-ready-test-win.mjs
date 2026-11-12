/**
 * Always Ready, tested on the real packaged app (release/win-unpacked), its
 * tray, its listener and this PC's real microphone.
 *
 *   npm run desktop:pack && node desktop/scripts/always-ready-test-win.mjs
 *
 * Runs from WSL. Everything happens in a fresh %TEMP%\jarvis-always-ready-<time>
 * folder: a copy of the app and one profile per scenario (--always-ready-test,
 * which also lets the test do what a person does in the tray, through the
 * same functions). The installed JARVIS and its data are not touched.
 *
 * THIS PLAYS SPEECH THROUGH THE SPEAKERS for a few minutes: wake phrases,
 * "Jarvis" on its own, and ordinary workshop sentences, synthesised by the
 * Windows voices, so the listener hears them through the real microphone.
 *
 * It changes two things on this PC for a moment and puts them back:
 *   - the "Let desktop apps access your microphone" privacy switch, to test a
 *     refused microphone and its recovery (restored even on failure);
 *   - this user's "start at sign-in" entry, written and removed through the
 *     app's own Start with Windows setting. Skipped if an entry of that name
 *     already exists, so a real one is never overwritten.
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ps = (script, { allowFail = false } = {}) => {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      cwd: '/mnt/c',
      maxBuffer: 16 * 1024 * 1024,
    })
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

if (!existsSync('release/win-unpacked/JARVIS.exe') || !existsSync('release/win-unpacked/resources/wake/JarvisWake.exe')) {
  console.error('No packaged app with the wake listener. Run `npm run desktop:pack` first.')
  process.exit(1)
}
if (ps("@(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue).Count") !== '0') {
  console.error('Something is listening on port 8787 (a running JARVIS?). Close it first.')
  process.exit(1)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-always-ready-${stamp}`
const run = toWsl(runWin)
mkdirSync(run, { recursive: true })
console.log(`run folder: ${runWin}`)
cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

// -- results -----------------------------------------------------------------

const checks = []
const facts = {}
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const section = (title) => console.log(`\n${title}`)

// -- speech ----------------------------------------------------------------------

const CLIPS = {
  hey: [['George', 'Hey Jarvis.'], ['Susan', 'Hey Jarvis.'], ['Hazel', 'Hey Jarvis.'], ['Mark', 'Hey Jarvis.'], ['Zira', 'Hey Jarvis.'], ['David', 'Hey Jarvis.']],
  hi: [['Susan', 'Hi Jarvis.'], ['George', 'Hi Jarvis.'], ['Hazel', 'Hi Jarvis.'], ['Mark', 'Hi Jarvis.'], ['Zira', 'Hi Jarvis.'], ['David', 'Hi Jarvis.']],
  name: [['George', 'Jarvis.'], ['Susan', 'Jarvis, are you there?'], ['Mark', 'Jarvis.'], ['Hazel', 'Okay Jarvis.'], ['David', 'Thanks Jarvis.']],
  talk: [
    ['George', 'The brake pads on the Focus are down to two millimetres.'],
    ['Susan', 'Can you pass me the ten mil socket?'],
    ['Mark', 'The customer says there is a knocking noise from the front left.'],
    ['Hazel', 'I have booked the Astra in for an MOT on Thursday.'],
    ['David', 'Check the coolant level before you start it.'],
    ['Zira', 'The engine light came on again after the service.'],
    ['George', 'Hey, have you seen the jack stands?'],
    ['Susan', 'Hi, could I book my car in for a service next week?'],
    ['Mark', 'Put the car on the lift and drain the oil.'],
    ['Hazel', 'That will be two hundred and forty pounds including VAT.'],
    ['David', 'Hey Travis, the scan tool shows a misfire on cylinder three.'],
    ['Zira', 'Did you torque the wheel nuts to spec?'],
    ['George', 'Hi there, is the Jaguar ready?'],
    ['Susan', 'The battery is reading twelve point two volts.'],
    ['Mark', 'Harvey is bringing the Jag in tomorrow.'],
    ['Hazel', 'There is an oil leak from the rocker cover gasket.'],
    ['David', 'Hey guys, lunch is here.'],
    ['Zira', 'Can you hear that rattle when it idles?'],
    ['George', 'I think the alternator is on its way out.'],
    ['Susan', 'Right, let us get this one finished.'],
  ],
}
mkdirSync(path.join(run, 'clips'), { recursive: true })
const clipList = Object.entries(CLIPS).flatMap(([set, list]) => list.map(([voice, text], i) => ({ id: `${set}${i}`, voice, text })))
writeFileSync(path.join(run, 'clips.json'), JSON.stringify(clipList))
writeFileSync(
  path.join(run, 'speak.ps1'),
  `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$voices = @{}; foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) { $voices[$v.DisplayName -replace '^Microsoft ', ''] = $v }
foreach ($c in (Get-Content '${runWin}\\clips.json' -Raw | ConvertFrom-Json)) {
  $s.Voice = $voices[$c.voice]
  $st = Await ($s.SynthesizeTextToStreamAsync($c.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $rd = New-Object Windows.Storage.Streams.DataReader($st.GetInputStreamAt(0))
  Await ($rd.LoadAsync([uint32]$st.Size)) ([uint32]) | Out-Null
  $buf = New-Object byte[] $st.Size; $rd.ReadBytes($buf)
  [IO.File]::WriteAllBytes('${runWin}\\clips\\' + $c.id + '.wav', $buf)
}
"spoken: " + (Get-ChildItem '${runWin}\\clips').Count`,
)
console.log(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${runWin}\\speak.ps1`], { encoding: 'utf8', cwd: '/mnt/c' }).trim())
const clip = (id) => clipList.find((c) => c.id === id)
function play(id) {
  ps(`(New-Object Media.SoundPlayer ${q(`${runWin}\\clips\\${id}.wav`)}).PlaySync()`)
}

// -- the app ---------------------------------------------------------------------

function profile(name, settings) {
  const dir = path.join(run, name)
  mkdirSync(dir, { recursive: true })
  if (settings) writeFileSync(path.join(dir, 'always-ready.json'), JSON.stringify(settings))
  return { name, dir, win: `${runWin}\\${name}` }
}
function launch(p, extra = []) {
  const args = [`--always-ready-test=${p.win}`, ...extra]
  return Number(ps(`(Start-Process -FilePath ${q(exeWin)} -ArgumentList ${args.map(q).join(',')} -PassThru).Id`))
}
function events(p) {
  try {
    return readFileSync(path.join(p.dir, 'events.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
// Counted in attempts, not by the clock: WSL's clock jumps when it resyncs
// with Windows, which would end a wait early.
async function waitFor(fn, ms, every = 250) {
  for (let i = Math.ceil(ms / every); i > 0; i--) {
    const v = fn()
    if (v) return v
    await sleep(every)
  }
  return fn()
}
const since = (p, t) => events(p).filter((e) => e.t >= t)
const nowMs = () => Number(ps('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'))
function command(p, cmd) {
  writeFileSync(path.join(p.dir, 'command.json'), JSON.stringify(cmd))
}
function procs() {
  const out = ps(
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} } | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, ($_.CommandLine -replace '\\|', ' ') }`,
    { allowFail: true },
  )
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [pid, ppid, name, ...cmd] = l.split('|')
      return { pid: Number(pid), ppid: Number(ppid), name, cmd: cmd.join('|') }
    })
}
const mains = () => procs().filter((p) => p.name === 'JARVIS.exe' && !/--type=/.test(p.cmd))
const listeners = () => procs().filter((p) => p.name === 'JarvisWake.exe')
function visibleWindows() {
  const out = ps(
    `Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} -and $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.MainWindowTitle }`,
    { allowFail: true },
  )
  return out.split('\n').filter(Boolean)
}
const port8787 = () => ps('@(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue).Count') !== '0'
function closeWindow() {
  ps(
    `Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} -and $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() | Out-Null }`,
  )
}
/** Windows' own record of who is using the microphone (LastUsedTimeStop 0 = in use now). */
/**
 * Which programs are capturing from the default microphone right now, from
 * Windows' own audio sessions (what the taskbar microphone indicator is built
 * on). The on-device recogniser captures in Windows' SpeechRuntime process,
 * not in JarvisWake.exe, so the per-app privacy record does not show it.
 */
const SESSIONS_CS = `using System; using System.Runtime.InteropServices;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class E {}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IE { int a(); [PreserveSig] int Def(int f, int r, out ID d); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ID { [PreserveSig] int Activate(ref Guid i, int c, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IM { int a(); int b(); [PreserveSig] int Enum(out IS e); }
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IS { [PreserveSig] int Count(out int n); [PreserveSig] int Get(int i, out IC c); }
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IC { [PreserveSig] int State(out int s); int a(); int b(); int c(); int d(); int e(); int f(); int g(); int h(); int i(); int j(); [PreserveSig] int Pid(out uint p); }
static class P { static void Main() {
  ID d; if (((IE)new E()).Def(1, 0, out d) != 0) return;
  Guid g = typeof(IM).GUID; object o; d.Activate(ref g, 23, IntPtr.Zero, out o);
  IS en; ((IM)o).Enum(out en); int n; en.Count(out n);
  for (int i = 0; i < n; i++) { IC c; en.Get(i, out c); int s; c.State(out s); uint pid; c.Pid(out pid);
    if (s != 1) continue; string name = ""; try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch {}
    Console.WriteLine(pid + "|" + name); } } }
`
writeFileSync(path.join(run, 'CaptureSessions.cs'), SESSIONS_CS)
execFileSync(
  '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
  ['/nologo', `/out:${runWin}\\CaptureSessions.exe`, `${runWin}\\CaptureSessions.cs`],
  { cwd: '/mnt/c', stdio: 'inherit' },
)
function micInUse() {
  const active = execFileSync(path.join(run, 'CaptureSessions.exe'), { encoding: 'utf8', cwd: '/mnt/c' })
    .replace(/\r/g, '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('|')[1])
  return {
    active,
    listener: active.some((n) => n === 'SpeechRuntime' || n === 'JarvisWake'),
    jarvis: active.includes('JARVIS'),
  }
}
async function sample(seconds) {
  const out = ps(
    `$ids = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} } | ForEach-Object { $_.ProcessId })
$a = Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, CPU
Start-Sleep -Seconds ${seconds}
$b = Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, CPU, WorkingSet64, PrivateMemorySize64
foreach ($p in $b) { $p0 = $a | Where-Object Id -eq $p.Id; '{0}|{1}|{2}|{3}|{4}' -f $p.Id, $p.ProcessName, ($p.CPU - $p0.CPU), $p.WorkingSet64, $p.PrivateMemorySize64 }`,
  )
  const cores = Number(ps('[Environment]::ProcessorCount'))
  const rows = out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [pid, name, cpu, ws, priv] = l.split('|')
      return { pid: Number(pid), name, cpuSeconds: Number(cpu), workingSetMB: +(Number(ws) / 1048576).toFixed(1), privateMB: +(Number(priv) / 1048576).toFixed(1) }
    })
  const sum = (f, rs = rows) => rs.reduce((a, r) => a + f(r), 0)
  const wake = rows.filter((r) => r.name === 'JarvisWake')
  return {
    seconds,
    cores,
    processes: rows,
    total: {
      cpuPercentOfOneCore: +((sum((r) => r.cpuSeconds) / seconds) * 100).toFixed(2),
      cpuPercentOfMachine: +((sum((r) => r.cpuSeconds) / seconds / cores) * 100).toFixed(2),
      workingSetMB: +sum((r) => r.workingSetMB).toFixed(1),
      privateMB: +sum((r) => r.privateMB).toFixed(1),
    },
    listener: {
      cpuPercentOfOneCore: +((sum((r) => r.cpuSeconds, wake) / seconds) * 100).toFixed(2),
      workingSetMB: +sum((r) => r.workingSetMB, wake).toFixed(1),
      privateMB: +sum((r) => r.privateMB, wake).toFixed(1),
    },
  }
}
/** Play wake clips until one is heard; every attempt is counted, not hidden. */
async function wakeBy(p, ids) {
  const attempts = []
  for (const id of ids) {
    const t = nowMs()
    play(id)
    const hit = await waitFor(() => since(p, t).find((e) => e.type === 'wake'), 4000)
    attempts.push({ clip: `${clip(id).voice}: ${clip(id).text}`, heard: !!hit, confidence: hit?.confidence ?? null })
    if (hit) return { heard: true, at: t, attempts }
    await sleep(800)
  }
  return { heard: false, attempts }
}
async function quitAndCheck(p, label) {
  const t = nowMs()
  command(p, { cmd: 'quit' })
  const gone = await waitFor(() => procs().length === 0, 15000, 500)
  check(`${label}: Exit JARVIS ends JARVIS, its listener and backend`, gone, `${procs().length} processes left`)
  const mic = micInUse()
  check(`${label}: the microphone is released`, !mic.listener && !mic.jarvis, mic)
  check(`${label}: nothing listens on port 8787 afterwards`, !port8787())
  return t
}

/** Ask the app (test mode only) and wait for its answer event. */
async function ask(p, cmd, ms = 8000) {
  const t = nowMs()
  command(p, { cmd })
  return waitFor(() => since(p, t).find((e) => e.type === cmd), ms)
}
/** A real F11 key press, to JARVIS's window. */
function pressF11() {
  ps(`$w = New-Object -ComObject WScript.Shell; [void]$w.AppActivate('J.A.R.V.I.S.'); Start-Sleep -Milliseconds 400; $w.SendKeys('{F11}')`)
}
/** The "Claude AI" readouts once they have settled (powered up, not "Connecting"). */
async function settledStatus(p, ms = 40000) {
  let last = null
  for (let i = Math.ceil(ms / 1500); i > 0; i--) {
    last = (await ask(p, 'read-status'))?.result ?? null
    if (last?.badge && !/Connecting|Standby/i.test(last.badge)) return last
    await sleep(1500)
  }
  return last
}

const micPrivacyKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged'
const micPrivacyBefore = ps(`(Get-ItemProperty -LiteralPath ${q(micPrivacyKey)} -ErrorAction SilentlyContinue).Value`)
const runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const runName = 'ai.jarvis.automotive.isolated-test'
const runBefore = ps(`(Get-ItemProperty -LiteralPath ${q(runKey)} -ErrorAction SilentlyContinue).${JSON.stringify(runName)}`, { allowFail: true })

try {
  // -- 1. off unless turned on ---------------------------------------------------
  section('1. Always Ready is off until the person turns it on')
  {
    const p = profile('off')
    launch(p)
    const started = await waitFor(() => events(p).find((e) => e.type === 'started'), 20000)
    check('a first start has Always Ready off', started && started.alwaysReady === false)
    await sleep(8000)
    check('no wake listener is started', listeners().length === 0)
    check('the window opens as before', visibleWindows().length === 1, visibleWindows())
    const ws = await ask(p, 'window-state')
    check('it opens full screen (as from the desktop shortcut)', ws?.fullScreen, ws)
    const closedAt = nowMs()
    closeWindow()
    check('the X hides JARVIS even with Always Ready off', await waitFor(() => since(p, closedAt).find((e) => e.type === 'window-hidden'), 8000))
    check('and no listener is started for it', listeners().length === 0)
    command(p, { cmd: 'tray-exit' })
    const gone = await waitFor(() => procs().length === 0, 20000, 500)
    check('Exit JARVIS ends it completely', gone, `${procs().length} processes left`)
  }

  // -- 2. on: tray, wake, duplicates, false wakes ---------------------------------
  section('2. Always Ready on: closing to the tray, waking by voice')
  const p = profile('on', { enabled: true, startWithWindows: false })
  {
    launch(p)
    const listening = await waitFor(() => events(p).find((e) => e.type === 'listener' && e.state === 'listening'), 30000)
    check('the listener starts and opens the microphone', listening, listening ? `${listening.engine} engine, ${listening.device}` : events(p).filter((e) => e.type === 'listener').at(-1))
    facts.engine = listening?.engine
    facts.device = listening?.device
    const ls = listeners()
    check('exactly one listener, owned by JARVIS', ls.length === 1 && mains().some((m) => m.pid === ls[0].ppid), ls)
    const owner = ls[0] ? ps(`$o = (Get-CimInstance Win32_Process -Filter 'ProcessId=${ls[0].pid}' | Invoke-CimMethod -MethodName GetOwner); '{0}\\{1}' -f $o.Domain, $o.User`) : ''
    const me = ps('[Security.Principal.WindowsIdentity]::GetCurrent().Name')
    const manifest = readFileSync(path.join(run, 'app', 'resources', 'wake', 'JarvisWake.exe')).toString('latin1')
    check('it runs as the signed-in user and asks for no elevation', owner === me && /level="asInvoker"/.test(manifest), { owner, me })
    // The window opening its own microphone stops the listener's stream; the
    // listener notices and starts again within a few seconds.
    await waitFor(() => micInUse().listener, 15000, 1000)
    const mic = micInUse()
    check('Windows shows the listener capturing from the microphone', mic.listener, mic)
    await sleep(12000) // the interface's own start-up
    facts.windowOpen = await sample(20)
    console.log(`  window open: ${JSON.stringify(facts.windowOpen.total)}`)

    const t = nowMs()
    closeWindow()
    const released = await waitFor(() => since(p, t).find((e) => e.type === 'window-hidden'), 8000)
    check('closing the window keeps JARVIS in the tray', released)
    await sleep(5000)
    check('no window is shown', visibleWindows().length === 0, visibleWindows())
    check('the listener is still running', listeners().length === 1)
    check('the AI backend stays up, so coming back is instant', port8787())
    facts.trayProcesses = procs().map((x) => `${x.name} ${(x.cmd.match(/--type=([a-z-]+)/) ?? [])[1] ?? 'main'}`)
    console.log(`  processes in the tray: ${facts.trayProcesses.join(', ')}`)
    facts.trayIdle = await sample(60)
    console.log(`  idle in the tray (60 s): ${JSON.stringify(facts.trayIdle.total)}; listener ${JSON.stringify(facts.trayIdle.listener)}`)
  }

  section('3. "Hey Jarvis" with the window closed')
  {
    const w = await wakeBy(p, ['hey0', 'hey1', 'hey2', 'hey3'])
    facts.wakeFromTray = w.attempts
    check('the wake phrase is heard from the tray', w.heard, w.attempts)
    if (w.heard) {
      const created = await waitFor(() => since(p, w.at).find((e) => e.type === 'window-shown' && e.woken), 5000)
      check('the hidden window is brought back for it', created)
      const shown = await waitFor(() => visibleWindows().length === 1, 15000, 500)
      check('the window is visible, and only one', shown && visibleWindows().length === 1, visibleWindows())
      const taken = await waitFor(() => since(p, w.at).find((e) => e.type === 'wake-taken'), 15000)
      check('the page takes the wake once', taken && since(p, w.at).filter((e) => e.type === 'wake-taken').length === 1)
      const rendererLog = () => {
        try {
          return readFileSync(path.join(p.dir, 'logs', 'renderer.log'), 'utf8')
        } catch {
          return ''
        }
      }
      const powered = await waitFor(() => /always ready: wake from the desktop \(offline\)/.test(rendererLog()), 10000)
      check('the page powers up from the ignition screen', powered)
      const answered = await waitFor(() => /always ready: booted, answering/.test(rendererLog()), 30000, 1000)
      check('after the start-up sequence he answers ("Yes, sir?"), listening for the question', answered)
      check('the backend is there with the window', await waitFor(() => port8787(), 15000, 500))
      const ws = await ask(p, 'window-state')
      check('opened by voice, it is full screen', ws?.fullScreen, ws)
      // This test's app has no API key: Claude must read "Not configured" once
      // the backend is connected, never "Online" and never "Offline".
      const st = await settledStatus(p)
      facts.claudeStatus = st
      check('the "Claude AI" status says Not configured (no key), not Online or Offline', st?.badge === 'Not configured' && /Not configured/.test(st?.row ?? ''), st)
      check('the Exit JARVIS button is on screen', st?.exitButton)
    }
  }

  section('4a. F11 and full screen')
  {
    let t = nowMs()
    pressF11()
    await sleep(1500)
    let ws = await ask(p, 'window-state')
    check('F11 leaves full screen', ws && !ws.fullScreen, ws)
    pressF11()
    await sleep(1500)
    ws = await ask(p, 'window-state')
    check('F11 again goes back to full screen', ws?.fullScreen, ws)
    await sleep(6000)
    const offs = since(p, t).filter((e) => e.type === 'listener' && e.state !== 'listening' && e.state !== 'starting')
    check('F11 does not interrupt the wake listener', listeners().length === 1 && offs.length === 0 && micInUse().listener, { listeners: listeners().length, offs, mic: micInUse() })
  }

  section('4. "Hi Jarvis" with the window already open')
  {
    await sleep(3000)
    const created = since(p, 0).filter((e) => e.type === 'window-created').length
    const w = await wakeBy(p, ['hi0', 'hi1', 'hi2', 'hi3'])
    facts.wakeWindowOpen = w.attempts
    check('"Hi Jarvis" is heard with the window open', w.heard, w.attempts)
    if (w.heard) {
      const shown = await waitFor(() => since(p, w.at).find((e) => e.type === 'window-shown' && e.woken), 5000)
      check('the existing window is brought forward, not a new one', shown && since(p, 0).filter((e) => e.type === 'window-created').length === created)
    }
    await sleep(2000)
    check('still exactly one window', visibleWindows().length === 1, visibleWindows())
    check('still exactly one JARVIS and one listener', mains().length === 1 && listeners().length === 1, { mains: mains().length, listeners: listeners().length })
  }

  section('5. Saying it twice in a row')
  {
    await sleep(5000)
    const t = nowMs()
    play('hey0')
    play('hi0')
    await sleep(4000)
    const wakes = since(p, t).filter((e) => e.type === 'wake').length
    check('two wake phrases back to back are one wake (cooldown)', wakes <= 1, `${wakes} wake(s)`)
    check('and never a second window', visibleWindows().length === 1 && since(p, t).filter((e) => e.type === 'window-created').length === 0)
  }

  section('6. "Jarvis" on its own, and similar, never wakes it')
  {
    await sleep(4500)
    const t = nowMs()
    for (const id of ['name0', 'name1', 'name2', 'name3', 'name4']) {
      play(id)
      await sleep(1200)
    }
    await sleep(2500)
    const wakes = since(p, t).filter((e) => e.type === 'wake')
    check('no wake from "Jarvis", "Jarvis, are you there?", "Okay Jarvis", "Thanks Jarvis"', wakes.length === 0, wakes)
  }

  section('7. Ordinary workshop conversation')
  {
    const t = nowMs()
    const started = Date.now()
    for (let i = 0; i < CLIPS.talk.length; i++) {
      play(`talk${i}`)
      await sleep(900)
    }
    await sleep(2500)
    const wakes = since(p, t).filter((e) => e.type === 'wake')
    facts.conversation = { sentences: CLIPS.talk.length, seconds: Math.round((Date.now() - started) / 1000), falseWakes: wakes.length }
    check(`no false wake in ${CLIPS.talk.length} workshop sentences (${facts.conversation.seconds} s)`, wakes.length === 0, wakes)
  }

  section('8. A second JARVIS is never started')
  {
    const before = mains()
    const t = nowMs()
    launch(p)
    await sleep(6000)
    check('starting JARVIS again leaves one JARVIS', mains().length === 1 && mains()[0].pid === before[0]?.pid, mains())
    check('and brings the existing window forward', since(p, t).find((e) => e.type === 'window-shown' && !e.woken))
    const t2 = nowMs()
    launch(p, ['--background'])
    await sleep(6000)
    check('a second start-at-sign-in launch does nothing at all', mains().length === 1 && !since(p, t2).find((e) => e.type.startsWith('window-')))
    check('still one listener', listeners().length === 1)
    // Closed to the tray, then opened again (the tray's Open JARVIS and a second
    // start both go through openWindow): full screen again.
    command(p, { cmd: 'close-window' })
    await waitFor(() => visibleWindows().length === 0, 10000, 500)
    const t3 = nowMs()
    launch(p)
    await waitFor(() => since(p, t3).find((e) => e.type === 'window-created'), 10000)
    await sleep(3000)
    const ws = await ask(p, 'window-state')
    check('reopened from the tray, it is full screen again', ws?.visible && ws?.fullScreen, ws)
    check('and still one window, one listener', visibleWindows().length === 1 && listeners().length === 1)
  }

  section('9. Stop and Start Listening (tray)')
  {
    let t = nowMs()
    command(p, { cmd: 'stop-listening' })
    const off = await waitFor(() => since(p, t).find((e) => e.type === 'listener' && e.state === 'off'), 8000)
    check('Stop Listening ends the listener', off && (await waitFor(() => listeners().length === 0, 5000)))
    await sleep(2000)
    const mic = micInUse()
    check('and Windows shows the listener released the microphone', !mic.listener, mic)
    t = nowMs()
    play('hey0')
    await sleep(3000)
    check('nothing wakes it while stopped', !since(p, t).find((e) => e.type === 'wake'))
    t = nowMs()
    command(p, { cmd: 'start-listening' })
    const on = await waitFor(() => since(p, t).find((e) => e.type === 'listener' && e.state === 'listening'), 15000)
    check('Start Listening brings it back', on && listeners().length === 1)
  }

  section('10. Microphone refused, then allowed again')
  {
    let t = nowMs()
    ps(`Set-ItemProperty -LiteralPath ${q(micPrivacyKey)} -Name Value -Value 'Deny'`)
    const blocked = await waitFor(() => since(p, t).find((e) => e.type === 'listener' && e.state === 'blocked'), 10000)
    check('with desktop apps refused the microphone, the listener says so and lets go', blocked)
    await sleep(2000)
    const mic = micInUse()
    check('the microphone is not held while refused', !mic.listener, mic)
    t = nowMs()
    ps(`Set-ItemProperty -LiteralPath ${q(micPrivacyKey)} -Name Value -Value ${q(micPrivacyBefore || 'Allow')}`)
    const back = await waitFor(() => since(p, t).find((e) => e.type === 'listener' && e.state === 'listening'), 15000)
    check('allowed again, it starts listening by itself', back)
  }

  section('11. The listener crashing')
  {
    const t = nowMs()
    const old = listeners()[0]?.pid
    ps(`Stop-Process -Id ${old} -Force`)
    const back = await waitFor(() => since(p, t).find((e) => e.type === 'listener' && e.state === 'listening'), 20000)
    check('a killed listener is restarted and listening again', back && listeners().length === 1 && listeners()[0].pid !== old, listeners())
  }

  section('12. Exit JARVIS (the button in the interface)')
  {
    // Booted by voice so the interface (and its Exit button) is up.
    if (!(await ask(p, 'read-status'))?.result?.exitButton) {
      await wakeBy(p, ['hey1', 'hey0', 'hey2'])
      await settledStatus(p)
    }
    // With unsaved work it asks first, naming it, and nothing stops.
    await ask(p, 'type-draft')
    await sleep(1000)
    await ask(p, 'press-exit')
    await sleep(1500)
    const asked = (await ask(p, 'read-status'))?.result
    check('with unsaved work, Exit asks first and names it', /A message typed and not sent/.test(asked?.dialog ?? ''), asked?.dialog)
    check('and nothing has stopped yet', mains().length === 1 && listeners().length === 1)
    const t = nowMs()
    const confirmed = await ask(p, 'confirm-exit')
    check('confirmed, Exit is carried out', confirmed?.result, confirmed)
    const gone = await waitFor(() => procs().length === 0, 15000, 500)
    check('Exit ends JARVIS, its wake listener and its backend: no process left', gone, procs())
    const mic = micInUse()
    check('Exit releases the microphone', !mic.listener && !mic.jarvis, mic)
    check('nothing listens on port 8787 after Exit', !port8787())
    check('the app logged an exit, not a crash', since(p, t - 5000).some((e) => e.type === 'exit') && since(p, t - 5000).some((e) => e.type === 'quit'))
    play('hey0')
    await sleep(5000)
    check('after Exit, "Hey Jarvis" does not bring it back', procs().length === 0)
  }

  section('12b. Exit with Always Ready on offers the tray; Close to tray keeps "Hey Jarvis"')
  {
    launch(p)
    await waitFor(() => listeners().length === 1 && visibleWindows().length === 1, 30000, 1000)
    // Powered up with INITIALISE, as from the desktop shortcut.
    await sleep(3000)
    await ask(p, 'power-on')
    let st = await settledStatus(p)
    check('powered up from the shortcut, the Exit button is there', st?.exitButton, st)
    // Full screen has no title bar: Exit is the only way out on screen, so it asks.
    await ask(p, 'press-exit')
    await sleep(1500)
    st = (await ask(p, 'read-status'))?.result
    check('with nothing unsaved, Exit still asks while Always Ready is on', /Close to tray/.test(st?.dialog ?? ''), st?.dialog)
    check('and nothing has stopped yet', mains().length === 1 && listeners().length === 1)
    let t = nowMs()
    await ask(p, 'choose-tray')
    const released = await waitFor(() => since(p, t).find((e) => e.type === 'window-hidden'), 10000)
    check('Close to tray releases the window', released && visibleWindows().length === 0)
    const listener = listeners()[0]?.pid
    check('and the listener keeps running', mains().length === 1 && listeners().length === 1, listeners())
    const woke = await wakeBy(p, ['hey0', 'hey1', 'hey2'])
    check('"Hey Jarvis" after Close to tray opens it again', woke.heard && (await waitFor(() => visibleWindows().length === 1, 15000, 500)), woke.attempts)
    const ws = await ask(p, 'window-state')
    check('reopened by voice after Close to tray, it is full screen', ws?.fullScreen, ws)
    check('still one window and one listener, the same one', visibleWindows().length === 1 && listeners().length === 1 && listeners()[0]?.pid === listener, listeners())
    await settledStatus(p)
    await ask(p, 'press-exit')
    await sleep(1500)
    t = nowMs()
    const confirmed = await ask(p, 'confirm-exit')
    check('Exit completely, chosen, is carried out', /Exit completely/.test(confirmed?.result ?? ''), confirmed)
    const gone = await waitFor(() => procs().length === 0, 15000, 500)
    check('Exit completely stops everything', gone, procs())
    const mic = micInUse()
    check('and the microphone is released', !mic.listener && !mic.jarvis, mic)
  }

  section('12c. Exit JARVIS (tray), still there')
  launch(p)
  await waitFor(() => listeners().length === 1, 30000, 1000)
  await sleep(4000)
  await quitAndCheck(p, 'from the tray')

  // -- start with Windows ----------------------------------------------------------
  section('13. Start with Windows')
  if (runBefore) {
    check('start with Windows (skipped: an entry named ai.jarvis.automotive already exists and is left alone)', true, runBefore)
  } else {
    const s = profile('signin', { enabled: true, startWithWindows: false })
    launch(s)
    await waitFor(() => events(s).find((e) => e.type === 'listener' && e.state === 'listening'), 30000)
    let t = nowMs()
    command(s, { cmd: 'settings', patch: { startWithWindows: true } })
    const set = await waitFor(() => since(s, t).find((e) => e.type === 'settings-result'), 8000)
    check('turning it on is accepted', set?.startWithWindows === true, set)
    const entry = ps(`(Get-ItemProperty -LiteralPath ${q(runKey)}).${JSON.stringify(runName)}`, { allowFail: true })
    facts.runEntry = entry
    check('a per-user sign-in entry runs this JARVIS.exe with --background', entry.includes(exeWin) && entry.includes('--background'), entry)
    await quitAndCheck(s, 'before sign-in')
    // What Windows runs at sign-in, plus the test profile (so the real one is untouched).
    t = nowMs()
    launch(s, ['--background'])
    const started = await waitFor(() => since(s, t).find((e) => e.type === 'started'), 20000)
    check('started as at sign-in: in the tray, Always Ready on', started?.background === true && started?.alwaysReady === true)
    const listening = await waitFor(() => since(s, t).find((e) => e.type === 'listener' && e.state === 'listening'), 30000)
    check('listening from sign-in', listening)
    await sleep(4000)
    check('no window at sign-in', visibleWindows().length === 0 && !since(s, t).find((e) => e.type === 'window-created'))
    check('no AI backend at sign-in', !port8787())
    facts.signInIdle = await sample(30)
    const w = await wakeBy(s, ['hey1', 'hey0', 'hey2'])
    check('"Hey Jarvis" after sign-in opens JARVIS', w.heard && (await waitFor(() => visibleWindows().length === 1, 15000, 500)), w.attempts)
    t = nowMs()
    command(s, { cmd: 'settings', patch: { startWithWindows: false } })
    await waitFor(() => since(s, t).find((e) => e.type === 'settings-result'), 8000)
    const after = ps(`(Get-ItemProperty -LiteralPath ${q(runKey)}).${JSON.stringify(runName)}`, { allowFail: true })
    check('turning it off removes the sign-in entry', !after, after)
    await quitAndCheck(s, 'after sign-in')
  }

  // -- JARVIS itself crashing ----------------------------------------------------------
  section('14. JARVIS crashing while in the tray')
  {
    launch(p)
    await waitFor(() => events(p).filter((e) => e.type === 'listener' && e.state === 'listening').length >= 4, 30000)
    await sleep(6000)
    closeWindow()
    await sleep(4000)
    const main = mains()[0]
    check('in the tray with its listener', main && listeners().length === 1)
    ps(`Stop-Process -Id ${main.pid} -Force`)
    const gone = await waitFor(() => listeners().length === 0, 10000, 500)
    check('the listener ends by itself when JARVIS dies (no orphan holding the microphone)', gone, listeners())
    await waitFor(() => procs().length === 0, 10000, 500)
    check('nothing is left running', procs().length === 0, procs())
    const mic = micInUse()
    check('the microphone is released', !mic.listener && !mic.jarvis, mic)
  }
} finally {
  // Put back what the test changed, whatever happened.
  ps(`Set-ItemProperty -LiteralPath ${q(micPrivacyKey)} -Name Value -Value ${q(micPrivacyBefore || 'Allow')}`, { allowFail: true })
  if (!runBefore) ps(`Remove-ItemProperty -LiteralPath ${q(runKey)} -Name ${q(runName)} -ErrorAction SilentlyContinue`, { allowFail: true })
  for (const x of procs()) ps(`Stop-Process -Id ${x.pid} -Force -ErrorAction SilentlyContinue`, { allowFail: true })
  const restored = ps(`(Get-ItemProperty -LiteralPath ${q(micPrivacyKey)}).Value`)
  console.log(`\nmicrophone privacy setting restored: ${restored} (was ${micPrivacyBefore || 'unset'})`)
}

const passed = checks.filter((c) => c.ok).length
writeFileSync(path.join(run, 'summary.json'), JSON.stringify({ passed, total: checks.length, checks, facts }, null, 2))
console.log(`\n${passed}/${checks.length} checks passed. Details: ${runWin}\\summary.json`)
process.exit(passed === checks.length ? 0 : 1)
