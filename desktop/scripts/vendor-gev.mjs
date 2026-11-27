/**
 * Refreshes vendor/gods-eye-view/ from a pristine upstream checkout (God's Eye View, MIT).
 *
 *   node desktop/scripts/vendor-gev.mjs <upstream checkout> [<vendor dir, default vendor/gods-eye-view>]
 *
 * Copies only the files the JARVIS build reads, minus everything whose terms do not allow redistribution here
 * (see vendor/gods-eye-view/JARVIS-VENDOR.md). The upstream LICENSE and notices are copied unmodified. The target
 * must not exist yet (a vendor folder is never overwritten); the checkout is only read. Prints the fingerprints
 * to put in desktop/gev/PIN.json.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export const INCLUDE = ['scripts/google-server-key.mjs', 'scripts/pinokio-environment.mjs', 'src', 'server', 'build', 'config', 'public', 'index.html', 'style.css', 'vite.config.js', 'package.json', 'package-lock.json',
  'LICENSE', 'THIRD_PARTY_NOTICES.md', 'DATA_SOURCES.md', 'README.md', 'SECURITY.md', 'CHANGELOG.md']

/** Paths (relative to the checkout, "/" separated) that are not vendored, with why. Files or whole folders. */
export const EXCLUDED = [
  ['src/data/local_data/telegeography_submarine_cables', 'TeleGeography submarine cables, CC BY-NC-SA 3.0 (NonCommercial, ShareAlike)'],
  ['public/events', 'Bhote Koshi event imagery and event.json, Vantor / GeoPera, CC BY-NC 4.0'],
  ['src/tools/queries/events.js', 'get_bhote_koshi_flood tool: event prose, CC BY-NC attribution text and a read of the excluded event pack'],
  ['src/data/bhoteKoshiFloodPath.js', 'GeoPera river centerline embedded in source, CC BY-NC 4.0 (LICENSE names this file)'],
  ['src/data/bhoteKoshiIncidentPlaces.js', 'Bhote Koshi incident observation coordinates (event dataset), CC BY-NC 4.0'],
  ['src/data/bhoteKoshiEvent.js', 'Bhote Koshi event layer, CC BY-NC 4.0 event dataset (Vantor / GeoPera); replaced by a JARVIS stand-in'],
  ['src/data/bhoteKoshiLocator.js', 'Bhote Koshi locator layer; holds incident coordinates of unestablished provenance (lines 83-99)'],
  ['src/data/bhoteKoshiShotPaths.js', 'Bhote Koshi shot paths derived from the event flood path'],
  ['src/data/bhoteKoshiEmbeddedMedia.js', 'Bhote Koshi embedded witness-media handling and event text list'],
  ['src/ui/bhoteKoshi', 'Bhote Koshi media cards view'],
  ['src/ui/stores/bhoteKoshiPanel.js', 'Bhote Koshi panel store'],
  ['src/ui/styles/bhote-koshi.css', 'Bhote Koshi panel styles'],
  ['src/ui/views/panels/BhoteKoshiPanel.vue', 'Bhote Koshi panel view'],
  ['src/scenes/nepalEvidencePack.js', 'Nepal evidence shot coordinates (event data)'],
  ['src/scenes/packs/nepal.js', 'Nepal scene rules that read the incident places'],
  ['src/data/local_data/cctv_ground_heights', 'Camera ground heights computed from Google Photorealistic 3D Tiles (Google-derived)'],
  ['public/quebec-cameras.json', 'Quebec camera catalog, mixed per-record terms (ODbL / CC BY / unstated); Quebec 511 reuse terms unconfirmed'],
  ['config/cctv_sources.romania.json', 'Webcam Romania camera list, non-commercial per NEEDS.md'],
  ['config/cctv_sources.shinjuku.json', 'Pilot feed pack pointing at a Google-hosted sample video, no terms'],
  ['config/cctv_sources.tallinn.json', 'City of Tallinn camera list, terms not stated'],
  ['config/cctv_sources.warendorf.json', 'Stadt Warendorf webcam list, terms not stated'],
  ['config/cctv_sources.world-image-cameras.json', 'Worldwide image camera subset (MLIT, ODOT, others), mixed per-source terms'],
]
/** Never needed by the build: tests, fixtures, caches. */
const NOT_NEEDED = (rel) => /(^|\/)(node_modules|\.git|dist|__tests__|fixtures|\.gev-cache|\.gev-logs)(\/|$)/.test(rel) || /\.(test|spec)\.(m?js|ts)$/.test(rel) || /(^|\/)\.env/.test(rel)

const LOCALES = ['ar', 'de', 'es', 'fr', 'he', 'it', 'ja', 'pt', 'ru', 'sv', 'uk', 'zh-CN', 'zh-Hant']

