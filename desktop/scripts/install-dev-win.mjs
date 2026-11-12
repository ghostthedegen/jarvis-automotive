/**
 * Install the DEVELOPMENT desktop build on this Windows machine, from WSL.
 *
 *   npm run desktop:pack          # build release/win-unpacked
 *   npm run desktop:install-dev   # this script
 *
 * Copies release/win-unpacked to %LOCALAPPDATA%\Programs\JARVIS-Dev (on the
 * Windows drive: Electron run from a \\wsl$ path is slow and loses file
 * watching), writes the config that tells it to start the bridge in this WSL
 * distro from this checkout, and puts "JARVIS (Dev)" on the Desktop and in the
 * Start menu. Double-clicking it opens JARVIS in its own window — no Chrome, no
 * terminal, no npm — but the brain still runs here in WSL on your Claude Code
 * login, which is what makes this the development build and not the product.
 *
 * Refuses a release/win-unpacked that is not a local JARVIS build of the
 * source as it is now (test-guard.mjs: checkDevBuild) — such as the update
 * test's "JARVIS Update Test" build, which that test leaves there.
 *
 * Options:
 *   --writes      let the bridge take real actions (JARVIS_ALLOW_WRITES=1)
 *   --no-shortcuts
 */

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import path from 'node:path'
import asar from '@electron/asar'
import { sourceState } from '../../scripts/build-manifest.mjs'
import { checkDevBuild } from './test-guard.mjs'

const repo = process.cwd()
const from = path.join(repo, 'release', 'win-unpacked')
if (!existsSync(path.join(from, 'JARVIS.exe'))) {
  console.error('No build at release/win-unpacked. Run `npm run desktop:pack` first.')
  process.exit(1)
}
let info = null
try {
  info = JSON.parse(asar.extractFile(path.join(from, 'resources', 'app.asar'), 'desktop/build-info.json').toString())
} catch {
  // checkDevBuild says what is wrong
}
const refused = checkDevBuild(info, sourceState(repo))
if (refused) {
  console.error(`Not installing: ${refused}.`)
  process.exit(1)
}
const distro = process.env.WSL_DISTRO_NAME
if (!distro) {
  console.error('This script runs inside WSL; WSL_DISTRO_NAME is not set.')
  process.exit(1)
}

const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    cwd: '/mnt/c',
  })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()

// Copying over a running app fails half-way on locked files.
const running = ps(
  "Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*JARVIS-Dev*' } | Measure-Object | % Count; exit 0",
)
if (running !== '0') {
  console.error('JARVIS (Dev) is running. Choose Exit JARVIS in its tray menu, then run this again.')
  process.exit(1)
}

const localAppData = ps('[Environment]::GetFolderPath("LocalApplicationData")')
const installWin = `${localAppData}\\Programs\\JARVIS-Dev`
const install = toWsl(installWin)

rmSync(install, { recursive: true, force: true })
mkdirSync(install, { recursive: true })
cpSync(from, install, { recursive: true })

const config = {
  bridge: {
    mode: 'wsl',
    url: 'http://127.0.0.1:8787',
    distro,
    repo,
    node: process.execPath,
    writes: process.argv.includes('--writes'),
  },
  // Ready at every sign-in: registered once, by the app, on its first run.
  // After that "Start JARVIS with Windows" in Settings is the only control.
  startWithWindowsOnFirstRun: true,
}
writeFileSync(path.join(install, 'resources', 'jarvis-desktop.json'), JSON.stringify(config, null, 2))
console.log(`installed to ${installWin}`)
console.log(`bridge: started in WSL (${distro}) from ${repo}${config.bridge.writes ? ', writes ENABLED' : ''}`)

if (!process.argv.includes('--no-shortcuts')) {
  const exe = `${installWin}\\JARVIS.exe`
  const made = ps(`
    $shell = New-Object -ComObject WScript.Shell
    $places = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('Programs')) ''))
    foreach ($dir in $places) {
      $lnk = $shell.CreateShortcut((Join-Path $dir 'JARVIS (Dev).lnk'))
      $lnk.TargetPath = '${exe}'
      $lnk.WorkingDirectory = '${installWin}'
      $lnk.IconLocation = '${exe},0'
      $lnk.Description = 'JARVIS Automotive (development build: brain runs in WSL)'
      $lnk.Save()
      Write-Output (Join-Path $dir 'JARVIS (Dev).lnk')
    }
  `)
  console.log(`shortcuts:\n  ${made.split('\n').join('\n  ')}`)
}
