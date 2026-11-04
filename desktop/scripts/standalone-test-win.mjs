/**
 * Does the packaged app run on its own on Windows — no WSL, no Node, no
 * repository — and does it behave when AI is missing, working, or unreachable?
 *
 *   npm run desktop:pack && npm run desktop:standalone-test
 *
 * Everything happens in a fresh folder under %TEMP% (jarvis-standalone-<time>),
 * printed at the start, and nothing installed is touched: release/win-unpacked
 * is copied there and run from the copy, each scenario with its own new profile
 * (--self-test-profile), so the mechanic's %APPDATA%\JARVIS is never read.
 *
 *   1. fresh PC     no config, no credential: the app starts its own backend,
 *                   garage records work, a question gets "AI is not set up"
 *   2. AI reachable a stand-in Claude API service (bridge/providers/fake-claude.mjs)
 *                   running on Windows under a stock Electron, a test token
 *                   handed over once: a question goes through the backend,
 *                   calls a JARVIS tool and comes back answered
 *   3. AI down      the same, service stopped: "can't reach the AI service"
 *   4. AI disabled  ai.provider "none", run twice on one profile: garage
 *                   records and PDF/CSV diagnostics work, and the second
 *                   launch reads back what the first one saved
 *
 * While each runs, the processes the app started are sampled: the backend must
 * be the app's own utility process, nothing may run wsl.exe or node.exe, and
 * the only listening socket is 127.0.0.1:8787. After each, nothing may be left.
 *
 * The stand-in service proves the plumbing, not Claude: no real AI answer is
 * produced here, and none is claimed.
 */

import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

const FAKE_PORT = 18790
const FAKE_TOKEN = 'jvs_standalone_test_token_0123456789'

const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    cwd: '/mnt/c',
    maxBuffer: 1 << 26,
  })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const q = (s) => `'${String(s).replace(/'/g, "''")}'`

if (!existsSync('release/win-unpacked/JARVIS.exe')) throw new Error('run `npm run desktop:pack` first')
const listening = ps('(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count')
if (listening !== '0') throw new Error('something is already listening on port 8787 (a running JARVIS?); close it first')

const tempWin = ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')
const runWin = `${tempWin}\\jarvis-standalone-${new Date().toISOString().replace(/[:.]/g, '-')}`
const run = toWsl(runWin)
mkdirSync(run, { recursive: true })
console.log(`run folder: ${runWin}`)

console.log('copying the packaged app…')
cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

// A stock Electron (fuses intact) to run the stand-in service as Node on Windows.
const zip = path.join(homedir(), '.cache', 'electron', `electron-v${JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version}-win32-x64.zip`)
if (!existsSync(zip)) throw new Error(`no Windows Electron at ${zip}; run desktop:installer once to fetch it`)
cpSync(zip, path.join(run, 'electron.zip'))
ps(`Expand-Archive -LiteralPath ${q(`${runWin}\\electron.zip`)} -DestinationPath ${q(`${runWin}\\node`)}`)
mkdirSync(path.join(run, 'fake'))
cpSync('bridge/providers/fake-claude.mjs', path.join(run, 'fake', 'fake-claude.mjs'))

const audioWin = `${tempWin}\\jarvis-selftest`
const audio = existsSync(toWsl(audioWin)) ? audioWin : ''

/** The app's processes (by path, so only this copy) and what they listen on. */
function sample() {
  const out = ps(`
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine
    $app = @($all | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} })
    $ids = @($app | ForEach-Object { $_.ProcessId })
    $kids = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $_.Name -ne 'JARVIS.exe' } | ForEach-Object { $_.Name })
    $utility = @($app | Where-Object { $_.CommandLine -like '*--type=utility*' -and $_.CommandLine -like '*node.mojom.NodeService*' }).Count
    $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" })
    @{ count = $app.Count; utility = $utility; children = $kids; listen = $listen } | ConvertTo-Json -Compress`)
  const s = JSON.parse(out)
  return { count: s.count, utility: s.utility, children: [].concat(s.children ?? []), listen: [].concat(s.listen ?? []) }
}

