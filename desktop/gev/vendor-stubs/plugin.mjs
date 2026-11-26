// JARVIS-owned stand-ins for the God's Eye modules that are not vendored (restricted data), applied through
// Vite's resolver in the scratch build. The build edits nothing in vendor/ (the only upstream edits are the
// documented PATCHES in desktop/scripts/vendor-gev.mjs, already applied to the vendored copy). Each layer that depended on them shows
// as unavailable (empty or failing to load), never as working.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const STUBS = [
  ['/src/data/bhoteKoshiEvent.js', 'bhoteKoshiEvent.js'],
  ['/src/data/bhoteKoshiLocator.js', 'bhoteKoshiLocator.js'],
  ['/src/ui/stores/bhoteKoshiPanel.js', 'bhoteKoshiPanelStore.js'],
  ['/src/ui/views/panels/BhoteKoshiPanel.vue', 'BhoteKoshiPanel.js'],
  ['/src/scenes/packs/nepal.js', 'nepalScenePresentation.js'],
  ['/src/layers/submarineCables/bundledSource.js', 'submarineCablesBundledSource.js'],
]

export function jarvisVendorStubs() {
  return {
    name: 'jarvis-vendor-stubs',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null
      const resolved = (await this.resolve(source, importer, { skipSelf: true }))?.id ?? join(dirname(importer), source)
      const norm = resolved.replace(/\\/g, '/')
      for (const [suffix, file] of STUBS) if (norm.endsWith(suffix)) return join(HERE, file)
      return null
    },
  }
}
