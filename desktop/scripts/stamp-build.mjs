/**
 * Write desktop/build-info.json: what this build is, read by main.cjs.
 *
 *   JARVIS_UPDATE_CHANNEL   'stable' (release builds, CI only), 'test' (the
 *                           Windows update test), or unset: no updater at all —
 *                           a local development pack never updates itself and
 *                           is never offered as an update.
 *   JARVIS_UPDATE_FEED      base URL of the update feed
 *   JARVIS_BUILD_COMMIT     defaults to `git rev-parse HEAD`
 *   JARVIS_UPDATE_TEST_KEYS path to a { keyId: x } file; test channel only
 *
 * A stable build refuses to stamp from a working tree with uncommitted
 * changes, so no uncommitted code can be released under the stable channel.
 * The trusted keys for stable are desktop/update-keys.json, committed.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

export const TEST_IDENTITY = { name: 'JARVIS Update Test', appId: 'ai.jarvis.automotive.updatetest' }
export const STABLE_IDENTITY = { name: 'JARVIS', appId: 'ai.jarvis.automotive' }

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

/** `extra`: what pack.mjs checked about the interface (source fingerprint, build time). */
export function stamp(env = process.env, extra = {}) {
  const channel = env.JARVIS_UPDATE_CHANNEL || ''
  if (channel && channel !== 'stable' && channel !== 'test') throw new Error(`unknown channel ${channel}`)
  const commit = env.JARVIS_BUILD_COMMIT || git('rev-parse', 'HEAD')
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a commit: ${commit}`)
  // Ignored files (dist/, release/, build-info.json itself) do not count.
  const dirty = git('status', '--porcelain', '--untracked-files=normal') !== ''
  if (channel === 'stable' && dirty) {
    throw new Error('refusing to stamp a stable build from a working tree with uncommitted changes')
  }
  if (channel === 'stable' && git('rev-parse', 'HEAD') !== commit) {
    throw new Error('JARVIS_BUILD_COMMIT is not the checked-out commit')
  }

  let keys = channel ? JSON.parse(readFileSync('desktop/update-keys.json', 'utf8')) : {}
  if (channel === 'test' && env.JARVIS_UPDATE_TEST_KEYS) {
    keys = { ...keys, ...JSON.parse(readFileSync(env.JARVIS_UPDATE_TEST_KEYS, 'utf8')) }
  }
  if (channel === 'stable' && Object.keys(keys).some((k) => k.startsWith('test-'))) {
    throw new Error('desktop/update-keys.json holds a test key; stable builds must not trust it')
  }
  const feed = channel ? env.JARVIS_UPDATE_FEED || '' : ''
  if (channel && !feed) throw new Error('JARVIS_UPDATE_FEED is required for a channel build')

  const identity = channel === 'test' ? TEST_IDENTITY : STABLE_IDENTITY
  const info = { ...identity, channel, feed, commit, dirty, builtAt: new Date().toISOString(), ...extra, keys }
  writeFileSync('desktop/build-info.json', JSON.stringify(info, null, 2) + '\n')
  return info
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const info = stamp()
  console.log(`build-info: channel=${info.channel || '(none)'} commit=${info.commit.slice(0, 12)}${info.dirty ? ' (uncommitted changes)' : ''} keys=${Object.keys(info.keys).join(',') || '(none)'}`)
}
