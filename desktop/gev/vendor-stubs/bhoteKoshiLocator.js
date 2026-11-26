// JARVIS stand-in: the Bhote Koshi locator layer is not vendored (event coordinates of unestablished provenance).
import { createUnavailableLayer } from './unavailableLayer.js'
export const createBhoteKoshiLocatorLayer = () => createUnavailableLayer('bhote-koshi-locator', 'Bhote Koshi Locator (not included)')
