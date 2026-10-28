/**
 * Build the Windows installer from WSL, without Wine.
 *
 *   npm run desktop:installer
 *
 * electron-builder packages a Windows app happily on Linux, but its NSIS step
 * runs the uninstaller stub to extract it, which needs Windows or Wine. This
 * machine has Windows next door and no Node on it — so the NSIS step runs
 * there, under an unmodified Electron (from electron-builder's own download
 * cache) acting as Node, against the app already packaged in
 * release/win-unpacked. Not JARVIS.exe itself: its RunAsNode fuse is off, by
 * design (electron-builder.yml).
 *
 * On a Windows machine with Node installed, `npx electron-builder --win`
 * replaces all of this.
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

const repo = process.cwd()
// Written by pack.mjs: version, identity and NSIS names for this build.
const overrides = existsSync('release/builder-overrides.json')
  ? JSON.parse(readFileSync('release/builder-overrides.json', 'utf8'))
  : {}
const exe = `${overrides.win?.executableName ?? 'JARVIS'}.exe`
if (!existsSync(`release/win-unpacked/${exe}`)) throw new Error('Run `npm run desktop:pack` first.')
const electronVersion = JSON.parse(execFileSync('cat', ['node_modules/electron/package.json'], { encoding: 'utf8' })).version
const distro = process.env.WSL_DISTRO_NAME
if (!distro) throw new Error('Run this inside WSL.')

const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c' })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()

const tempWin = ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')
const stageWin = `${tempWin}\\jarvis-installer-build`
const stage = toWsl(stageWin)
rmSync(stage, { recursive: true, force: true })
mkdirSync(path.join(stage, 'release'), { recursive: true })
for (const f of ['package.json', 'electron-builder.yml']) cpSync(f, path.join(stage, f))
writeFileSync(path.join(stage, 'overrides.json'), JSON.stringify(overrides))
cpSync('desktop/build', path.join(stage, 'desktop', 'build'), { recursive: true })
cpSync('release/win-unpacked', path.join(stage, 'release', 'win-unpacked'), { recursive: true })

// A pristine Electron to act as Node on the Windows side.
const zip = path.join(homedir(), '.cache', 'electron', `electron-v${electronVersion}-win32-x64.zip`)
if (!existsSync(zip)) throw new Error(`${zip} is missing; desktop:pack downloads it.`)
const tool = path.join(stage, 'electron')
execFileSync('node_modules/7zip-bin/linux/x64/7za', ['x', '-y', `-o${tool}`, zip], { stdio: 'ignore' })

const modules = `\\\\wsl.localhost\\${distro}${path.join(repo, 'node_modules').replace(/\//g, '\\')}\\`
writeFileSync(
  path.join(stage, 'build-installer.cjs'),
  `const nm = ${JSON.stringify(modules)}
const { build, Platform, Arch } = require(nm + 'electron-builder')
const yaml = require(nm + 'js-yaml')
const config = { ...yaml.load(require('fs').readFileSync('electron-builder.yml', 'utf8')), ...require('./overrides.json') }
config.afterPack = null // applied when release/win-unpacked was packaged (null overrides the yml)
config.electronVersion = ${JSON.stringify(electronVersion)}
build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), prepackaged: 'release\\\\win-unpacked', projectDir: process.cwd(), config })
  .then((files) => console.log('built', files.join(', ')), (err) => { console.error(err); process.exit(1) })
`,
)

console.log(`building the NSIS installer on Windows in ${stageWin}`)
execFileSync(path.join(tool, 'electron.exe'), ['build-installer.cjs'], {
  cwd: stage,
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' },
})

const built = readdirSync(path.join(stage, 'release')).filter((f) => f.endsWith('.exe'))
for (const f of built) cpSync(path.join(stage, 'release', f), path.join('release', f))
rmSync(stage, { recursive: true, force: true })
for (const f of built) console.log(`\ninstaller: ${path.join(repo, 'release', f)}`)
