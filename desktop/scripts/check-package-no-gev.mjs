// Usage: node desktop/scripts/check-package-no-gev.mjs [--expect-gev] <win-unpacked directory>
// Default: lists the unpacked tree (and the asar's file table) and fails if anything of God's Eye was packaged.
// --expect-gev (a JARVIS_PACK_GEV=1 build): resources/gev must be present and match its manifest, and nothing of
// God's Eye may be anywhere else (the asar included).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { createRequire } from 'node:module'

const PATTERNS = [/gods-eye/i, /cesium/i, /@gods-eye-view/i, /127\.0\.0\.1:4173/, /\/home\/ghost/, /gev-ctl/]
const expectGev = process.argv.includes('--expect-gev')
const dir = process.argv.slice(2).find((a) => !a.startsWith('--'))
if (!dir) {
  console.error('usage: check-package-no-gev.mjs <win-unpacked directory>')
  process.exit(2)
}

function walk(d) {
  return readdirSync(d).flatMap((f) => {
    const p = join(d, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

/** An asar's header is JSON listing every file path; read it without unpacking anything. */
function asarPaths(file) {
  const fd = readFileSync(file)
  const headerLen = fd.readUInt32LE(12)
  const json = JSON.parse(fd.subarray(16, 16 + headerLen).toString('utf8'))
  const out = []
  const visit = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      out.push(`${prefix}/${name}`)
      if (child.files) visit(child, `${prefix}/${name}`)
    }
  }
  visit(json, '')
  return out
}

const gevDir = join(dir, 'resources', 'gev')
if (expectGev) {
  const check = createRequire(import.meta.url)('../lib/gev-paths.cjs').verifyBuild(gevDir, { deep: true })
  if (!check.ok) {
    console.error(`resources/gev is ${check.reason}`)
    process.exit(1)
  }
  console.log(`ok: resources/gev matches its manifest (${check.files} files)`)
}

const names = walk(dir).filter((p) => !expectGev || !p.startsWith(gevDir + sep)).flatMap((p) => (p.endsWith('.asar') ? [p, ...asarPaths(p).map((x) => `${p}!${x}`)] : [p]))
const hits = names.filter((n) => PATTERNS.some((re) => re.test(n.slice(dir.length))))
if (hits.length) {
  console.error(`God's Eye content found in the package:\n${hits.slice(0, 20).join('\n')}`)
  process.exit(1)
}
console.log(`ok: ${names.length} paths checked, nothing of God's Eye packaged`)
