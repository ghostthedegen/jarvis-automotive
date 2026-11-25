// Focus trap and focus restore. The pure parts are tested; the DOM helpers are thin.
/** Index to focus after Tab / Shift+Tab inside a trap of `count` stops; `at` is the current index or -1. */
export function cycle(count, at, shift) {
  if (count <= 0) return -1;
  if (at < 0) return shift ? count - 1 : 0;
  return shift ? (at === 0 ? count - 1 : at - 1) : (at === count - 1 ? 0 : at + 1);
}

/** Where focus goes when the overlay closes: the invoker if it is still there, else the fallback, never the body. */
export function restoreTarget(invoker, fallback) {
  if (invoker && invoker.isConnected && !invoker.disabled) return invoker;
  return fallback && fallback.isConnected ? fallback : null;
}

const STOPS = 'button:not([disabled]),[tabindex="0"],[tabindex="-1"][data-stop]';
/** Visible, enabled stops of a root, skipping anything inside an inert or hidden ancestor. */
export function stops(root) {
  return [...root.querySelectorAll(STOPS)].filter((el) => !el.closest('[inert]') && !el.closest('[hidden]') && el.getClientRects().length > 0);
}

export function trapTab(e, root, doc = globalThis.document) {
  const list = stops(root).filter((el) => el.getAttribute('tabindex') !== '-1');
  const at = list.indexOf(doc.activeElement);
  const next = cycle(list.length, at, e.shiftKey);
  e.preventDefault();
  if (next >= 0) list[next].focus();
  return next;
}
