import {
  TIER_ORDER,
  type ImageEntry,
  type ResolvedVisual,
  type VehicleRef,
  type VisualItem,
  type VisualRequest,
  type VisualSet,
} from './types'

/**
 * Turning "what would help" into "what we can honestly show".
 *
 * Matching is on whole alias phrases rather than loose keywords, and the
 * longest phrase wins: "EGR cooler" names the cooler even though "EGR" alone
 * would name the valve. A request that matches no alias shows nothing for that
 * component and says so — a wrong picture beside a diagnosis is worse than a
 * gap, because a mechanic will believe it.
 *
 * Labels come from the registry entry. The only route to "this is your
 * vehicle's part" is an entry whose fitment someone verified and which matches
 * the vehicle being discussed; everything else is labelled generic, and a
 * vehicle-specific image for a DIFFERENT vehicle is not shown at all.
 */

const norm = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `

const words = (s: string) => norm(s).trim().split(' ').filter(Boolean)

/** Whole-phrase containment on normalised text. */
const hasPhrase = (haystack: string, phrase: string) => {
  const p = norm(phrase)
  return p.trim().length > 0 && norm(haystack).includes(p)
}

/**
 * How well an entry names what was asked for. 0 means "not this component".
 *
 * The component name is the strongest evidence. A search term counts only when
 * it IS an alias, never when it merely contains one: "turbo actuator solenoid"
 * is a solenoid, and letting the "turbo actuator" inside it match put a VNT
 * actuator on screen captioned as the solenoid. Tags only break ties between
 * entries that already matched, so a tag can never pull in a picture alone.
 */
export function score(entry: ImageEntry, item: Pick<VisualItem, 'component' | 'searchTerms'>): number {
  const phrases = [item.component, ...(item.searchTerms ?? [])]
  let best = 0
  for (const alias of entry.aliases) {
    const len = words(alias).length
    if (norm(item.component) === norm(alias)) best = Math.max(best, 100 + len)
    else if (hasPhrase(item.component, alias)) best = Math.max(best, 20 * len)
    else if ((item.searchTerms ?? []).some((p) => norm(p) === norm(alias))) best = Math.max(best, 10 * len)
  }
  if (best === 0) return 0
  const asked = new Set(phrases.flatMap(words))
  return best + entry.tags.filter((t) => asked.has(t.toLowerCase())).length
}

const same = (a?: string, b?: string) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Engine codes and descriptions both appear; "N47 2.0d" should match "N47". */
const engineMatches = (verified: string, asked: string) =>
  words(asked).some((w) => words(verified).includes(w))

/**
 * Whether a verified entry's fitment covers the vehicle in question. Every
 * field the entry pins down must agree; a field the request leaves unknown is
 * a reason to doubt, so it fails too.
 */
export function fitsVehicle(entry: ImageEntry, vehicle?: VehicleRef): boolean {
  const v = entry.vehicle
  if (!v || !vehicle) return false
  if (!same(v.make, vehicle.make)) return false
  if (v.model && !same(v.model, vehicle.model)) return false
  if (v.years) {
    if (vehicle.year === undefined) return false
    if (vehicle.year < v.years[0] || vehicle.year > v.years[1]) return false
  }
  if (v.engine && !(vehicle.engine && engineMatches(v.engine, vehicle.engine))) return false
  return true
}

export function describeVehicle(v?: VehicleRef): string {
  if (!v) return ''
  return [v.make, v.model, v.engine, v.year].filter((x) => x !== undefined && x !== '').join(' ')
}

/**
 * Library assets made by an image model are still AI-generated, whatever tier
 * they sit in — and they can look photographic, which is exactly why it has to
 * be said.
 */
export const isAiGenerated = (e: ImageEntry) => e.tier === 'ai_generated' || !!e.generator

const KIND_WORD = { photo: 'photograph', diagram: 'diagram', illustration: 'illustration' } as const
const withArticle = (w: string) => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`)

/**
 * Whether the picture is of the very thing asked for, rather than the closest
 * thing available — "EGR valve" for an EGR valve, not for "EGR valve position
 * sensor and connector".
 */
export const isExact = (entry: ImageEntry, item: Pick<VisualItem, 'component'>) =>
  [entry.component, ...entry.aliases].some((a) => norm(a) === norm(item.component))

/** Pick the best entry for one item and say plainly what it is. */
export function resolveItem(
  item: VisualItem,
  registry: readonly ImageEntry[],
  vehicle?: VehicleRef,
  exclude: ReadonlySet<string> = new Set(),
): ResolvedVisual {
  const candidates = registry
    .filter((e) => !exclude.has(e.id))
    // A picture of some other car's part is not shown at all, verified or not.
    .filter((e) => !e.vehicle || fitsVehicle(e, vehicle))
    .map((e) => ({ e, s: score(e, item) }))
    .filter((c) => c.s > 0)

  const kindWanted = item.visualType === 'any' ? null : item.visualType
  candidates.sort(
    (a, b) =>
      TIER_ORDER.indexOf(a.e.tier) - TIER_ORDER.indexOf(b.e.tier) ||
      // Within a tier, the kind of picture asked for beats a closer name.
      Number(b.e.kind === kindWanted) - Number(a.e.kind === kindWanted) ||
      b.s - a.s,
  )

  const image = candidates[0]?.e ?? null
  const car = describeVehicle(vehicle)
  const notes: string[] = []

  if (!image) {
    notes.push(`No suitable image of the ${item.component.toLowerCase()} is available.`)
    return { item, image: null, specificity: 'generic', notes }
  }

  const verified = fitsVehicle(image, vehicle)
  if (!isExact(image, item)) {
    notes.push(`Closest available picture: ${image.component.toLowerCase()} — not the ${item.component.toLowerCase()} itself.`)
  }
  if (!verified) {
    notes.push(
      car
        ? `Generic ${KIND_WORD[image.kind]} — not the part fitted to the ${car}.`
        : `Generic ${KIND_WORD[image.kind]} — not specific to any vehicle.`,
    )
    if (item.applicability === 'vehicle_specific') {
      notes.push('A vehicle-specific image is not available.')
    }
  }
  if (kindWanted && image.kind !== kindWanted) {
    notes.push(`No ${KIND_WORD[kindWanted]} available; showing ${withArticle(KIND_WORD[image.kind])}.`)
  }
  if (isAiGenerated(image)) {
    notes.push('AI-generated. Not a photograph of a real part; shapes and details are approximate.')
  }
  if (item.confidence === 'low') {
    notes.push('JARVIS is unsure this component applies here.')
  }

  return { item, image, specificity: verified ? 'vehicle_verified' : 'generic', notes }
}