/** One self-test run, sampled every few seconds while it lasts. */
async function selfTest(name, { env = {}, ask, profileName = name }) {
  const profile = `${runWin}\\profile-${profileName}`
  const report = `${runWin}\\report-${name}.json`
  const args = [
    `--self-test=${report}`,
    `--self-test-profile=${profile}`,
    `--self-test-ask=${encodeURIComponent(ask)}`,
    ...(audio ? [`--self-test-audio=${audio}`] : []),
  ]
  const setEnv = Object.entries({ JARVIS_DESKTOP_CONFIG: `${runWin}\\no-config.json`, ...env })
    .map(([k, v]) => `$env:${k} = ${q(v)};`)
    .join(' ')
  console.log(`\n[${name}] running the self-test…`)
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `${setEnv} $p = Start-Process -FilePath ${q(exeWin)} -ArgumentList ${args.map(q).join(',')} -PassThru -Wait; exit $p.ExitCode`,
  ], { cwd: '/mnt/c', stdio: 'ignore' })
  const samples = []
  const exited = new Promise((r) => child.on('exit', r))
  let done = false
  void exited.then(() => (done = true))
  while (!done) {
    await new Promise((r) => setTimeout(r, 4000))
    if (!done) samples.push(sample())
  }
  await new Promise((r) => setTimeout(r, 2000))
  const after = sample()
  const portFree = ps('(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count') === '0'
  return { report: JSON.parse(readFileSync(toWsl(report), 'utf8')), samples, after, portFree, profile }
}

