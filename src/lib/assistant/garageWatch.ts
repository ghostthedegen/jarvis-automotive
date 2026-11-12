import type { Outcome, Pending } from '../../garageStore'

/**
 * What happened to a Garage Records preview, read from Garage Records' own
 * state as it changes. The HUD never decides a record was saved: it is told,
 * here, when the workbook said so — a commit that came back and set an "ok"
 * outcome — and a write that came back with an error is a failure, whatever
 * was said before it.
 *
 * The outcome of a write belongs to the preview that was being written, which
 * is not always the one on screen when the answer comes back: a new preview
 * can be made while a write is still in flight. So the preview that went busy
 * is remembered, and the workbook's answer is given to that one alone.
 */

export type GarageSnapshot = { pending: Pending | null; outcome: Outcome | null }

export type GarageChange =
  | { kind: 'awaiting'; planId: string; operation: string }
  | { kind: 'saving'; planId: string }
  | { kind: 'saved'; planId: string; operation: string; message: string }
  | { kind: 'failed'; planId: string; message: string }
  | { kind: 'cancelled'; planId: string }
  | { kind: 'superseded'; planId: string }

/** A preview whose write is in flight. */
type Committing = { planId: string; operation: string } | null

function step(prev: GarageSnapshot, next: GarageSnapshot, committing: Committing): { changes: GarageChange[]; committing: Committing } {
  const out: GarageChange[] = []
  const was = prev.pending
  const now = next.pending
  const newOutcome = next.outcome !== prev.outcome ? next.outcome : null

  // A write starting.
  if (was && now && was.plan.planId === now.plan.planId && now.busy && !was.busy) {
    committing = { planId: now.plan.planId, operation: now.plan.title }
    out.push({ kind: 'saving', planId: now.plan.planId })
  }

  // A write finishing: only the workbook's own answer, given to the preview written.
  const settled = committing && (newOutcome?.kind === 'ok' || newOutcome?.kind === 'error') && !now?.busy
  if (settled && committing && newOutcome) {
    if (newOutcome.kind === 'ok') {
      out.push({ kind: 'saved', planId: committing.planId, operation: committing.operation, message: newOutcome.text })
    } else {
      // Failed; the preview may have been kept so it can be tried again.
      out.push({ kind: 'failed', planId: committing.planId, message: newOutcome.text })
    }
  }
  const written = settled ? committing!.planId : null
  if (settled) committing = null

  // Replaced by a newer preview. One being written is not replaced: its write goes on.
  if (was && now && was.plan.planId !== now.plan.planId && was.plan.planId !== committing?.planId && was.plan.planId !== written) {
    out.push({ kind: 'superseded', planId: was.plan.planId })
  }

  // Gone without being written: cancelled by voice, by a button, or dropped
  // when another preview's write finished. Never "saved".
  if (was && !now && was.plan.planId !== written && was.plan.planId !== committing?.planId) {
    out.push({ kind: 'cancelled', planId: was.plan.planId })
  }

  if (now && (!was || was.plan.planId !== now.plan.planId)) {
    out.push({ kind: 'awaiting', planId: now.plan.planId, operation: now.plan.title })
  }
  return { changes: out, committing }
}

/**
 * Follows Garage Records from one state to the next, remembering which
 * preview is being written. Feed it every change, in order.
 */
export function createGarageWatch(): (prev: GarageSnapshot, next: GarageSnapshot) => GarageChange[] {
  let committing: Committing = null
  return (prev, next) => {
    const r = step(prev, next, committing)
    committing = r.committing
    return r.changes
  }
}

/** One change on its own, for a preview already busy in `prev` if it is. */
export function garageChanges(prev: GarageSnapshot, next: GarageSnapshot): GarageChange[] {
  const p = prev.pending
  return step(prev, next, p?.busy ? { planId: p.plan.planId, operation: p.plan.title } : null).changes
}
