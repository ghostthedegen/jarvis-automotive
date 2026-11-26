/**
 * Entry of the built server tree: the secret comes from the environment once and
 * is removed from it; the plugins come from plugins.mjs; the host check is God's
 * Eye's own (build/allowedHosts.js, copied into the tree).
 */
import { isAllowedHost } from '../build/allowedHosts.js'
import { createPlugins } from './plugins.mjs'
import { startHarness } from './harness.mjs'

export async function startServer({ secret, root = process.cwd() } = {}) {
  return startHarness({ secret, plugins: createPlugins(), isAllowedHost, root })
}
