/**
 * What the HUD's buttons do, supplied by App once it is running. The buttons
 * and the voice commands go through the same functions, so "stop" said and
 * Stop pressed cannot behave differently.
 */
export type AssistantControls = {
  /** Stop whatever he is doing: the answer in flight, speech, a walk-through. */
  stop: () => void
  /** Ask again, as if it had been said. */
  ask: (text: string) => void
  walkthrough: () => void
  walk: {
    next: () => void
    previous: () => void
    pause: () => void
    resume: () => void
    stop: () => void
  }
}

const noop = () => {}

let current: AssistantControls = {
  stop: noop,
  ask: noop,
  walkthrough: noop,
  walk: { next: noop, previous: noop, pause: noop, resume: noop, stop: noop },
}

export function setControls(c: AssistantControls): void {
  current = c
}

export function controls(): AssistantControls {
  return current
}
