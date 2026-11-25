// Pure URL parsing for platform video links. Nothing here touches the DOM or the network.
// parseVideoUrl(raw, { video }) -> { platform, id, canonicalUrl, embedKind } | { platform: 'other', host, canonicalUrl, plain } | null
// null: not a usable https URL at all (no card). 'other': an https host we do not embed (a card with OPEN ORIGINAL only; `plain`
// hosts - IP literals, punycode - get text only and no button). The canonical URL is always rebuilt from platform, id and path.
const MAX_LEN = 2048;
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const TT_ID = /^\d{15,22}$/;
const IG_ID = /^[A-Za-z0-9_-]{5,40}$/;
const FB_ID = /^\d{5,25}$/;
const YT_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const TT_HOSTS = new Set(['www.tiktok.com', 'tiktok.com', 'm.tiktok.com']);
const IG_HOSTS = new Set(['www.instagram.com', 'instagram.com']);
const FB_HOSTS = new Set(['www.facebook.com', 'facebook.com', 'm.facebook.com']);

/** The four exact hosts the CSP frame-src allows and the adapters embed from. */
export const EMBED_HOSTS = { youtube: 'www.youtube-nocookie.com', tiktok: 'www.tiktok.com', instagram: 'www.instagram.com', facebook: 'www.facebook.com' };
export const PLATFORMS = ['youtube', 'tiktok', 'instagram', 'facebook'];

const seg = (path) => path.split('/').filter((s) => s !== '');
const ok = (platform, id, canonicalUrl, embedKind, extra = {}) => ({ platform, id, canonicalUrl, embedKind, ...extra });

function youtube(u, host) {
  const parts = seg(u.pathname);
  let id = null;
  let short = false;
  if (host === 'youtu.be') id = parts.length === 1 ? parts[0] : null;
  else if (parts.length === 1 && parts[0] === 'watch') id = u.searchParams.get('v');
  else if (parts.length === 2 && ['embed', 'live'].includes(parts[0]) && host !== 'music.youtube.com') id = parts[1];
  else if (parts.length === 2 && parts[0] === 'shorts' && host !== 'music.youtube.com') { id = parts[1]; short = true; }
  if (host === 'music.youtube.com' && parts[0] !== 'watch') id = null;
  if (id === null || !YT_ID.test(id)) return null;
  return ok('youtube', id, short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`, 'iframe-api');
}

function tiktok(u) {
  const parts = seg(u.pathname);
  if (parts.length === 3 && /^@[\w.]{1,40}$/.test(parts[0]) && parts[1] === 'video' && TT_ID.test(parts[2])) return ok('tiktok', parts[2], `https://www.tiktok.com/${parts[0]}/video/${parts[2]}`, 'iframe-api');
  if (parts.length === 3 && parts[0] === 'player' && parts[1] === 'v1' && TT_ID.test(parts[2])) return ok('tiktok', parts[2], `https://www.tiktok.com/@_/video/${parts[2]}`, 'iframe-api'); // '@_' is a placeholder user (INFER: TikTok redirects by id)
  return null;
}

function instagram(u, isVideo) {
  const parts = seg(u.pathname);
  if (parts.length === 3 && /^[\w.]{1,30}$/.test(parts[0])) parts.shift(); // /{user}/reel/{id}
  if (parts.length !== 2 || !IG_ID.test(parts[1])) return null;
  if (parts[0] === 'reel' || parts[0] === 'reels') return ok('instagram', parts[1], `https://www.instagram.com/reel/${parts[1]}/`, 'iframe-plain', { variant: 'reel' });
  if (parts[0] === 'p' && isVideo) return ok('instagram', parts[1], `https://www.instagram.com/p/${parts[1]}/`, 'iframe-plain', { variant: 'p' });
  return null;
}

function facebook(u) {
  const parts = seg(u.pathname);
  const fb = (id, path) => ok('facebook', id, `https://www.facebook.com/${path}`, 'iframe-plain');
  if (parts.length === 2 && parts[0] === 'reel' && FB_ID.test(parts[1])) return fb(parts[1], `reel/${parts[1]}`);
  const v = u.searchParams.get('v');
  if (parts.length === 1 && parts[0] === 'watch' && v !== null && FB_ID.test(v)) return fb(v, `watch/?v=${v}`);
  if (parts.length === 2 && parts[0] === 'videos' && FB_ID.test(parts[1])) return fb(parts[1], `videos/${parts[1]}/`);
  if (parts.length === 3 && /^[\w.-]{1,80}$/.test(parts[0]) && parts[1] === 'videos' && FB_ID.test(parts[2])) return fb(parts[2], `${parts[0]}/videos/${parts[2]}/`);
  return null;
}

const plainHost = (host) => host.includes(':') || /^[\d.]+$/.test(host) || host.split('.').some((l) => l.startsWith('xn--')) || /[^a-z0-9.-]/.test(host);

/** An https URL on any other host: only the host, path and query survive, never credentials or the fragment. */
function other(u, host) {
  const plain = plainHost(host) || !host.includes('.');
  return { platform: 'other', host, canonicalUrl: plain ? null : `https://${host}${u.pathname}${u.search}`, plain };
}

export function parseVideoUrl(raw, { video = false } = {}) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LEN || /[\u0000- \u007f-\u009f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '' || u.hostname === '') return null;
  const host = u.hostname.toLowerCase();
  let hit = null;
  if (YT_HOSTS.has(host)) hit = youtube(u, host);
  else if (TT_HOSTS.has(host)) hit = tiktok(u);
  else if (IG_HOSTS.has(host)) hit = instagram(u, video);
  else if (FB_HOSTS.has(host)) hit = facebook(u);
  return hit || other(u, host);
}

/** The URL that Open original may open: re-validated, rebuilt, https only. null when there is nothing safe to open. */
export function openableUrl(raw, opts) {
  const p = parseVideoUrl(raw, opts);
  return p && p.canonicalUrl ? p.canonicalUrl : null;
}
