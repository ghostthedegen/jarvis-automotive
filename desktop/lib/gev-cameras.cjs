'use strict'
/**
 * Which public cameras JARVIS may offer. Only providers whose reuse terms are
 * stated are offered, each with its credit line; everything else (including the
 * packs God's Eye cannot switch off: Austin, Caltrans) is withheld and counted,
 * never listed. The table is a dated snapshot of the terms the pinned build's
 * DATA_SOURCES.md and the providers' open-data pages state; see desktop/gev/NEEDS.md.
 */

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const OGL = 'Open Government Licence'
const CCBY = 'CC BY 4.0'
const ROWS = [
  ['Transport for London', OGL, 'Powered by TfL Open Data'],
  ['Live Traffic NSW', CCBY, 'Transport for NSW (Live Traffic NSW), CC BY 4.0'],
  ['Fintraffic', CCBY, 'Fintraffic / digitraffic.fi, CC BY 4.0'],
  ['Vegagerðin (IRCA)', CCBY, 'Vegagerðin (Icelandic Road and Coastal Administration), CC BY 4.0'],
  ['DriveBC', OGL, 'DriveBC, Open Government Licence - British Columbia'],
  ['The City of Calgary', OGL, 'City of Calgary Open Data, Open Government Licence'],
  ['City of Toronto', OGL, 'City of Toronto Open Data, Open Government Licence - Toronto'],
  ['Statens vegvesen', 'NLOD', 'Statens vegvesen, Norwegian Licence for Open Government Data'],
  ['Servei Català de Trànsit', 'Open data', 'Servei Català de Trànsit, open data'],
  ['Transport Department', 'HK open data', 'Transport Department, Hong Kong (DATA.GOV.HK terms)'],
]
const POLICY = new Map(ROWS.map(([provider, terms, credit]) => [fold(provider), Object.freeze({ provider, terms, credit })]))

/** 'video' (a live video feed), 'motion' (a live motion-JPEG stream) or 'still' (an image refreshed periodically). */
function kindOf(cam) {
  if (cam?.isVideo === true) return 'video'
  return String(cam?.feedType ?? '').toLowerCase() === 'mjpeg' ? 'motion' : 'still'
}

/** The cameras that may be offered (with terms and credit attached) and how many were withheld. */
function authorise(cameras) {
  const offered = []
  let withheld = 0
  for (const cam of Array.isArray(cameras) ? cameras : []) {
    const rule = POLICY.get(fold(cam?.provider))
    if (!rule) {
      withheld++
      continue
    }
    offered.push({ ...cam, cameraKind: kindOf(cam), terms: rule.terms, creditLine: rule.credit })
  }
  return { offered, withheld }
}

module.exports = { POLICY, authorise, kindOf, fold }
