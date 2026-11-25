// "Open original": the only way a video card leaves JARVIS. The URL is re-validated and rebuilt, never used as given.
import { openableUrl } from './parse.js';

/** Opens the validated URL in a new tab with no opener and no referrer. Returns false (and opens nothing) for anything unsafe. */
export function openOriginal(url, { open = globalThis.open } = {}) {
  const safe = openableUrl(url, { video: true });
  if (!safe || typeof open !== 'function') return false;
  open(safe, '_blank', 'noopener,noreferrer');
  return true;
}
