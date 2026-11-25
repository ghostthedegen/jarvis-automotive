/**
 * Builds the static research demo (research-demo.html) into a folder outside
 * the repository, so it can never end up in the app's own build:
 *
 *   node scripts/research-demo.mjs [outDir]
 *
 * Open it from a local static server, e.g. `python3 -m http.server 8099
 * --bind 127.0.0.1` inside the output folder. The output is index.html plus
 * assets; it makes no network requests.
 */
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, relative, isAbsolute } from 'node:path'
import { existsSync, renameSync, realpathSync } from 'node:fs'

const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'))

function realDestination(p) {
  if (existsSync(p)) return realpathSync(p)
  const parent = dirname(p)
  if (parent === p) return p
  return resolve(realDestination(parent), relative(parent, p))
}
function inside(a, b) {
  const rel = relative(a, b)
  return rel === '' || (!rel.startsWith('..' + '/') && rel !== '..' && !isAbsolute(rel))
}
export function validDestination(outDir) {
  const destination = realDestination(resolve(outDir))
  return !inside(root, destination) && !inside(destination, root) && !existsSync(outDir)
}

async function main() {
if (!process.argv[2]) throw new Error('Usage: node scripts/research-demo.mjs <new output folder outside the repository>')
const outDir = resolve(process.argv[2])
if (!validDestination(outDir)) throw new Error('The demo destination must be a new directory outside the repository and its ancestors.')
await build({
  root,
  configFile: false,
  plugins: [react()],
  base: './',
  publicDir: false, // the app's own sounds, images and samples have no place in the demo
  logLevel: 'warn',
  build: { outDir, emptyOutDir: false, rollupOptions: { input: resolve(root, 'research-demo.html') } },
})

// Vite names the page after its input; a static server wants index.html.
const built = resolve(outDir, 'research-demo.html')
if (existsSync(built)) renameSync(built, resolve(outDir, 'index.html'))
console.log(`research demo built: ${outDir}/index.html`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
