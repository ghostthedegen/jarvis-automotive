# God's Eye tab: what it needs, and what it does not do

Source: vendored in `vendor/gods-eye-view/` (what is and is not copied, and why: `vendor/gods-eye-view/JARVIS-VENDOR.md`).
Pinned upstream: God's Eye View `d011646` (MIT), see `PIN.json`. Everything below is about the
copy JARVIS builds and runs itself. JARVIS ships no keys and asks for none.

## Keys (none are used; each would unlock something)

| Key | What it would unlock | Why it is off |
|---|---|---|
| Google Maps (`GOOGLE_MAPS_API_KEY`) | Photorealistic 3D tiles, Street View, Places | Needs a billed key; referrer rules do not fit `app://gev`. The page is built with no key and the key setup panel is not served. |
| Cesium ion token | Cesium's own imagery/terrain | Not needed: the globe uses keyless Esri World Imagery and Re:Earth terrain. |
| AISstream | Live ships (`ais-live-vessels`) | Free key, not provided. The layer switches on and shows nothing; JARVIS says so. |
| NASA FIRMS | Active fires (`local-firms`) | Free key, not provided. Same behaviour. |
| TomTom | Real traffic flow | Not provided; `traffic` stays the simulated layer and is described as simulated. |
| Mapillary | Street-level photos | Not provided. |
| Ontario 511, City of Ottawa cameras | Those two camera packs | Need credentials or a certificate. Switched off at the data server. |
| OpenAI / Gemini | God's Eye's own voice assistant | Not served at all: JARVIS is the assistant. The microphone is denied to the globe page. |

## Hardware

- Radio (SDR over WebUSB): denied by the session; the `radio` layer cannot reach a device.
- Microphone: never given to the globe page (all permissions denied). JARVIS keeps the only microphone.
- GPU: Cesium needs WebGL2. On a machine without it the page fails to start and JARVIS reports "The globe did not start".

## Licensing and terms

Layers that carry terms JARVIS does not control (from `DATA_SOURCES.md` in the build's `notices/`):

- OpenSky flights: non-commercial use. JARVIS serves the flights layer through the keyless providers only.
- NYC DOT, FL511, Houston TranStar, Lithuania Eismoinfo cameras: opt-in packs. Off (never requested).
- TeleGeography cables (CC BY-NC-SA), Bhote Koshi (CC BY-NC), Webcam Romania: not included in this build. The vendored source
  leaves them out (see `vendor/gods-eye-view/JARVIS-VENDOR.md`); the cables layer reports an error and the Bhote Koshi layers are
  no-op stand-ins that never enable.
- Place search uses `places/cities.json` (Wikidata, CC0, 31,827 cities of 15,000 people or more). Offline; nothing is sent anywhere.

## Cameras: what JARVIS offers

JARVIS lists and selects a public camera only when its provider states reuse terms. Each is shown with its credit line
and whether it is live video or a still image refreshed every few minutes (`desktop/lib/gev-cameras.cjs`).

Offered (terms stated): Transport for London (OGL, "Powered by TfL Open Data"), Live Traffic NSW (CC BY 4.0),
Fintraffic (CC BY 4.0), Vegagerdin Iceland (CC BY 4.0), DriveBC (OGL), City of Calgary (OGL), City of Toronto (OGL),
Statens vegvesen (NLOD, stills only), Servei Catala de Transit, Hong Kong Transport Department (DATA.GOV.HK).

Statens vegvesen live video is off (owner, 2026-11-27) until its licence explicitly confirms that embedding the live
video is permitted: a pinned patch makes it opt-in and the data server sets `CCTV_VEGVESEN_VIDEO=0` (`CCTV_STILLS_ONLY`).

Not offered, and why:
- Terms not stated: Caltrans, Austin, TxDOT, Tallinn, Tarktee, Warendorf, A22 Brennero, DelDOT, King County, WSDOT, Taiwan, Quebec, World Cameras.
  The data server is started with `CCTV_<PACK>_ENABLED=0` for every one of them (`gev-server.cjs`, `CCTV_OFF`).
  Caltrans and Austin had no switch upstream; a pinned patch (`desktop/scripts/vendor-gev.mjs`) makes them opt-in, so
  they are not fetched or drawn in any JARVIS build, and JARVIS never lists, speaks or selects them.
- Opt-in or credentialed: NYC, Lithuania, Florida, Houston, Ontario, Ottawa.

The table is a dated snapshot. Re-check each provider's terms before a public release.

## jarvis-boot.js

`bundle-gev.mjs` adds `client/jarvis-boot.js` and one classic `<script>` tag for it in the built `index.html`
(only the built output is edited; the pinned source never is). It runs before God's Eye's own scripts and sets one value:

    globalThis.GEV_APP_BASE_URL = 'http://127.0.0.1:9/'

Why: God's Eye builds its scene-asset source with `createAssetDirectorySource({ baseUrl: new URL('/scene-assets/',
globalThis.GEV_APP_BASE_URL ?? document.baseURI).href })` (`src/standalone/tools.js:9-16`). That function throws
"Asset source requires an explicit HTTP(S) directory URL" for any non-http(s) base (`src/director/packs/source.js:4-14`),
and the page's base is `app://gev/`, so the whole page failed to start. Port 9 (discard) is a valid http URL that nothing
is assumed to be listening on. The page's CSP blocks HTTP connections to it (while allowing HTTPS and
WebSockets elsewhere). Constructing the source does not fetch it; a custom scene that requests an asset
would attempt a fetch, which CSP blocks. This has not been verified with a network-level Windows test.

What it disables: only the director's "scene data packs" that import asset files from `public/scene-assets/<scene>/...`
(`docs/DIRECTOR-DATA-PACKS.md:40-41`; consumer: `src/app/tools.js:71,81`). The pinned tree has no `public/scene-assets/`
folder and the one shipped event pack (`public/events/bhote-koshi-2026`) uses no asset source, so nothing that ships
loses a feature. A person-authored scene that references `scene-assets` files would get "Asset unavailable".
Nothing else in God's Eye reads `GEV_APP_BASE_URL` (`src/app/globePanelRuntime.js:470` sets it for the globe panel,
which JARVIS does not use).

Kept for development. Release decision needed: either (a) keep it as is (nothing shipped depends on scene assets),
(b) serve `/scene-assets/` from `app://gev` and give God's Eye an `http` origin it accepts (needs an upstream or pinned
patch to `source.js`), or (c) drop scene packs from the build. Recommendation: (a) until someone needs custom scenes.

## What the tab does not do (checkpoint 2)

- Eco mode (lower resolution when JARVIS is busy) is not built: it waits on the hidden-view measurement.
- A selected non-camera item (aircraft, quake) shows its name and layer only; the context-store shape for entities is
  read tolerantly and was not verified against a live selection.
- Camera pictures are not shown in JARVIS's own card (metadata only); the globe shows the feed itself.

## Build dependency integrity

The source fingerprint covers copied regular source files except excluded environment, cache,
Git and dependency directories; the package-lock file itself is also checked against its pinned
SHA-256. The copied node_modules files are not verified against package-lock tarball integrity:
installed files do not preserve the tarball bytes. The output manifest detects later changes only;
it does not authenticate dependencies already modified before the build. Treat the build as
untrusted until dependency contents can be verified against an independently trusted source.
