import { addressOf, useOwner, type OwnerProfile } from './owner'
import { attentionLines, createAddresser, greetingLine, stripAddress } from './address'
import { phraseReady, primePhrases, setAddressing } from './tts'
import { attention } from './fillers'
import { isAvailable as engineReady } from './voiceEngine'

/**
 * The owner profile, applied to what JARVIS says: one addresser for the whole
 * session, so "don't overuse the name" holds across every reply, and the
 * speech layer told which address to keep and which to drop.
 */

const profile = (): OwnerProfile => useOwner.getState().profile

export const addresser = createAddresser(profile)

/** The reply to his name that carries the owner's name, kept ready to play. */
const namedAttention = (p: OwnerProfile) => (addressOf(p) && !p.formalAddress ? `Yes, ${addressOf(p)}?` : '')

function sync(p: OwnerProfile) {
  setAddressing(addressOf(p), [p.preferredName, p.formOfAddress])
}
sync(profile())

let primed = false

/**
 * Generate the replies to his name once the voice is free (after the intro).
 * A changed name is generated again; nothing about it is written anywhere.
 */
export function primeOwnerPhrases(): void {
  primed = true
  if (!engineReady()) return
  const p = profile()
  void primePhrases([...attentionLines(p), namedAttention(p)].filter(Boolean))
}

useOwner.subscribe((s, prev) => {
  if (s.profile === prev.profile) return
  sync(s.profile)
  if (primed) primeOwnerPhrases()
})

/** "Good morning, Alex. JARVIS is ready." Counts as using the name. */
export function startupGreeting(): string {
  const p = profile()
  if (addressOf(p)) addresser.used()
  return greetingLine(p)
}

/** A line with the owner addressed by nobody: for anything sent to the AI. */
export function withoutOwnerName(text: string): string {
  const p = profile()
  return stripAddress(text, [p.preferredName, p.formOfAddress])
}

/** What he says when called by name: only a line that can start at once. */
export function attentionReply(): string {
  const p = profile()
  const named = namedAttention(p)
  if (named && addresser.wants('ack') && phraseReady(named)) {
    addresser.used()
    return named
  }
  return attention(attentionLines(p), phraseReady)
}
