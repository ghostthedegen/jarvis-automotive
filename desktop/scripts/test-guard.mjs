/**
 * Checks that keep the Windows scripts on the installation they mean.
 *
 * The update test installs, updates and uninstalls a "JARVIS Update Test"
 * app; desktop:install-dev replaces the program folder of JARVIS (Dev). Both
 * are destructive, so both first prove what they are about to touch, and
 * refuse when they cannot. Pure functions, unit-tested in desktop.test.mjs;
 * the scripts gather the facts (build-info, registry, file system) and act
 * only when these return null.
 */

import { STABLE_IDENTITY, TEST_IDENTITY } from './stamp-build.mjs'

export const TEST_EXE = 'JARVIS-Update-Test.exe'
export const TEST_DIR_NAME = 'JARVIS-Update-Test'

const norm = (p) => String(p ?? '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
const tail = (p) => norm(p).split('\\').pop()

/** Program folders no test may install into or uninstall from. */
export function protectedDirs(localAppData) {
  return ['JARVIS', 'JARVIS-Dev'].map((n) => `${localAppData}\\Programs\\${n}`)
}

/** null if build-info is a test-channel build with the test identity; else why not. */
export function checkTestBuild(info) {
  if (!info) return 'the build has no build-info.json'
  if (info.name !== TEST_IDENTITY.name || info.appId !== TEST_IDENTITY.appId) {
    return `the build is "${info.name}" (${info.appId}), not the "${TEST_IDENTITY.name}" test identity`
  }
  if (info.channel !== 'test') return `the build is on the "${info.channel || 'no'}" channel, not "test"`
  return null
}

/** null if an installer's ProductName is the test app's; else why not. */
export function checkTestInstaller(productName) {
  return productName === TEST_IDENTITY.name ? null : `the installer is for "${productName || '(no product name)'}", not "${TEST_IDENTITY.name}"`
}

/** null if the test may install into `installDir`; else why not. */
export function checkTestInstallDir(installDir, localAppData) {
  if (tail(installDir) !== TEST_DIR_NAME.toLowerCase()) return `${installDir} is not a ${TEST_DIR_NAME} folder`
  if (norm(installDir) !== norm(`${localAppData}\\Programs\\${TEST_DIR_NAME}`)) return `${installDir} is not under ${localAppData}\\Programs`
  if (protectedDirs(localAppData).some((p) => norm(p) === norm(installDir))) return `${installDir} is a protected folder`
  return null
}

/**
 * null if the test may run the uninstaller registered at `dir`; else why not.
 * Only an install this run made (`owned`), in the folder it was told to use,
 * holding the test executable, and never a protected folder.
 */
export function checkTestCleanup({ owned, dir, installDir, hasTestExe, localAppData }) {
  if (!owned) return 'this run did not install it'
  if (!dir) return 'nothing is registered'
  if (protectedDirs(localAppData).some((p) => norm(p) === norm(dir))) return `${dir} is a protected folder`
  if (norm(dir) !== norm(installDir)) return `it is registered at ${dir}, not ${installDir}, where this run installed it`
  if (!hasTestExe) return `${dir} does not hold ${TEST_EXE}`
  return null
}

/**
 * null if a packaged build may be copied into JARVIS (Dev): the JARVIS
 * identity, no update channel (a development build never updates itself), and
 * made from the source as it is now. Else why not.
 */
export function checkDevBuild(info, source) {
  if (!info) return 'the build has no build-info.json; run `npm run desktop:pack`'
  if (info.name !== STABLE_IDENTITY.name || info.appId !== STABLE_IDENTITY.appId) {
    return `release/win-unpacked is "${info.name}" (${info.appId}), not JARVIS — probably left by the update test; run \`npm run desktop:pack\``
  }
  if (info.channel) return `release/win-unpacked is a "${info.channel}"-channel build; JARVIS (Dev) takes only local builds with no update channel`
  if (info.commit !== source.commit) {
    return `release/win-unpacked was built from ${String(info.commit).slice(0, 12)}, not the checked-out ${source.commit.slice(0, 12)}; run \`npm run desktop:pack\``
  }
  if (info.source !== source.fingerprint) return 'files have changed since release/win-unpacked was built; run `npm run desktop:pack`'
  return null
}
