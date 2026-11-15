import { create } from 'zustand'

/**
 * Who JARVIS is talking to: a small personalisation profile, kept with the
 * rest of the app's settings (localStorage, which Electron keeps in this
 * Windows user's %APPDATA%\JARVIS folder). Nothing in it leaves the PC: the
 * name is never sent to the AI and never written to a log.
 *
 * "Owner" is context for how JARVIS speaks, nothing more. It grants no
 * permission, skips no confirmation and unlocks no tool; nothing outside the
 * speech layer reads it.
 */

export type NameFrequency = 'rarely' | 'naturally' | 'frequently'

export type OwnerProfile = {
  /** What the owner is called, e.g. "Alex". Empty until someone enters one. */
  preferredName: string
  /** Fixed: this profile describes the person who owns this JARVIS. */
  relationship: 'owner'
  /** What JARVIS calls them out loud. Empty means the preferred name. */
  formOfAddress: string
  /** "Sir" instead of a name. Off by default. */
  formalAddress: boolean
  /** How often the name comes up in conversation. */
  nameFrequency: NameFrequency
}

export const NAME_FREQUENCIES: Array<{ id: NameFrequency; label: string; hint: string }> = [
  { id: 'rarely', label: 'Rarely', hint: 'Greetings and warnings only' },
  { id: 'naturally', label: 'Naturally', hint: 'Greetings, corrections, warnings and now and then' },
  { id: 'frequently', label: 'Frequently', hint: 'More often, never twice in one reply' },
]

export const OWNER_KEY = 'jarvis.owner'
export const NAME_MAX = 24

export const DEFAULT_PROFILE: OwnerProfile = {
  preferredName: '',
  relationship: 'owner',
  formOfAddress: '',
  formalAddress: false,
  nameFrequency: 'naturally',
}

/** Letters, spaces, apostrophes, hyphens and full stops, at most NAME_MAX of them. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[^\p{L}\p{M}'’ .-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim()
}

/** Anything stored, or half a patch, made into a valid profile. */
export function coerceProfile(raw: unknown): OwnerProfile {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const freq = NAME_FREQUENCIES.some((f) => f.id === o.nameFrequency) ? (o.nameFrequency as NameFrequency) : DEFAULT_PROFILE.nameFrequency
  return {
    preferredName: cleanName(o.preferredName),
    relationship: 'owner',
    formOfAddress: cleanName(o.formOfAddress),
    formalAddress: o.formalAddress === true,
    nameFrequency: freq,
  }
}

/** What JARVIS calls the owner out loud, or '' for no address at all. */
export function addressOf(p: OwnerProfile): string {
  if (p.formalAddress) return 'sir'
  return p.formOfAddress || p.preferredName
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * A name a particular build starts with, for a profile that has never been
 * saved: set at build time (VITE_OWNER_NAME) for a personal or test build.
 * Release builds set nothing, so a new user starts with no name.
 */
function seedName(): string {
  try {
    // Written out in full: Vite only replaces this exact form at build time.
    // Outside a Vite build (the tests) import.meta.env is absent and this throws.
    return cleanName(import.meta.env.VITE_OWNER_NAME)
  } catch {
    return ''
  }
}

/**
 * The stored profile. A profile that has never been saved takes the build's
 * seed name, if it has one, and is saved straight away, so the name survives
 * a later build that has none.
 */
export function loadProfile(store: Storage | null = storage(), seed = seedName()): OwnerProfile {
  try {
    const raw = store?.getItem(OWNER_KEY)
    if (raw) return coerceProfile(JSON.parse(raw))
  } catch {
    /* unreadable: start again from the defaults */
  }
  const fresh = coerceProfile({ ...DEFAULT_PROFILE, preferredName: seed })
  if (seed) saveProfile(fresh, store)
  return fresh
}

export function saveProfile(p: OwnerProfile, store: Storage | null = storage()): void {
  try {
    store?.setItem(OWNER_KEY, JSON.stringify(coerceProfile(p)))
  } catch {
    /* storage full or blocked: the profile still applies until restart */
  }
}

type OwnerState = {
  profile: OwnerProfile
  update: (patch: Partial<OwnerProfile>) => void
}

export const useOwner = create<OwnerState>((set, get) => ({
  profile: loadProfile(),
  update: (patch) => {
    const profile = coerceProfile({ ...get().profile, ...patch })
    saveProfile(profile)
    set({ profile })
  },
}))
