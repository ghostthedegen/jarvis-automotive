/**
 * Whether the conversation log should follow new text down.
 *
 * It used to follow unconditionally: every streamed token set scrollTop to the
 * bottom, so scrolling up to reread the start of a long diagnostic answer was
 * undone by the next word. Now the log follows only while the reader is
 * already at (or very near) the bottom. Scroll up and it stays put; scroll back
 * down and it picks up following again.
 */

/** How close to the bottom still counts as "at the bottom", in pixels. A
 *  streamed line or two can land between the reader's last scroll event and
 *  the next paint, and that must not read as having scrolled away. */
export const FOLLOW_SLACK_PX = 48

export type ScrollBox = { scrollTop: number; scrollHeight: number; clientHeight: number }

export function nearBottom(el: ScrollBox, slack = FOLLOW_SLACK_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack
}

/**
 * Whether to keep following after a scroll event, given where the log was
 * before it and whether the reader is holding it (dragging the scrollbar or a
 * finger on it). Position alone is not enough: Chrome animates a wheel notch
 * over several frames, the first of which are still within the slack, so
 * "near the bottom" would resume following mid-gesture. Direction alone is not
 * enough either: the browser moves scrollTop up by itself when the log grows
 * taller or its content shrinks, and that is not the reader.
 *
 * So only the reader stops following — a wheel or key upward (handled where
 * the event arrives) or an upward move while they hold the log — and only a
 * move that is not upward resumes it: down into the slack, or resting on the
 * bottom. An upward move never resumes it, however close to the bottom it
 * ends, because that is the first frame of the reader leaving.
 */
export function keepFollowing(following: boolean, lastTop: number, el: ScrollBox, held = false): boolean {
  if (el.scrollTop < lastTop) return held ? false : following
  if (nearBottom(el, 1) || (el.scrollTop > lastTop && nearBottom(el))) return true
  return following
}

/** Keys that scroll a focused log upward. */
export const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
