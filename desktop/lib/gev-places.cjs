'use strict'
/**
 * Offline place lookup for the globe, from the build's own places/cities.json
 * (Wikidata, CC0: 31,827 cities of 15,000 people or more; columns name, lat,
 * lon, population, country code, id). Nothing here uses the network and no
 * place name leaves JARVIS: only the resulting numbers are sent to the globe.
 *
 *  - search("London") -> one when the name is unambiguous or the biggest place is
 *    at least 3 times the next; otherwise a short list to choose from.
 *  - "Name, Country" narrows by country; a region the file does not know
 *    ("Paris, Texas") is reported as no match, never guessed.
 *  - describe(lat, lon) -> the nearest city within 60 km, preferring the largest
 *    within 12 km, with its country.
 */

const fs = require('node:fs')
const path = require('node:path')

const AUTO_RATIO = 3
const MAX_CANDIDATES = 5
const NEAR_KM = 60
const PREFER_KM = 12
const MAX_QUERY = 80
const CITY_RANGE_M = 150_000

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '')

function km(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/** Drops a same-name, same-country row within 30 km of a bigger one (Tokyo and its special wards). */
function distinct(list) {
  const out = []
  for (const r of list) if (!out.some((o) => o[4] === r[4] && km(o[1], o[2], r[1], r[2]) < 30)) out.push(r)
  return out
}

function createPlaces({ dir, fsImpl = fs }) {
  let rows = null
  let byName = null
  let countryNames = null
  let codeByName = null

  function load() {
    if (rows) return rows.length > 0
    try {
      const j = JSON.parse(fsImpl.readFileSync(path.join(dir, 'places', 'cities.json'), 'utf8'))
      rows = Array.isArray(j?.rows) ? j.rows.filter((r) => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1]) && Number.isFinite(r[2])) : []
    } catch {
      rows = []
    }
    byName = new Map()
    for (const r of rows) {
      const k = fold(r[0])
      if (!k) continue
      if (!byName.has(k)) byName.set(k, [])
      byName.get(k).push(r)
    }
    for (const list of byName.values()) list.sort((a, b) => (b[3] || 0) - (a[3] || 0))
    return rows.length > 0
  }

  function country(code) {
    if (!countryNames) {
      countryNames = new Map()
      let dn = null
      try {
        dn = new Intl.DisplayNames(['en'], { type: 'region' })
      } catch {}
      for (const c of new Set(rows.map((r) => r[4]))) {
        let n = c
        try {
          n = dn?.of(c) || c
        } catch {}
        countryNames.set(c, n)
      }
      codeByName = new Map([...countryNames].map(([c, n]) => [fold(n), c]))
      for (const [alias, c] of [['usa', 'US'], ['us', 'US'], ['america', 'US'], ['uk', 'GB'], ['britain', 'GB'], ['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB'], ['holland', 'NL'], ['uae', 'AE']]) codeByName.set(alias, c)
    }
    return countryNames.get(code) ?? code
  }

  const candidate = (r) => ({ name: r[0], country: country(r[4]), countryCode: r[4], lat: r[1], lon: r[2], population: r[3] || 0, rangeM: CITY_RANGE_M })

  /** Splits "Paris, France" or "Paris in France" into a name and a country code (or an unknown qualifier). */
  function split(query) {
    const m = /^(.+?)(?:,| in )\s*(.+)$/.exec(query.trim())
    if (!m) return { name: fold(query), qualifier: '' }
    country('US')
    return { name: fold(m[1]), qualifier: fold(m[2]) }
  }

  function search(query) {
    if (typeof query !== 'string' || query.length === 0 || query.length > MAX_QUERY || !/^[\p{L}\p{N} .,'-]+$/u.test(query)) return { kind: 'none', candidates: [] }
    if (!load()) return { kind: 'none', candidates: [], reason: 'no-places' }
    country('US')
    const { name, qualifier } = split(query)
    let list = byName.get(name) ?? []
    if (qualifier) {
      const code = codeByName.get(qualifier)
      if (!code) return { kind: 'none', candidates: [], reason: 'unknown-region' }
      list = list.filter((r) => r[4] === code)
    }
    list = distinct(list)
    if (list.length === 0) return { kind: 'none', candidates: [] }
    const top = list.slice(0, MAX_CANDIDATES).map(candidate)
    const next = list[1]?.[3] || 0
    if (list.length === 1 || (list[0][3] || 0) >= AUTO_RATIO * next) return { kind: 'one', candidates: [top[0]] }
    return { kind: 'many', candidates: top }
  }

  /** The nearest city within 60 km (the largest within 12 km wins), or null. */
  function describe(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !load()) return null
    let best = null
    for (const r of rows) {
      if (Math.abs(r[1] - lat) > 1) continue
      const d = km(lat, lon, r[1], r[2])
      if (d > NEAR_KM) continue
      const better = !best || (d <= PREFER_KM && best.d > PREFER_KM) || (d <= PREFER_KM && best.d <= PREFER_KM ? (r[3] || 0) > (best.r[3] || 0) : best.d > PREFER_KM && d < best.d)
      if (better) best = { r, d }
    }
    return best ? { name: best.r[0], country: country(best.r[4]), distKm: Math.round(best.d * 10) / 10 } : null
  }

  return { search, describe, load }
}

module.exports = { createPlaces, fold, km, MAX_QUERY }
