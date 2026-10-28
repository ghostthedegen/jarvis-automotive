/**
 * What dist/ was built from, so nothing packages an interface from other source.
 *
 *   node scripts/build-manifest.mjs   # last step of `npm run build`
 *
 * Writes dist/build-manifest.json: the commit, a fingerprint of the exact
 * source state (HEAD, every uncommitted change to a tracked file, every
 * untracked file that is not ignored), and the SHA-256 of every file built.
 * desktop/scripts/pack.mjs checks it with verifyDist() and refuses to package
 * a dist/ that is missing, stale (built from other source), incomplete or
 * changed since — so the commit stamped into a build is the one its interface
 * came from.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const MANIFEST = 'build-manifest.json'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

/** The source as it is now: commit, whether it has changes, and a fingerprint of them. */
export function sourceState(repo = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, maxBuffer: 1 << 30 })
  const commit = git('rev-parse', 'HEAD').toString().trim()
  const h = createHash('sha256').update(`commit ${commit}\n`)
  h.update(git('diff', 'HEAD', '--binary', '--no-ext-diff', '--no-color'))
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z').toString().split('\0').filter(Boolean).sort()
  for (const f of untracked) h.update(`\0untracked ${f}\0`).update(readFileSync(path.join(repo, f)))
  const dirty = git('status', '--porcelain', '--untracked-files=normal').toString() !== ''
  return { commit, dirty, fingerprint: h.digest('hex') }
}

function listFiles(dir, base = dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...listFiles(p, base))
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return out.sort()
}

export function writeManifest(dist, state = sourceState()) {
  const files = {}
  for (const f of listFiles(dist)) if (f !== MANIFEST) files[f] = sha256(readFileSync(path.join(dist, f)))
  if (!files['index.html']) throw new Error(`${dist} has no index.html; the build did not finish`)
  const manifest = { ...state, builtAt: new Date().toISOString(), files }
  writeFileSync(path.join(dist, MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

/**
 * The manifest, if dist/ is exactly what was built from the source as it is
 * now; otherwise throws, saying what is wrong and to run `npm run build`.
 */
export function verifyDist(dist, state = sourceState()) {
  const fix = 'Run `npm run build` (or `npm run desktop:pack`) to rebuild it.'
  const file = path.join(dist, MANIFEST)
  if (!existsSync(file)) throw new Error(`${dist}/ has no ${MANIFEST}, so where it came from is unknown. ${fix}`)
  const m = JSON.parse(readFileSync(file, 'utf8'))
  if (m.commit !== state.commit) {
    throw new Error(`${dist}/ was built from commit ${String(m.commit).slice(0, 12)}, not the checked-out ${state.commit.slice(0, 12)}. ${fix}`)
  }
  if (m.fingerprint !== state.fingerprint) {
    throw new Error(`${dist}/ was built from different source: files have changed since it was built. ${fix}`)
  }
  const want = m.files ?? {}
  if (!want['index.html']) throw new Error(`${dist}/ manifest lists no index.html. ${fix}`)
  const have = new Set(listFiles(dist).filter((f) => f !== MANIFEST))
  const missing = Object.keys(want).filter((f) => !have.has(f))
  const extra = [...have].filter((f) => !(f in want))
  const changed = Object.keys(want).filter((f) => have.has(f) && sha256(readFileSync(path.join(dist, f))) !== want[f])
  const list = (xs) => xs.slice(0, 5).join(', ') + (xs.length > 5 ? ` and ${xs.length - 5} more` : '')
  if (missing.length) throw new Error(`${dist}/ is incomplete: ${list(missing)} missing. ${fix}`)
  if (changed.length) throw new Error(`${dist}/ has changed since it was built: ${list(changed)}. ${fix}`)
  if (extra.length) throw new Error(`${dist}/ has files the build did not make: ${list(extra)}. ${fix}`)
  return m
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = writeManifest('dist')
  console.log(`build manifest: ${Object.keys(m.files).length} files from ${m.commit.slice(0, 12)}${m.dirty ? ' (uncommitted changes)' : ''}`)
}
