'use strict'
/**
 * Runs inside the "JARVIS globe data" utility process (never in the app's main
 * process). It starts God's Eye's data server from the built tree on 127.0.0.1
 * with a random port and tells the parent which port it got. The per-launch
 * secret and the tree's location arrive in this process's own environment; the
 * secret is removed from it before anything else runs.
 *
 * This file is the only code of the globe that is not plain data or in a child
 * module of the build: it must stay tiny.
 */

const path = require('node:path')
const { pathToFileURL } = require('node:url')

const MIN_NODE = [24, 14]

const nodeOk = (v = process.versions.node) => {
  const [maj, min] = v.split('.').map(Number)
  return maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1])
}

async function run() {
  const post = (m) => process.parentPort?.postMessage(m)
  const secret = process.env.GEV_SERVER_SECRET
  const dir = process.env.GEV_SERVER_DIR
  delete process.env.GEV_SERVER_SECRET
  post({ type: 'versions', node: process.versions.node })
  if (!nodeOk()) return post({ type: 'failed', reason: 'unsupported' })
  if (!secret || !dir || !path.isAbsolute(dir)) return post({ type: 'failed', reason: 'bad-start' })
  try {
    const { startServer } = await import(pathToFileURL(path.join(dir, 'harness', 'main.mjs')).href)
    const server = await startServer({ secret, root: dir })
    process.parentPort?.on('message', (e) => {
      if (e?.data?.type === 'stop') server.close().finally(() => process.exit(0))
    })
    post({ type: 'listening', port: server.port })
  } catch (err) {
    post({ type: 'failed', reason: 'start-failed', detail: String(err?.code ?? err?.name ?? 'error').slice(0, 40) })
  }
}

if (process.parentPort) run()

module.exports = { nodeOk }
