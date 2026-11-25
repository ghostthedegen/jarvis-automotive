// The single allow-list of local media. This is the only place a media src is ever produced; no URL is ever used.
export const ASSETS = Object.freeze({
  'img.hero.report': 'assets/img/hero-report.png',
  'img.hero.preview': 'assets/img/hero-preview.png',
  'img.poster.helio': 'assets/video/helio-demo-poster.png',
  'vid.helio.demo': 'assets/video/helio-demo.webm',
});
const ID_RE = /^[a-z0-9.]{1,32}$/;
const PATH_RE = /^assets\/[a-z0-9/._-]+\.(png|webm|svg)$/;
const has = (id) => typeof id === 'string' && ID_RE.test(id) && Object.prototype.hasOwnProperty.call(ASSETS, id);

/** The local path for an asset id, or null for anything that is not allow-listed (URLs, data:, paths, long or odd ids). */
export const assetPath = (id) => (has(id) && PATH_RE.test(ASSETS[id]) && !ASSETS[id].includes('..') ? ASSETS[id] : null);
/** An id that is safe to keep in normalised data, or null. */
export const assetId = (id) => (assetPath(id) ? id : null);

/** Set el.src (or poster) from an asset id; does nothing and returns false when the id is not allowed. */
export function localSrc(el, id, attr = 'src') {
  const p = assetPath(id);
  if (!p || !PATH_RE.test(p)) return false;
  el.setAttribute(attr, p);
  return true;
}
