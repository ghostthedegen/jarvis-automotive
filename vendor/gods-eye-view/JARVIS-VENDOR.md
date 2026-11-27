# JARVIS vendor notes: God's Eye View

This folder is a copy of **God's Eye View** (<https://github.com/bilawalsidhu/gods-eye-view>), made so JARVIS builds
its built-in God's Eye tab from a fresh checkout without any separate install. This file is JARVIS's; every other
file here is upstream's byte for byte, except the edited files named under "Edits to upstream files" (LICENSE, THIRD_PARTY_NOTICES.md, DATA_SOURCES.md, README.md, SECURITY.md and CHANGELOG.md are unmodified).

- Upstream commit: `d011646553a98b1b622e67d2f4a9eddcc2dbb21b` (merge of PR #1903), committed 2026-11-25.
- Vendored: 2026-11-26. Code licence: MIT (`LICENSE`), which covers **source code only**. Data and assets keep their
  own terms (`LICENSE` lines 25-47, `DATA_SOURCES.md`, `THIRD_PARTY_NOTICES.md`).
- Proof it is the same source the verified build used: a clean clone at that commit fingerprints to
  `7e8d8419...ac038e`, equal to `desktop/gev/PIN.json` `sourceTreeSha256` (the checkout the audited build used); this
  vendored subset has its own fingerprint, `vendorTreeSha256`, and `bundle-gev.mjs` refuses a tree that matches neither.

## What was copied

`src/`, `server/`, `build/`, `config/`, `public/`, `index.html`, `style.css`, `vite.config.js`, `package.json`,
`package-lock.json`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `DATA_SOURCES.md`, `README.md`, `SECURITY.md`,
`CHANGELOG.md`, plus `scripts/google-server-key.mjs` and `scripts/pinokio-environment.mjs` (about 3,138 files, 83 MB; recount with `find`). The copy is done by `desktop/scripts/vendor-gev.mjs`.

Not copied because the build does not read them: `.git`, `node_modules`, `.env*`, `dist`, caches and logs, tests
(`*.test.*`, `__tests__`) and test fixtures, `docs/` (9.4 MB of site media), `scripts/` except the two files the data server imports (`google-server-key.mjs`,
`pinokio-environment.mjs`; 4.9 MB of dataset generators and QA left out), `tools/`, `dev/`, `changelog.d/`, `pinokio/`, `Dockerfile`, `compose.yaml`, `.github/`, `.agents/`, editor config,
`CONTRIBUTING.md`, `TESTING.md`. The data generators are not needed because the generated data is vendored.

## Not vendored (terms)

| Path (upstream) | Size | Terms | Why excluded |
|---|---:|---|---|
| `src/data/local_data/telegeography_submarine_cables/` | 1.1 MB | CC BY-NC-SA 3.0 | NonCommercial + ShareAlike |
| `public/events/` (Bhote Koshi imagery, event.json) | 2.4 MB | CC BY-NC 4.0 (Vantor / GeoPera) | NonCommercial |
| `src/data/bhoteKoshiFloodPath.js` | 19 KB | CC BY-NC 4.0, **data embedded in source** | LICENSE names it |
| `src/tools/queries/events.js` | 5 KB | the `get_bhote_koshi_flood` tool: event prose, CC BY-NC 4.0 attribution text, and a read of the excluded event pack | same |
| `src/data/bhoteKoshiEvent.js` | 135 KB | event layer for the CC BY-NC 4.0 dataset | whole Bhote Koshi feature removed (conservative) |
| `src/data/bhoteKoshiLocator.js` | 43 KB | holds an incident coordinate (lines 83-99) of unestablished provenance | same |
| `src/data/bhoteKoshiShotPaths.js` | 3 KB | derived from the flood path | same |
| `src/data/bhoteKoshiEmbeddedMedia.js` | 37 KB | witness-media handling and event text list | same |
| `src/ui/bhoteKoshi/`, `src/ui/stores/bhoteKoshiPanel.js`, `src/ui/styles/bhote-koshi.css`, `src/ui/views/panels/BhoteKoshiPanel.vue` | 3 + 1 + 15 + 7 KB | panel for the event | same |
| `src/scenes/nepalEvidencePack.js`, `src/scenes/packs/nepal.js` | 10 + 1 KB | Nepal evidence shot coordinates and scene rules | event data |
| `src/data/bhoteKoshiIncidentPlaces.js` | 2 KB | CC BY-NC 4.0 event coordinates, **embedded** | part of the same dataset |
| `src/data/local_data/cctv_ground_heights/` | 2.0 MB | derived from Google Photorealistic 3D Tiles | Google-derived; terms unfit |
| `public/quebec-cameras.json` | 550 KB | mixed per record (CC BY, ODbL, unstated); 511 reuse unconfirmed | unstated for part |
| `config/cctv_sources.romania.json` | 1 KB | Webcam Romania, non-commercial | NonCommercial |
| `config/cctv_sources.shinjuku.json` | 2 KB | pilot pack on a Google-hosted sample video | no terms |
| `config/cctv_sources.tallinn.json` | 172 KB | City of Tallinn, terms not stated | unstated |
| `config/cctv_sources.warendorf.json` | 1 KB | Stadt Warendorf, terms not stated | unstated |
| `config/cctv_sources.world-image-cameras.json` | 1.4 MB | mixed per source (MLIT, ODOT, others) | mixed/unstated |

Camera packs whose data is not in this repo at all: NYC DOT, FL511, Houston TranStar, Lithuania Eismoinfo
(opt-in providers fetched at run time; nothing bundled) and the provider code for TxDOT, Tarktee, A22, DelDOT, King
County, WSDOT, Taiwan, Ontario, Ottawa (code only, MIT; JARVIS switches those packs off, see `desktop/gev/NEEDS.md`).
OpenSky and news data are fetched at run time only; nothing from them is bundled.

## Included on purpose

- **ODbL 1.0 extracts** (datacenters, dams, `osm_military_names`, the Rail layer's Ukraine outline in
  `src/data/railNoPositions.js`): included. ODbL allows redistribution with attribution and share-alike on the data;
  the data stays in its own folders with their READMEs and in `DATA_SOURCES.md`, unmodified, so both are met, and the
  owner asked for attribution to be preserved. The globe still shows the OpenStreetMap credit.
- Public domain / CC0 / CC BY packs (Natural Earth, US Census, Wikidata cities and places, UCS satellites, imaging
  sensors, DataSF, Who's On First neighborhoods with its per-source `ATTRIBUTION.md`, Yale stars, ESO Milky Way, flags): the licence of each is taken from the `DATA_SOURCES.md` table; a text search of the neighborhoods `ATTRIBUTION.md` found no non-commercial licence. These were not independently re-verified against the original sources.
- `public/models` (the project's procedural fleet models and its own Tiangong model, MIT per `LICENSE` and `public/models/README.md`) and `public/sprites` (rendered from those models, MIT per `public/sprites/README.md`).
- **ISS model `public/models/iss.glb` (NOT MIT).** Per `public/models/README.md` it is NASA's model of the station, reduced and re-textured by upstream; NASA material is not subject to copyright in the US but the NASA Images and Media Usage Guidelines apply and use must not imply NASA endorsement. The textures keep the NASA insignia and the ESA, JAXA and partner marks as flown; their presence implies no endorsement. The README states no redistribution restriction, so the file is kept; the NASA/ESA/JAXA marks are not JARVIS's to use as branding.

## Data embedded in source files

A search of all non-test `.js/.mjs/.vue` for lines over 3,000 characters found only `src/stories/gevLogo.js` (an SVG logo
symbol) in the final tree; the large Bhote Koshi files are excluded. `railNoPositions.js` is a long literal (ODbL per
`DATA_SOURCES.md`, kept). Embedded base64: two copies of the same 1 x 1 red PNG data URI used as render-test
fixtures (`src/render/conformance/checks/ports.js:21` and `src/render/conformance/scenes.js:472`, upstream code, MIT;
a single generated pixel, no third-party content); the other `base64,` hits are a helper and a comment. No other base64
asset was found by that search.
Remaining mentions of the event in vendored files, none with coordinates, event prose or NC credit URLs: the upstream
documents `LICENSE`, `DATA_SOURCES.md`, `README.md`, `SECURITY.md`, `CHANGELOG.md` (notices and history, kept unmodified
so the licence terms stay visible); code that only names the two layer ids, the Nepal border resolver or the removed
modules (`src/data/layerState.js`, `layerStateTokenReservations.json`, `src/voice/layerManifest.js`,
`src/app/constructCatalog.js`, `src/app/tools.js`, `src/scenes/packs/defaults.js`, `src/ui/views/ContextView.vue`,
`src/overlays/worldOverlayChrome.js`, `src/ui/styles/rtl.css`, `src/standalone/*.js`); comments in `build/vite.js`; the
country name "Nepal" in generic geography (`src/layers/satellites/classes.js`, `server/providers/regional/outlineSelect.js`,
`src/voice/areaActions.js`, `local_data/*`). The ids must line up with the layer catalog, so they stay.

## Edits to upstream files (applied by `desktop/scripts/vendor-gev.mjs`, idempotent, also applied in the scratch build)

Every edit fails closed: an already-edited file passes unchanged, otherwise each anchor must be found exactly once or the
tool and the build throw (no silent skip).

- `src/scenes/recipes.js`: the Nepal evidence recipe, its import, its append/bootstrap code and the event shot titles
  are removed (`EVENT_RECIPES = []`, `SCENE_APPEND_RECIPES = []`).
- `src/stories/catalog.js` and `src/stories/storyMeta.js`: the `bhote-koshi-nepal-scene` story entry (framing coordinate,
  description, source URLs, "CC BY-NC 4.0" credits, background text) is removed; stories are listed from the recipes, so
  nothing indexes the missing entry.
- `src/data/dataCredits.js`: the two Bhote Koshi credit constants (unused elsewhere) are removed.
- `src/tools/index.js`: the `get_bhote_koshi_flood` tool import and list entry are removed (its file is excluded).
- `src/i18n/locales/*.json` (13 files): translation entries whose key names Bhote Koshi or Nepal events are removed.
- `style.css`: the `@import` of `bhote-koshi.css` is removed.
- `server/providers/cctv/catalog.js`: the Austin and Caltrans camera packs (reuse terms not stated), which upstream loads
  unconditionally, become opt-in (`CCTV_AUSTIN_ENABLED` / `CCTV_CALTRANS_ENABLED` must be exactly `1`).
- `server/providers/cctv/sources.js`: Statens vegvesen live HLS video becomes opt-in (`CCTV_VEGVESEN_VIDEO` must be
  exactly `1`; upstream plays it unless `0`). Its licence does not explicitly cover embedding the video, so the cameras
  show their stills.

## How the build replaces the excluded modules

`desktop/scripts/bundle-gev.mjs` builds from this folder when `JARVIS_GEV_SRC` is unset. In its scratch copy only
(this folder is never written), it runs `npm ci --ignore-scripts` and:

- **Client**: a Vite resolver plugin, `desktop/gev/vendor-stubs/plugin.mjs`, substitutes JARVIS-owned modules:
  no-op `bhote-koshi-2026` and `bhote-koshi-locator` layers
  (`unavailableLayer.js`: registered under the real ids, never enabled, status `unavailable`), an empty panel store and
  panel view, a no-op Nepal scene rule set, and a submarine-cable source whose fetch fails (the cables layer reports an
  error instead of drawing cables).
- **Data server**: the five excluded `config/cctv_sources.*.json` files and `public/quebec-cameras.json` are written as
  empty catalogs in the build output; missing ground heights already read as "none shipped" upstream. The data server
  also starts those packs, Austin and Caltrans switched off (`CCTV_<PACK>_ENABLED=0`) and Statens vegvesen video off
  (`CCTV_VEGVESEN_VIDEO=0`), in addition to the opt-in edits above.
- Pointing `JARVIS_GEV_SRC` at a full upstream checkout deletes the same paths and applies the same edits in the
  scratch copy. The output is not claimed to be byte-identical to a vendored build: `build-info.json` records which
  pinned input was used (`source`: `vendor` or `upstream-checkout`, from the fingerprint that matched, and
  `inputTreeSha256`), and the toolchain is recorded (`toolchain.node`) but not pinned. The scratch copy always runs
  `npm ci --ignore-scripts`.

## Open items for any public release

This tree is for JARVIS's private use. Before JARVIS or this folder is shared or published, decide:

- **ISS model** (`public/models/iss.glb`): NASA's model is not US-copyrighted, but the NASA Images and Media Usage
  Guidelines apply and the textures keep ESA, JAXA and partner marks as flown (see above). Kept for private use; needs a
  decision (keep with the guidelines, or replace with a neutral model) before a public release.
- **Third-party data licences**: the CC0, public-domain and CC BY packs, and Who's On First's per-source terms, are taken
  from upstream's `DATA_SOURCES.md` and the packs' own READMEs. They were not independently re-verified against the
  original sources.
- **Run-time sources** (NYC DOT, FL511, Houston TranStar, Lithuania Eismoinfo, OpenSky, news) are opt-in fetches at run
  time; no data from them is bundled, and their own terms apply to anyone who turns them on.

## How to update

1. Clone upstream into a **new** scratch folder, check out the commit, record `git rev-parse HEAD`.
2. `node desktop/scripts/vendor-gev.mjs <clone> vendor/gods-eye-view.new`, review the diff against `vendor/gods-eye-view`
   (re-read `LICENSE`, `DATA_SOURCES.md`, `THIRD_PARTY_NOTICES.md` for new data and changed terms; check
   `config/` and any new `src/data/*` event modules; the tool fails if an edit's anchor text moved), then replace the folder in one commit and update this file.
3. Recompute `sourceTreeSha256`, `vendorTreeSha256` and `packageLockSha256` in `desktop/gev/PIN.json`
   (`treeFingerprint` in `bundle-gev.mjs`), and rerun `desktop/gev-bundle.test.mjs`.