/**
 * Resolve a whole request. One picture appears once: two items that land on
 * the same entry ("turbo" and "turbocharger housing") keep the first, and the
 * second tries for its next-best match before giving up.
 */
export function resolveRequest(
  req: VisualRequest,
  registry: readonly ImageEntry[],
  id: string,
  origin: VisualSet['origin'] = 'tool',
): VisualSet {
  const used = new Set<string>()
  const visuals: ResolvedVisual[] = []
  for (const item of req.items) {
    const r = resolveItem(item, registry, req.vehicle, used)
    if (r.image) used.add(r.image.id)
    else if (registry.some((e) => used.has(e.id) && score(e, item) > 0)) continue // already on screen
    visuals.push(r)
  }
  return { id, topic: req.topic, caseRef: req.caseRef, vehicle: req.vehicle, origin, visuals }
}

/**
 * Words after which a component name is plainly over: "check the turbocharger
 * for play", "the EGR valve is sticking". Anything else following an alias
 * might be the rest of a longer name — "MAF sensor ground wire", "intercooler
 * mounting bush" — so the fallback refuses it. A missed picture costs nothing
 * here; a wrong one sends the mechanic to the wrong part.
 */
const PHRASE_ENDS = new Set(
  ('the a an and or then but for on in of to at by from with without into onto under over behind near ' +
    'is are was were be been being has have had does did should may might can could will would must ' +
    'it its itself this that these those which when while where because if so as first next too also ' +
    'not no here there now again before after seems looks appears needs shows sits gets').split(' '),
)

/** Lower-case words with each run of punctuation kept as a "|" break token. */
const tokens = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[.,;:!?()]+/g, ' | ')
    .replace(/[^a-z0-9|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `

/** Whether the alias at `at` is the whole name, not the start of a longer one. */
function standsAlone(hay: string, at: number, alias: string): boolean {
  const next = hay.slice(at + norm(alias).length).trim().split(' ')[0]
  return !next || next === '|' || PHRASE_ENDS.has(next)
}

/**
 * The fallback when no structured request came: components the conversation
 * plainly names. Deliberately narrow — multi-word aliases, or single words
 * long enough to be unambiguous ("turbocharger", not "egr"), and only where
 * the alias is the whole name rather than the front of a longer one — and
 * only the first two, in the order they were mentioned.
 */
export function itemsFromText(textIn: string, registry: readonly ImageEntry[]): VisualItem[] {
  const hay = tokens(textIn)
  const hits: { at: number; entry: ImageEntry; alias: string }[] = []
  for (const entry of registry) {
    if (entry.vehicle) continue
    let first: { at: number; alias: string } | null = null
    for (const alias of entry.aliases) {
      const w = words(alias)
      if (w.length < 2 && alias.length < 8) continue
      const needle = norm(alias)
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
        if (!standsAlone(hay, at, alias)) continue
        if (!first || at < first.at) first = { at, alias }
        break
      }
    }
    if (first) hits.push({ at: first.at, entry, alias: first.alias })
  }
  hits.sort((a, b) => a.at - b.at)

  // "egr valve" inside a sentence about the "egr valve cooler" pass: if one
  // hit's span sits inside a longer hit's, the longer one is what was meant.
  const kept = hits.filter(
    (h) =>
      !hits.some(
        (o) => o !== h && o.alias.length > h.alias.length && o.at <= h.at && o.at + norm(o.alias).length >= h.at + norm(h.alias).length,
      ),
  )

  return kept.slice(0, 2).map((h) => ({
    component: h.entry.component,
    visualType: 'any' as const,
    relevance: undefined,
    searchTerms: [],
    oemPartNumber: undefined,
    applicability: 'generic' as const,
    confidence: 'medium' as const,
  }))
}

/**
 * What the model is told was shown, so its spoken answer matches the screen.
 * It names the nature of each picture explicitly — that is the line that stops
 * "here is your turbocharger" over a generic drawing.
 */
export function summarise(set: VisualSet): string {
  if (set.visuals.length === 0) return 'Nothing was shown.'
  const lines = set.visuals.map((v) => {
    if (!v.image) return `- ${v.item.component}: NOT shown — no suitable image available.`
    const subject = isExact(v.image, v.item)
      ? v.item.component
      : `${v.item.component}: no picture of it; the closest picture shown is the ${v.image.component}`
    const what =
      v.specificity === 'vehicle_verified'
        ? `${v.image.kind} verified for this vehicle`
        : `generic ${v.image.kind}, NOT of this specific vehicle`
    const ai = isAiGenerated(v.image) ? ', AI-generated' : ''
    return `- ${subject}: shown as ${what}${ai} (source: ${v.image.source.name}).`
  })
  return `Shown beside your answer:\n${lines.join('\n')}`
}