/**
 * The only edits to upstream files. Every patch FAILS CLOSED: a file already in its patched form passes through
 * unchanged; otherwise each anchor must be found exactly once (else it throws) and the result must satisfy the
 * patch's own `patched` check. They remove the Bhote Koshi / Nepal event layer's prose, coordinates and CC BY-NC
 * credits that sit in otherwise MIT upstream files; the code around them already treats "no event" as normal.
 */
const EVENT_WORDS = /bhote|koshi|nepal/i

function once(text, needle, what) {
  const first = text.indexOf(needle)
  if (first < 0 || text.indexOf(needle, first + 1) >= 0) throw new Error(`patch anchor not found exactly once: ${what}`)
  return first
}

/**
 * Removes text from the start of `from` up to (not including) `to`, optionally putting `put` in its place.
 * Rule: `from` must occur exactly once in the whole text, and `to` exactly once in the text after `from`
 * (an end anchor before the start does not count); a missing or ambiguous end throws.
 */
function cut(text, from, to, what, put = '') {
  const a = once(text, from, `${what} (start)`)
  const tail = text.slice(a + from.length)
  const first = tail.indexOf(to)
  if (first < 0) throw new Error(`patch anchor not found: ${what} (end)`)
  if (tail.indexOf(to, first + 1) >= 0) throw new Error(`patch anchor not found exactly once: ${what} (end)`)
  const b = a + from.length + first
  return text.slice(0, a) + put + text.slice(b)
}

function replaceOnce(text, from, to, what) {
  const a = once(text, from, what)
  return text.slice(0, a) + to + text.slice(a + from.length)
}

const NOTE = '// JARVIS: event recipes (non-commercial event data) are not vendored; see vendor/gods-eye-view/JARVIS-VENDOR.md.\n'

const localeEntries = (text) => Object.keys(JSON.parse(text)).filter((k) => EVENT_WORDS.test(k))

export const PATCHES = [
  {
    file: 'src/scenes/recipes.js',
    patched: (t) => t.includes('const EVENT_RECIPES = [];') && !EVENT_WORDS.test(t),
    apply(t) {
      t = replaceOnce(t, "import { expandNepalEvidencePack } from './nepalEvidencePack.js';\n", '', 'recipes.js evidence import')
      t = cut(t, 'const BHOTE_KOSHI_NEPAL_BASE_RECIPE = Object.freeze({', 'const PUBLIC_SCENE_RECIPES = [', 'recipes.js event recipes', `${NOTE}const EVENT_RECIPES = [];\n\n`)
      t = replaceOnce(t, 'export const SCENE_APPEND_RECIPES = BHOTE_KOSHI_NEPAL_APPEND_RECIPE\n  ? [BHOTE_KOSHI_NEPAL_APPEND_RECIPE]\n  : [];', 'export const SCENE_APPEND_RECIPES = [];', 'recipes.js append recipes')
      return cut(t, "  msg('Nepal-Focused Globe Rotation'),\n", "  msg('Final view'),\n", 'recipes.js event shot titles')
    },
  },
  {
    file: 'style.css',
    patched: (t) => !EVENT_WORDS.test(t),
    apply: (t) => replaceOnce(t, "@import './src/ui/styles/bhote-koshi.css';\n", '', 'style.css bhote-koshi import'),
  },
  {
    file: 'src/stories/catalog.js',
    patched: (t) => !EVENT_WORDS.test(t),
    apply(t) {
      t = replaceOnce(t, " The Nepal scene\n * adds the event pack's own facts and sources\n * (public/events/bhote-koshi-2026/README.md) and marks its key moments by\n * the chapters that show them.", '', 'catalog.js header sentence')
      return cut(t, "  'bhote-koshi-nepal-scene': {\n", '};\n\n/** A shipped scene\'s context', 'catalog.js story entry')
    },
  },
  {
    file: 'src/stories/storyMeta.js',
    patched: (t) => !EVENT_WORDS.test(t),
    apply: (t) => cut(t, "  'gev:bhote-koshi-nepal-scene': {\n", "  'gev:flights-radar': {", 'storyMeta.js story entry'),
  },
  {
    file: 'src/data/dataCredits.js',
    patched: (t) => !EVENT_WORDS.test(t) && !t.includes('BHOTE_KOSHI'),
    apply: (t) => cut(t, '/** Registered when the Bhote Koshi event reconstruction activates. */\n', '/** A link, its whole element. */', 'dataCredits.js event credits'),
  },
  {
    file: 'src/tools/index.js',
    patched: (t) => !EVENT_WORDS.test(t) && !t.includes('getBhoteKoshiFlood') && !t.includes('queries/events.js'),
    apply(t) {
      t = replaceOnce(t, "import { getBhoteKoshiFlood } from './queries/events.js';\n", '', 'tools/index.js import')
      return replaceOnce(t, '  getBhoteKoshiFlood,\n', '', 'tools/index.js list entry')
    },
  },
  // Camera packs with unstated reuse terms: upstream loads Austin and Caltrans unconditionally (no switch). These make
  // them opt-in (only "1" enables), so an unset flag never fetches them; the data server is also started with
  // CCTV_AUSTIN_ENABLED=0 and CCTV_CALTRANS_ENABLED=0 (desktop/lib/gev-server.cjs).
  {
    file: 'server/providers/cctv/catalog.js',
    patched: (t) => t.includes("enabled: () => envOptIn('CCTV_AUSTIN_ENABLED')") && t.includes("enabled: () => envOptIn('CCTV_CALTRANS_ENABLED')") && !t.includes('enabled: () => true'),
    apply(t) {
      t = replaceOnce(t, "{ name: 'austin', enabled: () => true, load: loadAustinSourcesFromOpenData },", "{ name: 'austin', enabled: () => envOptIn('CCTV_AUSTIN_ENABLED'), load: loadAustinSourcesFromOpenData },", 'catalog.js austin switch')
      return replaceOnce(t, "    name: 'caltrans',\n    enabled: () => true,\n", "    name: 'caltrans',\n    enabled: () => envOptIn('CCTV_CALTRANS_ENABLED'),\n", 'catalog.js caltrans switch')
    },
  },
  // Statens vegvesen live HLS video: its licence does not explicitly cover embedding the video, so stills only unless
  // CCTV_VEGVESEN_VIDEO is exactly "1" (upstream: on unless "0"). The data server also sets it to "0".
  {
    file: 'server/providers/cctv/sources.js',
    patched: (t) => t.includes("String(process.env.CCTV_VEGVESEN_VIDEO || '').trim() === '1' &&") && !t.includes("String(process.env.CCTV_VEGVESEN_VIDEO || '1')"),
    apply: (t) => replaceOnce(t, "String(process.env.CCTV_VEGVESEN_VIDEO || '1').trim() !== '0' &&", "String(process.env.CCTV_VEGVESEN_VIDEO || '').trim() === '1' &&", 'sources.js vegvesen video switch'),
  },
  ...LOCALES.map((name) => ({
    file: `src/i18n/locales/${name}.json`,
    patched: (t) => localeEntries(t).length === 0,
    apply(t) {
      const json = JSON.parse(t)
      const drop = localeEntries(t)
      if (drop.length === 0) throw new Error(`${name}.json: no event entries to remove`)
      for (const key of drop) delete json[key]
      return `${JSON.stringify(json, null, 2)}\n`
    },
  })),
]

