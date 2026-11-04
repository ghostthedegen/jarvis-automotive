/**
 * Compile the Always Ready wake listener (desktop/wake/JarvisWake.cs) into
 * desktop/wake/bin/JarvisWake.exe, which electron-builder ships beside the app
 * (extraResources) because a program cannot run from inside the asar.
 *
 * Uses the C# compiler that is part of the .NET Framework 4.8 every Windows 10
 * and 11 PC has, so there is nothing to install: run natively on Windows (CI's
 * windows runner) or from WSL, which calls the Windows compiler.
 *
 *   node desktop/scripts/build-wake.mjs
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const WAKE_EXE = path.join(root, 'desktop', 'wake', 'bin', 'JarvisWake.exe')

const wsl = process.platform === 'linux' && !!process.env.WSL_DISTRO_NAME
const toWin = (p) => (wsl ? execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim() : p)

export function buildWake() {
  if (process.platform !== 'win32' && !wsl) throw new Error('the wake listener is compiled on Windows (or from WSL)')
  const windir = wsl ? '/mnt/c/Windows' : process.env.WINDIR || 'C:\\Windows'
  const fw = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const csc = path.join(fw, 'csc.exe')
  const winmd = path.join(windir, 'System32', 'WinMetadata')
  // System.Speech for the older recogniser; the Windows metadata and the two
  // framework assemblies that project it, for the on-device one.
  const refs = [
    path.join(fw, 'WPF', 'System.Speech.dll'),
    path.join(fw, 'System.Runtime.dll'),
    path.join(fw, 'System.Runtime.InteropServices.WindowsRuntime.dll'),
    path.join(winmd, 'Windows.Foundation.winmd'),
    path.join(winmd, 'Windows.Globalization.winmd'),
    path.join(winmd, 'Windows.Media.winmd'),
  ]
  for (const f of [csc, ...refs]) if (!existsSync(f)) throw new Error(`missing ${f} (Windows 10/11 with .NET Framework 4.8)`)
  mkdirSync(path.dirname(WAKE_EXE), { recursive: true })
  const src = path.join(root, 'desktop', 'wake')
  execFileSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      '/platform:anycpu',
      `/win32manifest:${toWin(path.join(src, 'JarvisWake.manifest'))}`,
      ...refs.map((r) => `/reference:${toWin(r)}`),
      `/out:${toWin(WAKE_EXE)}`,
      toWin(path.join(src, 'JarvisWake.cs')),
    ],
    { stdio: 'inherit', cwd: wsl ? '/mnt/c' : undefined },
  )
  return WAKE_EXE
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(buildWake())
