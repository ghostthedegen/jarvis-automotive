import { speakable } from '../answer'
import { layoutBlocks, spokenFor, type Result } from './blocks'

/**
 * "Walk me through it": one block at a time, highlighted while its own
 * content is spoken, then the next.
 *
 * The highlight moves when a block's speech is handed to the speaker and the
 * walk only advances when that speech has finished, so what is lit is always
 * what is being said. Pausing (or being cut off by "Hi Jarvis") stops the
 * speech and keeps the place; a stale playback from before a pause or a jump
 * can never move the highlight, because every playback carries the run it
 * belongs to.
 *
 * With Voice Response off nothing is spoken, so nothing advances on its own:
 * the steps are moved by Next and Previous.
 */

/** One stop on the walk: a block, or one step of a checklist (`item`). */
export type WalkStep = { blockId: string; item: number | null; text: string }
export type WalkStatus = 'playing' | 'paused' | 'done'

export type Walk = {
  resultId: string
  steps: WalkStep[]
  index: number
  status: WalkStatus
}

/**
 * The stops a walk-through makes, in the order the blocks are laid out. A
 * checklist is taken a step at a time, its safety notes first; sources are not
 * read.
 */
export function walkSteps(r: Result): WalkStep[] {
  const { primary, stacked } = layoutBlocks(r.blocks, Number.MAX_SAFE_INTEGER)
  const out: WalkStep[] = []
  for (const b of [...primary, ...stacked]) {
    if (b.kind === 'checklist') {
      if (b.safety.length) out.push({ blockId: b.id, item: null, text: speakable(b.safety.map((s) => `Safety: ${s}`).join('\n')) })
      b.steps.forEach((s, i) => out.push({ blockId: b.id, item: i, text: speakable(`Step ${i + 1}: ${s}`) }))
    } else {
      out.push({ blockId: b.id, item: null, text: spokenFor(b) })
    }
  }
  return out.filter((s) => s.text.trim())
}

export type Playback = { done: Promise<void>; cancel: () => void }

export type WalkerDeps = {
  /** Speak this text; resolves when it has finished or was cancelled. */
  speak: (text: string) => Playback
  /** Whether anything will actually be heard. */
  voice: () => boolean
  onChange: (w: Walk | null) => void
  /** The walk ended by reaching its end or being stopped. */
  onEnd: (how: 'done' | 'stopped') => void
  /**
   * The walk stays open but has stopped talking on its own account — paused,
   * or Voice Response went off — so whoever holds the conversation should
   * stop waiting for it. Not called for interrupted() or dismiss(): whoever
   * cut it off decides what happens next.
   */
  onRelease: () => void
}

export function createWalker(deps: WalkerDeps) {
  let walk: Walk | null = null
  let run = 0
  let current: Playback | null = null

  const emit = () => deps.onChange(walk ? { ...walk } : null)

  const halt = () => {
    run++
    const c = current
    current = null
    c?.cancel()
  }

  const play = (i: number) => {
    if (!walk) return
    halt()
    const mine = run
    walk = { ...walk, index: i, status: deps.voice() ? 'playing' : 'paused' }
    emit()
    if (walk.status !== 'playing') {
      // Nothing will be heard, so nothing will finish: hand the conversation back.
      deps.onRelease()
      return
    }
    const p = deps.speak(walk.steps[i].text)
    current = p
    void p.done.then(() => {
      if (mine !== run || !walk) return
      current = null
      if (walk.index + 1 < walk.steps.length) play(walk.index + 1)
      else {
        walk = { ...walk, status: 'done' }
        emit()
        deps.onEnd('done')
      }
    })
  }

  return {
    state: () => (walk ? { ...walk } : null),
    /** False when the result has nothing to walk through. */
    start(r: Result): boolean {
      const steps = walkSteps(r)
      halt()
      if (!steps.length) {
        walk = null
        emit()
        return false
      }
      walk = { resultId: r.id, steps, index: 0, status: 'paused' }
      play(0)
      return true
    },
    /** Walk steps made elsewhere (the research workspace's panels), under an id of the caller's choosing. */
    startSteps(id: string, steps: WalkStep[]): boolean {
      halt()
      if (!steps.length) {
        walk = null
        emit()
        return false
      }
      walk = { resultId: id, steps, index: 0, status: 'paused' }
      play(0)
      return true
    },
    next() {
      if (!walk) return
      if (walk.index + 1 >= walk.steps.length) {
        halt()
        walk = { ...walk, status: 'done' }
        emit()
        deps.onEnd('done')
        return
      }
      play(walk.index + 1)
    },
    previous() {
      if (!walk) return
      play(Math.max(0, walk.index - 1))
    },
    pause() {
      if (!walk || walk.status !== 'playing') return
      halt()
      walk = { ...walk, status: 'paused' }
      emit()
      deps.onRelease()
    },
    resume() {
      if (!walk) return
      play(walk.status === 'done' ? 0 : walk.index)
    },
    stop() {
      if (!walk) return
      halt()
      walk = null
      emit()
      deps.onEnd('stopped')
    },
    /** Ended because something else is starting (a new question): no onEnd. */
    dismiss() {
      if (!walk) return
      halt()
      walk = null
      emit()
    },
    /** Cut off by "Hi Jarvis" or the talk key: keep the place, stop talking. */
    interrupted() {
      if (!walk) return
      halt()
      if (walk.status === 'playing') {
        walk = { ...walk, status: 'paused' }
        emit()
      }
    },
  }
}

export type Walker = ReturnType<typeof createWalker>
