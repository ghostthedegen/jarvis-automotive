/**
 * The install-and-update test, on real Windows, from WSL.
 *
 *   npm run desktop:update-test
 *
 * Builds three test-channel installers (0.1.0, 0.1.1, 0.1.2) signed with a
 * throwaway key, installs the first, and drives the installed app through a
 * feed served from here (127.0.0.1:8799):
 *
 *   1. baseline installs; a diagnostic case and a setting are saved
 *   2. update server down          -> JARVIS starts and works, reports the error
 *   3. manifest signed by a stranger -> refused, nothing downloaded
 *   4. installer corrupted on the server -> downloaded, refused, never run
 *   5. 0.1.1 offered               -> downloaded, verified, installed on quit
 *   6. after the update            -> 0.1.1 runs; case, setting, bridge, Claude all there
 *   7. 0.1.2 offered, "Restart and install" -> refused while work is unsaved,
 *      then installs and JARVIS comes back as 0.1.2 with the case still there
 *
 * Everything is "JARVIS Update Test": its own install folder, uninstall entry,
 * shortcuts and %APPDATA% profile. The installed JARVIS and its data are never
 * touched, and the run proves it (test-guard.mjs):
 *
 *   - it refuses to start, and again just before installing, if a JARVIS
 *     Update Test install or its folder already exists, or the app is running
 *     — that is someone's, and this run will not remove it;
 *   - each build must carry the test identity and channel, each installer the
 *     test product name, before anything is installed;
 *   - the installer is told its folder (/D=...\Programs\JARVIS-Update-Test);
 *   - only an install this run made, in that folder, holding the test
 *     executable, is ever uninstalled — never Programs\JARVIS or JARVIS-Dev;
 *   - JARVIS, JARVIS (Dev) and %APPDATA%\JARVIS\Local Storage are listed
 *     before and after, and must not have changed.
 *
 * The test app is uninstalled at the end; its profile is left for inspection
 * and its path printed. Results: release/update-test/<run>/report.json.
 * It leaves its own build in release/win-unpacked; desktop:install-dev refuses
 * that build, so run `npm run desktop:pack` before installing JARVIS (Dev).
 */