const results = []
const check = (scenario, what, ok, detail = '') => {
  results.push({ scenario, what, ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ` — ${detail}` : ''}`)
}

function common(name, r) {
  const live = r.samples.filter((s) => s.count > 0)
  check(name, 'self-test completed', r.report.ok === true, r.report.error ?? '')
  check(name, 'backend started inside the app (embedded mode)', r.report.bridge?.mode === 'embedded' && r.report.bridge?.state === 'running', JSON.stringify(r.report.bridge))
  check(name, 'backend is the app\'s own utility process', live.some((s) => s.utility >= 1), `max ${Math.max(0, ...live.map((s) => s.utility))}`)
  // powershell.exe is the self-test's own Excel check (lib/selftest.cjs,
  // excelChecks), not something the app runs; it is listed, not failed.
  const kids = [...new Set(live.flatMap((s) => s.children))]
  check(name, 'no wsl.exe, node.exe, bash or cmd started by the app', !kids.some((k) => /^(wsl|wslhost|node|bash|cmd)\.exe$/i.test(k)), `children seen: ${kids.join(', ') || 'none'}`)
  const ports = [...new Set(live.flatMap((s) => s.listen))]
  check(name, 'only 127.0.0.1:8787 is listening', ports.length > 0 && ports.every((p) => p === '127.0.0.1:8787'), ports.join(', ') || 'none seen')
  check(name, 'socket opens with this launch\'s key, refused without it', r.report.page?.bridgeSocket?.open === true && r.report.page?.bridgeSocket?.openWithoutKey === false, JSON.stringify(r.report.page?.bridgeSocket))
  const garage = r.report.page?.garage?.steps ?? []
  check(name, 'garage records (no AI needed)', garage.length > 0 && garage.every((s) => s.ok), `${garage.filter((s) => s.ok).length}/${garage.length} steps`)
  const scan = r.report.page?.scanImport
  check(name, 'PDF and CSV diagnostics import and are saved (no AI needed)', scan?.ok === true, JSON.stringify(scan?.imports?.map((x) => `${x.file}: ${x.saved ? `${x.kind}, ${x.codes} codes, ${x.measurements} measurements, ${x.recordings} recordings` : 'NOT SAVED'}`) ?? scan))
  check(name, 'everything gone after quitting', r.after.count === 0 && r.portFree, `processes ${r.after.count}, port ${r.portFree ? 'free' : 'held'}`)
}

// 1. A fresh PC: nothing set up.
const fresh = await selfTest('fresh', { ask: 'Hello Jarvis' })
common('fresh', fresh)
check('fresh', 'health says AI is not set up', fresh.report.bridge?.ai?.code === 'no_credential', JSON.stringify(fresh.report.bridge?.ai))
check('fresh', 'a question is answered with the plain "not set up" sentence', fresh.report.page?.aiAsk?.code === 'no_credential', fresh.report.page?.aiAsk?.error ?? '')

// 2. The AI service reachable, a test token handed over once.
const fakeLogWin = `${runWin}\\fake-requests.jsonl`
const fakePid = ps(`
  $env:ELECTRON_RUN_AS_NODE = '1'
  $p = Start-Process -FilePath ${q(`${runWin}\\node\\electron.exe`)} -ArgumentList ${q(`${runWin}\\fake\\fake-claude.mjs`)},'${FAKE_PORT}',${q(fakeLogWin)} -PassThru -WindowStyle Hidden
  $p.Id`)
await new Promise((r) => setTimeout(r, 2500))
const configWin = `${runWin}\\config-fake.json`
writeFileSync(toWsl(configWin), JSON.stringify({ ai: { baseUrl: `http://127.0.0.1:${FAKE_PORT}` } }, null, 2))
const reachable = await selfTest('reachable', {
  env: { JARVIS_DESKTOP_CONFIG: configWin, JARVIS_AI_TOKEN: FAKE_TOKEN },
  ask: 'please use a tool',
})
common('reachable', reachable)
check('reachable', 'the question went through the backend, a JARVIS tool ran, and the answer came back',
  reachable.report.page?.aiAsk?.text === 'Tool finished. Hello from the test service.', JSON.stringify(reachable.report.page?.aiAsk))
const seen = existsSync(toWsl(fakeLogWin)) ? readFileSync(toWsl(fakeLogWin), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
check('reachable', 'the service saw a bearer token and never an API key header', seen.length >= 2 && seen.every((r) => r.bearer && !r.apiKey), `${seen.length} requests`)
const credFile = toWsl(`${reachable.profile}\\ai-credential.json`)
const stored = existsSync(credFile) ? readFileSync(credFile, 'utf8') : ''
check('reachable', 'the token is stored encrypted (DPAPI), not in plain text', stored.includes('"kind":"token"') && !stored.includes(FAKE_TOKEN))
const logs = reachable.report.logs ? toWsl(reachable.report.logs) : ''
const logText = ['main.log', 'bridge.log', 'renderer.log'].map((f) => (logs && existsSync(path.join(logs, f)) ? readFileSync(path.join(logs, f), 'utf8') : '')).join('\n')
check('reachable', 'the token appears in no log', logText.length > 0 && !logText.includes(FAKE_TOKEN))

// 3. The same, with the service gone. Each scenario has a new profile, so the
// token is handed over again: the failure must be the network, not set-up.
ps(`Stop-Process -Id ${Number(fakePid)} -Force`)
const down = await selfTest('down', {
  env: { JARVIS_DESKTOP_CONFIG: configWin, JARVIS_AI_TOKEN: FAKE_TOKEN },
  ask: 'Hello Jarvis',
})
common('down', down)
check('down', 'health says AI is configured', down.report.bridge?.ai?.ready === true, JSON.stringify(down.report.bridge?.ai))
check('down', 'an unreachable service gets "can\'t reach the AI service"', down.report.page?.aiAsk?.code === 'offline', JSON.stringify(down.report.page?.aiAsk))

// 4. AI switched off, twice on one profile: what the first launch saved, the
// second must read back from disk.
const offConfigWin = `${runWin}\\config-ai-off.json`
writeFileSync(toWsl(offConfigWin), JSON.stringify({ ai: { provider: 'none' } }, null, 2))
const off = await selfTest('disabled', { env: { JARVIS_DESKTOP_CONFIG: offConfigWin }, ask: 'Hello Jarvis' })
common('disabled', off)
check('disabled', 'health says AI is switched off', off.report.bridge?.ai?.code === 'disabled', JSON.stringify(off.report.bridge?.ai))
check('disabled', 'a question gets "AI is switched off"', off.report.page?.aiAsk?.code === 'disabled', off.report.page?.aiAsk?.error ?? '')
const again = await selfTest('disabled-relaunch', { env: { JARVIS_DESKTOP_CONFIG: offConfigWin }, ask: 'Hello Jarvis', profileName: 'disabled' })
common('disabled-relaunch', again)
check('disabled-relaunch', 'garage records saved by the previous launch are read back', again.report.page?.garage?.restart?.combinedRecordsReloaded === true, JSON.stringify(again.report.page?.garage?.restart))
const before = off.report.page?.scanImport?.atStart ?? 0
check('disabled-relaunch', 'diagnostic cases saved by the previous launch are read back', (again.report.page?.scanImport?.atStart ?? 0) >= before + 3, `${again.report.page?.scanImport?.atStart} saved at start`)

const failed = results.filter((r) => !r.ok)
writeFileSync(path.join(run, 'summary.json'), JSON.stringify({ results, fresh: fresh.report, reachable: reachable.report, down: down.report, disabled: off.report, relaunch: again.report }, null, 2))
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Details: ${runWin}\\summary.json`)
process.exit(failed.length ? 1 : 0)
