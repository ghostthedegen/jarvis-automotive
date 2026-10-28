import { z } from 'zod'

/**
 * The visual-evidence contract.
 *
 * Two halves meet here. Claude says what would help the mechanic see — a
 * component, the kind of picture, the vehicle, how sure it is (a
 * `VisualRequest`, sent through the bridge's `show_visuals` tool). The
 * registry says what pictures actually exist and what they honestly are (an
 * `ImageEntry`). The resolver in resolve.ts joins them, and the labels it puts
 * on the result are decided by the registry entry, never by the request:
 * Claude asking for "the turbo on this BMW" does not make a generic drawing a
 * picture of that BMW's turbo.
 */

/** What a picture is. Decides the label, not just the styling. */
export type ImageKind = 'photo' | 'diagram' | 'illustration'

/**
 * Where a picture came from, in the order the resolver prefers them.
 *
 *   mechanic_upload    — taken by the mechanic and linked to the vehicle.
 *   oem_verified       — manufacturer or licensed vehicle-specific imagery.
 *   licensed_external  — an authorised outside source, with attribution.
 *   local_generic      — the bundled general illustrations.
 *   ai_generated       — generated on demand when nothing else fits.
 *
 * Only the first two can ever describe a specific vehicle.
 */
export type SourceTier =
  | 'mechanic_upload'
  | 'oem_verified'
  | 'licensed_external'
  | 'local_generic'
  | 'ai_generated'

export const TIER_ORDER: readonly SourceTier[] = [
  'mechanic_upload',
  'oem_verified',
  'licensed_external',
  'local_generic',
  'ai_generated',
]

export type VehicleRef = {
  make?: string
  model?: string
  year?: number
  engine?: string
}

/**
 * Fitment an image entry has been checked against. Present only when someone
 * actually verified it — `verifiedBy` names who or what did — so the absence of
 * this block is what "generic" means.
 */
export type VerifiedVehicle = {
  make: string
  model?: string
  years?: [number, number]
  engine?: string
  verifiedBy: string
}

export type ImageEntry = {
  id: string
  /** Path under public/, e.g. "images/diagnostics/turbocharger-generic.png". */
  file: string
  category: 'forced-induction' | 'emissions' | 'air-intake' | 'ignition' | 'sensors' | 'other'
  /** The component in plain words, as a caption would name it. */
  component: string
  /**
   * Phrases that name this component, most specific first. Matching is on
   * whole phrases, so "egr cooler" can never be taken for "egr valve".
   */
  aliases: string[]
  description: string
  tags: string[]
  kind: ImageKind
  tier: SourceTier
  source: { name: string; url?: string }
  attribution: string
  license: { name: string; usage: string }
  vehicle?: VerifiedVehicle
  /** For generated images: what made it and from what prompt. */
  generator?: { name: string; prompt?: string; createdAt?: string }
  width?: number
  height?: number
}

// ---------------------------------------------------------------------------
// What Claude sends
// ---------------------------------------------------------------------------

/**
 * Model output is untrusted input. Every field is length-capped and optional
 * fields that arrive malformed are dropped rather than failing the request: a
 * year written as "2019" or a confidence of "fairly" costs that one field, not
 * the pictures. Only an item without a component is unusable, and it is
 * skipped on its own.
 */
const text = (max: number) => z.string().trim().min(1).max(max)
const optionalText = (max: number) =>
  z.string().trim().max(max).optional().catch(undefined).transform((v) => v || undefined)

const vehicleSchema = z
  .object({
    make: optionalText(40),
    model: optionalText(60),
    year: z.coerce.number().int().min(1950).max(2100).optional().catch(undefined),
    engine: optionalText(60),
  })
  .partial()

export const visualItemSchema = z.object({
  component: text(80),
  visualType: z.enum(['photo', 'diagram', 'illustration', 'any']).catch('any'),
  relevance: optionalText(240),
  searchTerms: z.array(text(80)).max(8).catch([]).default([]),
  oemPartNumber: optionalText(40),
  applicability: z.enum(['generic', 'vehicle_specific']).catch('generic'),
  confidence: z.enum(['high', 'medium', 'low']).catch('medium'),
})

export type VisualItem = z.infer<typeof visualItemSchema>

export type VisualRequest = {
  topic: string
  caseRef?: string
  vehicle?: VehicleRef
  items: VisualItem[]
}

export const MAX_VISUAL_ITEMS = 4

/**
 * Parse a request, keeping every item that is valid on its own.
 *
 * Returns null only when nothing usable is left, which the caller treats as
 * "no pictures this time" — the explanation goes ahead regardless.
 */
export function parseVisualRequest(raw: unknown): VisualRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const items: VisualItem[] = []
  for (const it of Array.isArray(r.items) ? r.items : []) {
    const parsed = visualItemSchema.safeParse(it)
    if (parsed.success) items.push(parsed.data)
    if (items.length === MAX_VISUAL_ITEMS) break
  }
  if (items.length === 0) return null

  const vehicle = vehicleSchema.safeParse(r.vehicle ?? {})
  const v = vehicle.success ? vehicle.data : {}
  const hasVehicle = Object.values(v).some((x) => x !== undefined)
  const topic = text(120).safeParse(r.topic)
  const caseRef = text(60).safeParse(r.caseRef)

  return {
    topic: topic.success ? topic.data : items[0].component,
    caseRef: caseRef.success ? caseRef.data : undefined,
    vehicle: hasVehicle ? v : undefined,
    items,
  }
}

// ---------------------------------------------------------------------------
// What the interface shows
// ---------------------------------------------------------------------------

/**
 * How closely a shown picture relates to the vehicle in question. Decided by
 * the registry entry's verified fitment alone.
 */
export type Specificity = 'vehicle_verified' | 'generic'

export type ResolvedVisual = {
  item: VisualItem
  /** null when nothing suitable exists; `notes` then says so. */
  image: ImageEntry | null
  specificity: Specificity
  /** Plain-language caveats shown under the picture. */
  notes: string[]
}

export type VisualSet = {
  id: string
  topic: string
  caseRef?: string
  vehicle?: VehicleRef
  /** 'tool' when Claude asked; 'text' when matched from the words after the fact. */
  origin: 'tool' | 'text'
  visuals: ResolvedVisual[]
}
