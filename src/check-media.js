// Media and remote-content checks: everything must be local, nothing has native controls, nothing is a link.
// The only remote content allowed is ONE player iframe inside #ro-root .vd-embed, from an exact platform host, sandboxed, and only after the owner pressed PLAY / LOAD PLAYER.
import { SANDBOX } from './embed/adapters.js';
const REL = /^assets\/[a-z0-9/._-]+\.(png|webm|svg)$/;
const FRAME_SRC = /^https:\/\/(www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}\?|www\.tiktok\.com\/player\/v1\/\d{15,22}\?|www\.instagram\.com\/(reel|p)\/[A-Za-z0-9_-]{5,40}\/embed\/$|www\.facebook\.com\/plugins\/video\.php\?href=https%3A%2F%2Fwww\.facebook\.com%2F)/;
const rect = (e) => e.getBoundingClientRect();
const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

export function mediaProblems() {
  const out = [];
  const root = document.getElementById('ro-root');
  for (const v of root.querySelectorAll('video')) {
    if (v.hasAttribute('controls') || v.controls) out.push('video has native controls');
    if (v.autoplay || v.hasAttribute('autoplay')) out.push('video autoplays');
    if (!v.muted) out.push('video is not muted at rest');
    if (!['metadata', 'none'].includes(v.getAttribute('preload'))) out.push('video preload is not metadata or none');
    const p = v.getAttribute('poster');
    if (p && !REL.test(p)) out.push('video poster is not a local asset');
    const s = v.getAttribute('src');
    if (s && !REL.test(s)) out.push('video src is not a local asset');
    if (v.currentSrc && !v.currentSrc.startsWith(location.origin + '/assets/')) out.push('video currentSrc is not under /assets/');
  }
  for (const i of root.querySelectorAll('img')) if (!REL.test(i.getAttribute('src') || '')) out.push('img src is not a local asset');
  const bad = document.querySelectorAll('object,embed,a[href],source[src],link[rel="preload"],link[rel="prefetch"]').length;
  if (bad) out.push(`${bad} forbidden elements (object, embed, a, source, link)`);
  out.push(...embedProblems(root));
  for (const s of document.querySelectorAll('script[src]')) if (!/^src\/[a-z-]+\.js$/.test(s.getAttribute('src'))) out.push('script src outside src/');
  const entries = performance.getEntriesByType('resource').map((e) => e.name);
  const remote = entries.filter((n) => !n.startsWith(location.origin));
  if (remote.length && !document.querySelector('iframe')) out.push(`${remote.length} cross-origin requests with no player frame (nothing remote may load before PLAY)`);
  const strange = entries.filter((n) => n.startsWith(location.origin) && !/\/(assets|src|styles)\//.test(n) && !/\/(index\.html)?(\?|$)/.test(n.slice(location.origin.length)) && !/\/upload\?/.test(n));
  if (strange.length) out.push(`${strange.length} requests outside assets, src, styles`);
  if (document.querySelector('#ro-root .vd-off') && document.querySelector('#ro-root .vd-bar, #ro-root .vd-big, #ro-root video')) out.push('an unavailable video still has a control bar, play button or video element');
  const p = document.querySelectorAll('#ro-root .pv a, #ro-root .pv [href]').length;
  if (p) out.push('preview contains links');
  if (document.querySelector('#ro-root .pv-sb, #ro-root .pv-thumb')) out.push('preview has a scrollbar-like decoration');
  return { problems: out, resources: entries.length, remote: remote.length };
}

/** After dispose: no video element, no src, nothing playing. */
export function releasedProblems(detached) {
  const out = [];
  if (detached && (detached.hasAttribute('src') || !detached.paused)) out.push('video not released after dispose');
  return out;
}

/** Player frames: none at rest; at most one, inside the video panel, exact host, sandboxed; our controls never overlap it. */
export function embedProblems(root) {
  const out = [];
  const frames = [...document.querySelectorAll('iframe')];
  const panel = root.querySelector('.vd-embed');
  const idle = !panel || panel.dataset.vs === 'idle' || panel.dataset.vs === 'error';
  if (frames.length && idle) out.push('a player frame exists while the panel is idle or showing the fallback');
  if (frames.length > 1) out.push('more than one player frame');
  for (const f of frames) {
    if (rect(f).width < 200 || rect(f).height < 200) out.push('a player frame is smaller than 200 by 200 pixels');
    if (!f.closest('.fp[data-s="expanded"]')) out.push('a player frame is outside the expanded panel');
    if (!f.closest('#ro-root .vd-embed .vd-stage')) out.push('a player frame outside the video panel stage');
    if (!FRAME_SRC.test(f.getAttribute('src') || '')) out.push('a player frame src is not an allow-listed platform URL');
    if (f.getAttribute('sandbox') !== SANDBOX) out.push('a player frame has the wrong sandbox');
    if (!f.getAttribute('referrerpolicy')) out.push('a player frame has no referrerpolicy');
    for (const k of root.querySelectorAll('.vd-embed .vd-bar *, .vd-embed .vd-st, .vd-embed .vd-card:not([hidden])')) if (hit(rect(k), rect(f))) out.push('our controls or text overlap the player rectangle');
  }
  if (panel) {
    const stage = rect(panel.querySelector('.vd-stage'));
    for (const k of panel.querySelectorAll('.vd-bar > *, .vd-st')) if (!k.hidden && hit(rect(k), stage)) out.push(`a ${k.className.split(' ')[0]} overlaps the video stage`);
    for (const k of panel.querySelectorAll('button')) if (!k.hidden && (rect(k).width < 1 || k.scrollWidth > k.clientWidth + 1)) out.push(`a video button is cut: ${k.textContent}`);
  }
  return out;
}