import { execFile as execFileCb, execFileSync, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import asar from '@electron/asar'
import { checkTestBuild, checkTestCleanup, checkTestInstallDir, checkTestInstaller, TEST_EXE } from './test-guard.mjs'

const execFile = promisify(execFileCb)
const PORT = 8799
const FEED = `http://127.0.0.1:${PORT}/test/`
const VERSIONS = ['0.1.0', '0.1.1', '0.1.2']
const run = path.resolve('release', 'update-test', new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(path.join(run, 'feed'), { recursive: true })
const results = []
const record = (step, ok, detail) => {
  results.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}

if (!process.env.WSL_DISTRO_NAME) throw new Error('Run this inside WSL.')
const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c' })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// -- Windows side --------------------------------------------------------------

const tempWin = ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')
const workWin = `${tempWin}\\jarvis-update-test`
mkdirSync(toWsl(workWin), { recursive: true })
const local = ps('[Environment]::GetFolderPath("LocalApplicationData")')
const installDir = `${local}\\Programs\\JARVIS-Update-Test`
const exeWin = `${installDir}\\JARVIS-Update-Test.exe`
const versionOf = () => ps(`if (Test-Path -LiteralPath '${exeWin}') { (Get-Item -LiteralPath '${exeWin}').VersionInfo.ProductVersion } else { '' }`)
/** Where Windows says the test app is installed: the folder of its registered uninstaller. */
const registeredDir = () =>
  ps(`Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall | ForEach-Object { $p = Get-ItemProperty $_.PSPath; if ($p.DisplayName -eq 'JARVIS Update Test') { Split-Path ($p.UninstallString -replace '^"([^"]+)".*$', '$1') } }`)
const installerRunning = () => ps(`@(Get-Process | Where-Object { $_.Path -like '*JARVIS-Update-Test-Setup*' }).Count`) !== '0'
const appRunning = () => ps(`@(Get-Process JARVIS-Update-Test -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exeWin}' }).Count`) !== '0'

const appData = ps('[Environment]::GetFolderPath("ApplicationData")')
const unsafeDir = checkTestInstallDir(installDir, local)
if (unsafeDir) throw new Error(`refusing to run: ${unsafeDir}`)

// An install, or any folder, already there is not this run's: the uninstaller
// at the end removes its folder recursively, so the run must start from none.
const dirExists = () => ps(`Test-Path -LiteralPath '${installDir}'`) === 'True'
const existing = () =>
  versionOf() || registeredDir() || appRunning() || dirExists()
    ? `A "JARVIS Update Test" install, or the folder ${installDir}, already exists${registeredDir() ? ` (registered at ${registeredDir()})` : ''}, or the app is running. ` +
      'This test will not touch it. Close it and uninstall or move it yourself, then run this again.'
    : ''
// Before building anything.
if (existing()) {
  console.error(existing())
  process.exit(1)
}

/** Every file of the real installs and the real saved data: path, size, time. */
const protectedState = () =>
  createHash('sha256')
    .update(
      ps(`foreach ($r in @('${local}\\Programs\\JARVIS', '${local}\\Programs\\JARVIS-Dev', '${appData}\\JARVIS\\Local Storage')) {
        if (Test-Path -LiteralPath $r) { Get-ChildItem -LiteralPath $r -Recurse -File -Force | Sort-Object FullName | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" } } else { "$r|absent" }
      }`),
    )
    .digest('hex')
const protectedBefore = protectedState()
let owned = false

// -- keys and builds ---------------------------------------------------------

const keyId = `test-${Date.now()}`
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const testKeys = path.join(run, 'test-keys.json')
writeFileSync(testKeys, JSON.stringify({ [keyId]: publicKey.export({ format: 'jwk' }).x }))
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

console.log(`run folder: ${run}\nbuilding the interface once`)
execFileSync('npm', ['run', 'build'], { stdio: 'inherit' })
const installers = {}
for (const v of VERSIONS) {
  console.log(`\n== packaging test build ${v}`)
  execFileSync(process.execPath, ['desktop/scripts/pack.mjs', '--installer'], {
    stdio: 'inherit',
    env: { ...process.env, JARVIS_UPDATE_CHANNEL: 'test', JARVIS_RELEASE_VERSION: v, JARVIS_UPDATE_FEED: FEED, JARVIS_UPDATE_TEST_KEYS: testKeys },
  })
  let info = null
  try {
    info = JSON.parse(asar.extractFile('release/win-unpacked/resources/app.asar', 'desktop/build-info.json').toString())
  } catch {
    // checkTestBuild says what is wrong
  }
  const notTest = checkTestBuild(info)
  if (notTest) throw new Error(`refusing to use build ${v}: ${notTest}`)
  const name = `JARVIS-Update-Test-Setup-${v}.exe`
  copyFileSync(path.join('release', name), path.join(run, name))
  installers[v] = path.join(run, name)
}
for (const [v, file] of Object.entries(installers)) {
  const product = ps(`(Get-Item -LiteralPath '${execFileSync('wslpath', ['-w', file], { encoding: 'utf8' }).trim()}').VersionInfo.ProductName`)
  const wrong = checkTestInstaller(product)
  if (wrong) throw new Error(`refusing to run installer ${v}: ${wrong}`)
}

function envelope(file, version, key = privateKey, id = keyId) {
  const bytes = readFileSync(file)
  const manifest = {
    product: 'jarvis-automotive',
    channel: 'test',
    version,
    commit,
    file: path.basename(file),
    size: bytes.length,
    sha512: createHash('sha512').update(bytes).digest('base64'),
    releasedAt: new Date().toISOString(),
  }
  const payload = Buffer.from(JSON.stringify(manifest))
  return JSON.stringify({ keyId: id, payload: payload.toString('base64'), sig: sign(null, payload, key).toString('base64') })
}

// -- the feed ------------------------------------------------------------------

let routes = {} // '/test/<name>' -> Buffer | string
const hits = []
const server = http.createServer((req, res) => {
  hits.push(req.url)
  const body = routes[req.url]
  if (body === undefined) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'content-type': req.url.endsWith('.json') ? 'application/json' : 'application/octet-stream' })
  res.end(body)
})
const serve = (on) =>
  on ? new Promise((r) => server.listen(PORT, '127.0.0.1', r)) : new Promise((r) => (server.listening ? server.close(r) : r()))

