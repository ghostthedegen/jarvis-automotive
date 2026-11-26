/**
 * Package the Windows app: release/win-unpacked, and with --installer the
 * NSIS installer too.
 *
 *   npm run desktop:pack                 # local, no updater (no channel)
 *   npm run desktop:installer
 *   JARVIS_UPDATE_CHANNEL=stable JARVIS_RELEASE_VERSION=0.1.42 \
 *     JARVIS_UPDATE_FEED=https://... node desktop/scripts/pack.mjs --installer   # what CI runs
 *
 * Refuses a dist/ that is not exactly what `npm run build` made from the
 * source as it is now (scripts/build-manifest.mjs): stale, incomplete or
 * changed since. Then stamps desktop/build-info.json (stamp-build.mjs). The 'test' channel
 * gets its own name, app id, install folder, shortcuts and profile, so the
 * update test never touches an installed JARVIS or the mechanic's data.
 *
 * On Windows electron-builder does everything. In WSL the app is packaged here
 * and the NSIS step runs on the Windows side (installer-win.mjs), handed the
 * same overrides through release/builder-overrides.json.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import process from 'node:process'
import builder from 'electron-builder'
import yaml from 'js-yaml'
import { sourceState, verifyDist } from '../../scripts/build-manifest.mjs'
import { stamp } from './stamp-build.mjs'
import { bundleGarage } from './bundle-garage.mjs'
import { bundleBackend } from './bundle-backend.mjs'
import { buildWake } from './build-wake.mjs'
import { bundleVoice } from './bundle-voice.mjs'
import { resolveGevOut } from './bundle-gev.mjs'
import { assertProtocolMatch, bridgeProtocol, bundlePythonWorker, parseProtocol, resolveWorkerOut } from './bundle-python-worker.mjs'
import { LEFTOVER_PIN_NOTICE, applyWorkerConfig, checkAsarPin, makeAfterPack, pinMetadata, buildExtraMetadata, resolvePackOut } from './pack-python-worker.mjs'

const installer = process.argv.includes('--installer')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = process.env.JARVIS_RELEASE_VERSION || pkg.version
if (!/^\d{1,6}\.\d{1,6}\.\d{1,9}$/.test(version)) throw new Error(`not a release version: ${version}`)

// Opt-in bundled Python worker (JARVIS_PACK_PYTHON_WORKER=1). Off by default: the
// pack is then as before and ships no pin. The pin is never written into
// desktop/lib: it travels in the packaged package.json (extraMetadata.jarvisPythonWorker), and
// desktop/lib/python-worker-pin.cjs is never packaged, so a leftover one is inert.
// Nothing here deletes or overwrites it, the existing release/ or the existing worker build.
const withPythonWorker = process.env.JARVIS_PACK_PYTHON_WORKER === '1'
const outDir = resolvePackOut(process.env) // JARVIS_PACK_OUT, default 'release'
const workerOut = resolveWorkerOut(process.env) // JARVIS_PYTHON_WORKER_OUT, default desktop/python-worker-build
if (existsSync('desktop/lib/python-worker-pin.cjs')) console.log(LEFTOVER_PIN_NOTICE)
if (installer && process.platform !== 'win32' && outDir !== 'release') {
  throw new Error('--installer from WSL runs installer-win.mjs, which only knows release/: unset JARVIS_PACK_OUT for it (or run the installer on Windows)')
}
if (withPythonWorker) {
  // Refuse a worker the bridge cannot speak before anything is built.
  assertProtocolMatch(parseProtocol(readFileSync('python/src/jarvis_backend/service.py', 'utf8')), bridgeProtocol())
}

// Opt-in built-in globe (JARVIS_PACK_GEV=1): the folder desktop/scripts/bundle-gev.mjs made (JARVIS_GEV_OUT)
// goes to resources\\gev. Only into a NEW output folder and never into an installer: it is for isolated test runs.
const withGev = process.env.JARVIS_PACK_GEV === '1'
const gevOut = resolveGevOut(process.env)
if (withGev) {
  if (installer) throw new Error('JARVIS_PACK_GEV=1 builds the isolated directory target only, never the installer')
  if (outDir === 'release' || existsSync(outDir)) throw new Error('JARVIS_PACK_GEV=1 needs JARVIS_PACK_OUT to be a new folder that does not exist yet')
  const gevCheck = createRequire(import.meta.url)('../lib/gev-paths.cjs').verifyBuild(gevOut, { deep: true })
  if (!gevCheck.ok) throw new Error(`the globe build in ${gevOut} is ${gevCheck.reason}: run desktop/scripts/bundle-gev.mjs first`)
  console.log(`globe build verified (${gevCheck.files} files)`)
}

const source = sourceState()
const built = verifyDist('dist', source)
// Garage records' host, rebuilt from the source being packaged (it is not in dist/).
await bundleGarage()
// The backend the app runs itself (bridge/), rebuilt from the same source.
await bundleBackend()
// Always Ready's wake listener, compiled from desktop/wake/ with Windows' own C# compiler.
buildWake()
// JARVIS's voice: the engine, the verified model and the native runtime.
await bundleVoice()
let pythonWorker = null
let workerPin = null
if (withPythonWorker) {
  // A missing zip, a hash mismatch or a failed verification throws: never a silent pack without the worker.
  pythonWorker = await bundlePythonWorker({ out: workerOut })
  workerPin = pinMetadata(pythonWorker, bridgeProtocol())
  console.log(`python worker pin ready for package.json (profile ${pythonWorker.profile}, manifest ${workerPin.manifestSha256})`)
}
const info = stamp(process.env, { source: source.fingerprint, interfaceBuiltAt: built.builtAt })
const test = info.channel === 'test'

const base = yaml.load(readFileSync('electron-builder.yml', 'utf8'))
// The install folder is named after the executable, not the product
// (electron-builder's getWindowsInstallationDirName), so the test build needs
// its own executable name, or it would install over Programs\JARVIS.
const overrides = {
  extraMetadata: buildExtraMetadata(version, workerPin),
  appId: info.appId,
  productName: info.name,
  win: { ...base.win, ...(test ? { executableName: 'JARVIS-Update-Test' } : {}) },
  nsis: {
    ...base.nsis,
    ...(test
      ? {
          shortcutName: 'JARVIS Update Test',
          uninstallDisplayName: 'JARVIS Update Test',
          artifactName: 'JARVIS-Update-Test-Setup-${version}.${ext}',
          createDesktopShortcut: false,
        }
      : {}),
  },
}
const config = applyWorkerConfig({ ...base, ...overrides }, { enabled: withPythonWorker, workerOut, outDir })
// electron-builder drops any node_modules folder it finds under an extraResources source, so the server's
// packages travel as their own entry (their files still land in resources\\gev\\node_modules).
if (withGev) config.extraResources = [...(config.extraResources ?? []), { from: gevOut, to: 'gev' }, { from: `${gevOut}/node_modules`, to: 'gev/node_modules' }]
const { verifyWorker } = createRequire(import.meta.url)('../lib/worker-integrity.cjs')
// The existing hook first, then (flag on) the worker is verified against the pin and the BRIDGE's
// EXPECTED_PROTOCOL, so a failure aborts before any target (NSIS installer) is produced.
config.afterPack = makeAfterPack({
  baseHook: createRequire(import.meta.url)('./after-pack.cjs').default,
  enabled: withPythonWorker,
  pin: workerPin,
  expectedProtocol: bridgeProtocol(),
  verifyWorker,
})

const { build, Platform, Arch } = builder
const target = installer && process.platform === 'win32' ? 'nsis' : 'dir'
console.log(`packaging ${info.name} ${version} (${info.channel || 'no update channel'}), target ${target}`)
const files = await build({ targets: Platform.WINDOWS.createTarget([target], Arch.x64), config, publish: 'never' })
console.log(files.join('\n'))

if (withPythonWorker) {
  // Backstop after the build: catches anything changed between afterPack and the final output.
  const check = verifyWorker({
    root: `${outDir}/win-unpacked/resources/python-worker`,
    resourcesPath: `${outDir}/win-unpacked/resources`,
    pin: workerPin,
    expectedProtocol: bridgeProtocol(),
  })
  if (!check.ok) throw new Error(`packaged python worker failed verification: ${check.reason}`)
  checkAsarPin({ asarPath: `${outDir}/win-unpacked/resources/app.asar`, pin: workerPin })
  // Printed only after afterPack and every check above passed.
  console.log(`python worker (${pythonWorker.profile}) verified in ${outDir}/win-unpacked (${pythonWorker.fileCount} files, package.json carries the pin)`)
}

if (installer && process.platform !== 'win32') {
  mkdirSync(outDir, { recursive: true })
  writeFileSync(`${outDir}/builder-overrides.json`, JSON.stringify(overrides, null, 2))
  execFileSync(process.execPath, ['desktop/scripts/installer-win.mjs'], { stdio: 'inherit' })
}