/** One patch applied to one file's text: unchanged when already patched, otherwise edited and re-checked. */
export function applyPatchText(patch, text) {
  if (patch.patched(text)) return text
  const out = patch.apply(text)
  if (!patch.patched(out)) throw new Error(`patch for ${patch.file} did not reach its patched form`)
  return out
}

export function applyPatches(root, patches = PATCHES) {
  const changed = []
  for (const patch of patches) {
    const file = join(root, patch.file)
    if (!existsSync(file)) throw new Error(`patch target missing: ${patch.file}`)
    const before = readFileSync(file, 'utf8')
    const after = applyPatchText(patch, before)
    if (after !== before) { writeFileSync(file, after); changed.push(patch.file) }
  }
  return changed
}

export function isExcluded(rel) {
  return EXCLUDED.some(([p]) => rel === p || rel.startsWith(`${p}/`))
}

export function vendor(src, dest) {
  src = resolve(src)
  dest = resolve(dest)
  if (existsSync(dest)) throw new Error(`${dest} already exists; vendor into a new folder`)
  const copied = []
  const visit = (abs) => {
    const rel = relative(src, abs).split(sep).join('/')
    if (rel && (NOT_NEEDED(rel) || isExcluded(rel))) return
    const st = statSync(abs)
    if (st.isDirectory()) return readdirSync(abs).sort().forEach((n) => visit(join(abs, n)))
    if (!st.isFile()) throw new Error(`not a regular file: ${rel}`)
    mkdirSync(dirname(join(dest, rel)), { recursive: true })
    cpSync(abs, join(dest, rel))
    copied.push(rel)
  }
  for (const top of INCLUDE) if (existsSync(join(src, top))) visit(join(src, top))
  applyPatches(dest)
  return copied
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [src, dest = join(REPO, 'vendor/gods-eye-view')] = process.argv.slice(2)
  if (!src) throw new Error('usage: vendor-gev.mjs <upstream checkout> [<vendor dir>]')
  const files = vendor(src, dest)
  console.log(`vendored ${files.length} files into ${dest}`)
  console.log(`commit ${execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}`)
}