async function waitFor(fn, seconds, what) {
  const until = Date.now() + seconds * 1000
  while (Date.now() < until) {
    if (await fn()) return true
    await sleep(2000)
  }
  console.log(`timed out waiting for ${what}`)
  return false
}

let probeN = 0
async function probe(flags = [], timeoutS = 240) {
  const out = `${workWin}\\probe-${++probeN}.json`
  try {
    await execFile(toWsl(exeWin), [`--update-probe=${out}`, ...flags], { timeout: timeoutS * 1000 })
  } catch (err) {
    console.log(`probe ${probeN} exited abnormally: ${err.message.split('\n')[0]}`)
  }
  const report = JSON.parse(readFileSync(toWsl(out), 'utf8'))
  writeFileSync(path.join(run, `probe-${probeN}.json`), JSON.stringify(report, null, 2))
  return report
}

// The bridge, as the developer runs it, for the "after the update" checks.
let bridge = null
const bridgeUp = () => fetch('http://127.0.0.1:8787/health').then((r) => r.ok, () => false)
if (!(await bridgeUp())) {
  console.log('starting the bridge for this test (read-only, stops when the test ends)')
  bridge = spawn(process.execPath, ['bridge/server.mjs'], {
    env: { ...process.env, JARVIS_EXIT_WITH_STDIN: '1', JARVIS_BRIDGE_HOST: '127.0.0.1' },
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  await waitFor(bridgeUp, 60, 'the bridge')
}

try {
  // 1. baseline
  copyFileSync(installers['0.1.0'], toWsl(`${workWin}\\setup-0.1.0.exe`))
  // Again, just before installing: the builds take minutes.
  const appeared = existing()
  if (appeared) throw new Error(appeared)
  owned = true
  ps(`Start-Process -Wait -FilePath '${workWin}\\setup-0.1.0.exe' -ArgumentList '/S','/D=${installDir}'`)
  // Never run anything if the test app landed anywhere but its own folder.
  if (registeredDir() !== installDir) throw new Error(`the test app installed to "${registeredDir()}", not ${installDir}; stopping`)
  record('baseline 0.1.0 installs silently, per user, no admin, in its own folder', versionOf() === '0.1.0', registeredDir())

  // 2. server down, and seed the profile
  const p2 = await probe(['--update-probe-seed', '--update-probe-wait=40'])
  record('with the update server down JARVIS starts and reports it', p2.version === '0.1.0' && p2.updater?.status === 'error' && !p2.error, p2.updater?.error)
  record('a diagnostic case and a setting are saved in the test profile', p2.storage?.markerCase?.dtc === 'P0299' && p2.storage?.answerDetail === 'detailed', p2.userData)
  record('the test profile is not the real one', !/\\JARVIS$/.test(p2.userData ?? ''), p2.userData)

  await serve(true)

  // 3. forged manifest
  const stranger = generateKeyPairSync('ed25519').privateKey
  routes = { '/test/latest.json': envelope(installers['0.1.1'], '0.1.1', stranger), '/test/JARVIS-Update-Test-Setup-0.1.1.exe': readFileSync(installers['0.1.1']) }
  hits.length = 0
  const p3 = await probe(['--update-probe-wait=40'])
  record('a manifest signed by an unknown key is refused', p3.updater?.status === 'error' && /signature/.test(p3.updater.error), p3.updater?.error)
  record('…and the installer is never fetched', !hits.some((h) => h.endsWith('.exe')), hits)

  // 4. corrupted installer
  const bad = Buffer.from(readFileSync(installers['0.1.1']))
  bad[bad.length >> 1] ^= 0xff
  routes = { '/test/latest.json': envelope(installers['0.1.1'], '0.1.1'), '/test/JARVIS-Update-Test-Setup-0.1.1.exe': bad }
  const p4 = await probe(['--update-probe-wait=120'])
  record('a corrupted installer is downloaded, refused and not run', p4.updater?.status === 'error' && /checksum/.test(p4.updater.error) && versionOf() === '0.1.0', p4.updater?.error)

  // 5. the real update, installed on quit
  routes['/test/JARVIS-Update-Test-Setup-0.1.1.exe'] = readFileSync(installers['0.1.1'])
  const p5 = await probe(['--update-probe-wait=180'])
  record('0.1.1 is found, downloaded and verified', p5.updater?.status === 'ready' && p5.updater.available?.version === '0.1.1', p5.updater?.progress)
  await waitFor(() => !installerRunning() && versionOf() === '0.1.1', 240, 'the installer')
  record('closing JARVIS installed 0.1.1', versionOf() === '0.1.1', versionOf())

  // 6. after the update
  const p6 = await probe(['--update-probe-wait=40', '--update-probe-claude'])
  record('0.1.1 runs and sees no newer update', p6.version === '0.1.1' && p6.updater?.status === 'current', p6.updater?.status)
  record('the diagnostic case survived the update', p6.storage?.markerCase?.notes === 'Saved before the update.', p6.storage?.markerCase)
  record('the setting survived the update', p6.storage?.answerDetail === 'detailed')
  record('the page reaches the bridge after the update', p6.bridge?.ok === true, p6.bridge)
  record('Claude answers through the bridge after the update', p6.claude?.ok === true, p6.claude)

  // 7. restart and install, refused while unsaved
  routes = { '/test/latest.json': envelope(installers['0.1.2'], '0.1.2'), '/test/JARVIS-Update-Test-Setup-0.1.2.exe': readFileSync(installers['0.1.2']) }
  const p7 = await probe(['--update-probe-wait=180', '--update-probe-restart'])
  record('"Restart and install" is refused while work is unsaved', p7.restartWhileUnsaved === false)
  record('…and goes ahead once it is saved', p7.restart === true)
  await waitFor(() => !installerRunning() && versionOf() === '0.1.2' && appRunning(), 240, 'the update and relaunch')
  record('JARVIS came back by itself as 0.1.2', versionOf() === '0.1.2' && appRunning(), versionOf())
  ps(`Get-Process JARVIS-Update-Test -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exeWin}' } | ForEach-Object { $_.CloseMainWindow() | Out-Null }`)
  await waitFor(() => !appRunning(), 30, 'the relaunched app to close')
  const p8 = await probe(['--update-probe-wait=20'])
  record('the case is still there in 0.1.2', p8.version === '0.1.2' && p8.storage?.markerCase?.dtc === 'P0299', p8.storage?.cases)
} catch (err) {
  record('test run', false, String(err.stack || err))
} finally {
  await serve(false)
  if (bridge) bridge.stdin.end()
  if (owned && appRunning()) ps(`Get-Process JARVIS-Update-Test -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exeWin}' } | Stop-Process`)
  // Uninstall only what this run installed, from where it installed it. Anything
  // else — landed elsewhere, a protected folder, no test executable — is left
  // in place and reported, for a person to look at.
  const dir = registeredDir()
  const hasTestExe = !!dir && !dir.includes('\n') && ps(`Test-Path -LiteralPath '${dir}\\${TEST_EXE}'`) === 'True'
  const keep = checkTestCleanup({ owned, dir, installDir, hasTestExe, localAppData: local })
  if (!keep) {
    ps(`Get-ChildItem -LiteralPath '${dir}' -Filter 'Uninstall *.exe' | ForEach-Object { Start-Process -Wait -FilePath $_.FullName -ArgumentList '/S','/currentuser' }`)
    await waitFor(() => !versionOf() && !registeredDir(), 60, 'the uninstaller')
    // NSIS leaves the emptied folder behind; non-recursive, so only if empty.
    ps(`if (Test-Path -LiteralPath '${installDir}') { Remove-Item -LiteralPath '${installDir}' -ErrorAction SilentlyContinue }`)
    record('the test app was uninstalled', !versionOf() && !registeredDir())
  } else if (owned && dir) {
    record('the test app was uninstalled', false, `left in place, not uninstalled: ${keep}`)
  }
  record('JARVIS, JARVIS (Dev) and their saved data were not touched', protectedState() === protectedBefore, 'program folders and %APPDATA%\\JARVIS\\Local Storage, before and after (using JARVIS during the test also changes them)')
  const report = { commit, keyId, feed: FEED, installers: Object.keys(installers), results }
  writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2))
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} passed. Report: ${path.join(run, 'report.json')}`)
  console.log(`Test profile left for inspection: ${ps('[Environment]::GetFolderPath("ApplicationData")')}\\JARVIS Update Test`)
  process.exitCode = failed ? 1 : 0
}
