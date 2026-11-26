/**
 * The God's Eye provider plugins JARVIS serves: an explicit allowlist, not
 * `localProviderPlugins()`. Left out on purpose: anything that needs a key
 * (OpenAI/Gemini realtime, Google Places, TomTom, FIRMS, Mapillary, AISstream),
 * the key-setup endpoint, the local MCP server, geocoding (JARVIS searches
 * offline), OpenSky (non-commercial terms) and the news feed.
 * This file runs only inside the built tree (desktop/gev-build/harness).
 */
import { celestrakProxy } from '../server/providers/space/celestrak.js'
import { rocketLaunchesProxy } from '../server/providers/space/launch-library.js'
import { issTelemetryProxy } from '../server/providers/space/issTelemetry.js'
import { terrainHeightsProxy } from '../server/providers/terrain.js'
import { adsbdbProxy } from '../server/providers/aircraft/enrichment.js'
import { overpassProxy } from '../server/providers/overpass.js'
import { militaryInstallationsProxy } from '../server/providers/military-installations.js'
import { weatherEffectsProxy } from '../server/providers/regional/weather-effects.js'
import { cctvProxy } from '../server/providers/cctv.js'
import { defaultSourceRoot } from '../server/providers/common/source-root.js'
import { radioBrowserProxy } from '../server/providers/radio.js'
import { gbfsProxy } from '../server/providers/gbfs.js'
import { transitProxy } from '../server/providers/transit.js'
import { railProxy } from '../server/providers/rail.js'
import { adsbLolProxy } from '../server/providers/aircraft/adsb-lol.js'
import { trackBackfillProxies } from '../server/providers/aircraft/tracks.js'
import { windProxy } from '../server/providers/wind.js'
import { weatherProxy } from '../server/providers/weather.js'
import { cycloneProxy } from '../server/providers/cyclones.js'
import { firePerimetersProxy } from '../server/providers/firePerimeters.js'
import { gnssIntegrityProxy } from '../server/providers/gnssIntegrity.js'
import { libraryProxy } from '../server/providers/library.js'
import { ghostMapsProxy } from '../server/providers/ghostMaps.js'
import { shipwrecksProxy } from '../server/providers/shipwrecks.js'
import { droneAirspaceProxy } from '../server/providers/droneAirspace.js'
import { inaturalistProxy } from '../server/providers/inaturalist/observations.js'
import { acartiaProxy } from '../server/providers/acartia.js'

export const PROVIDER_NAMES = Object.freeze([
  'celestrak', 'rocket-launches', 'iss-telemetry', 'terrain', 'adsbdb', 'overpass', 'military-installations',
  'weather-effects', 'cctv', 'radio', 'gbfs', 'transit', 'rail', 'adsb-lol', 'track-backfill', 'wind', 'weather',
  'cyclones', 'fire-perimeters', 'gnss-integrity', 'library', 'ghost-maps', 'shipwrecks', 'drone-airspace',
  'inaturalist', 'acartia',
])

/** Fresh plugin objects (each factory builds its own caches), in a fixed order. */
export function createPlugins() {
  return [
    celestrakProxy(), rocketLaunchesProxy(), issTelemetryProxy(), terrainHeightsProxy(), adsbdbProxy(),
    overpassProxy(), militaryInstallationsProxy(), weatherEffectsProxy(), cctvProxy({ sourceRoot: defaultSourceRoot }),
    radioBrowserProxy(), gbfsProxy(), transitProxy(), railProxy(), adsbLolProxy(), trackBackfillProxies(),
    windProxy(), weatherProxy(), cycloneProxy(), firePerimetersProxy(), gnssIntegrityProxy(), libraryProxy(),
    ghostMapsProxy(), shipwrecksProxy(), droneAirspaceProxy(), inaturalistProxy(), acartiaProxy(),
  ].flat()
}
