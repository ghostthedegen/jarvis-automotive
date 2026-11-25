import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
// Only files reachable from main.js are part of the prototype; leftovers of the single-overlay design stay on disk, unreferenced.
function reach(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const dir = entry.slice(0, entry.lastIndexOf('/') + 1);
  for (const m of read(entry).matchAll(/from '(\.[^']+)'/g)) {
    const parts = (dir + m[1]).split('/'); const out = [];
    for (const x of parts) { if (x === '..') out.pop(); else if (x !== '.') out.push(x); }
    reach(out.join('/'), seen);
  }
  return seen;
}
const JS = [...reach('src/main.js'), 'src/probe.js'].sort();
const APP = JS.filter((f) => f !== 'src/probe.js');
const CSS = readdirSync(new URL('styles/', root)).filter((f) => !['overlay.css'].includes(f)).map((f) => `styles/${f}`);
const ALL = [...JS, ...CSS, 'index.html'];
const find = (files, re) => files.filter((f) => re.test(read(f)));
const CHECKS = ['src/check.js', 'src/check-wall.js', 'src/check-media.js'];

test('the reachable set is the floating-panel design: no wall, grid, overlay or drawer modules', () => {
  for (const gone of ['src/overlay.js', 'src/layout.js', 'src/components.js', 'src/check-overlay.js', 'src/stage.js', 'src/wall.js', 'src/controller.js', 'src/ui/window.js', 'src/ui/bar.js', 'src/ui/flurry.js']) assert.ok(!JS.includes(gone), gone);
  for (const need of ['src/float-stage.js', 'src/panels.js', 'src/pm.js', 'src/fcontroller.js', 'src/strip.js', 'src/dock.js', 'src/check-float.js', 'src/check-wall.js', 'src/assets.js']) assert.ok(JS.includes(need), need);
});

test('no innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, new Function', () => {
  assert.deepEqual(find(JS, /innerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|srcdoc/), []);
  assert.deepEqual(find(JS.filter((f) => !CHECKS.includes(f)), /outerHTML/), [], 'outerHTML is read only by the mock signature');
  assert.ok(!/outerHTML\s*=/.test(read('src/check-wall.js')));
});

test('no anchors or images built from data; an iframe is created only in src/embed/adapters.js, never through h() or index.html', () => {
  assert.deepEqual(find(JS.filter((f) => f !== 'src/fixtures.js'), /\bh\(['"](a|iframe)['"]|createElement\(['"](a|img)['"]\)|<iframe|<a\s|<img/), []);
  assert.deepEqual(find(JS, /createElement\(['"]iframe['"]\)/), ['src/embed/adapters.js']);
  assert.deepEqual(find(['index.html'], /<iframe|<a\s|<img|<object|<embed/), []);
  assert.ok(/BANNED_TAGS = new Set\([^)]*'iframe'/.test(read('src/dom.js')), 'h() still bans iframe');
});

const PLATFORM_HOSTS = ['www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com', 'www.tiktok.com', 'www.instagram.com', 'www.facebook.com'];
const LITERAL_OK = ['src/fixtures.js', 'src/embed/parse.js', 'src/embed/adapters.js'];

test('no http:// or https:// strings in source, styles or index.html (fixtures hold fictional .example hosts; parse.js and adapters.js hold the platform hosts; index.html only the CSP frame-src)', () => {
  assert.deepEqual(find(ALL.filter((f) => !LITERAL_OK.includes(f) && f !== 'index.html'), /https?:\/\//), []);
  assert.deepEqual(find(['src/embed/parse.js', 'src/embed/adapters.js'], /http:\/\//), []);
  for (const f of ['src/embed/parse.js', 'src/embed/adapters.js']) for (const m of read(f).matchAll(/https:\/\/([^/'"`$?\s]*)/g)) assert.ok(m[1] === '' || PLATFORM_HOSTS.includes(m[1]) || m[1].includes('$'), `${f}: ${m[0]}`);
  assert.deepEqual([...read('index.html').matchAll(/https?:\/\/[^\s;"]*/g)].map((m) => m[0]), ['https://www.youtube-nocookie.com', 'https://www.tiktok.com', 'https://www.instagram.com', 'https://www.facebook.com']);
  const live = read('src/embed/live-fixtures.js');
  for (const m of live.matchAll(/https:\/\/([^/'"`$?\s]*)/g)) assert.ok(m[1] === '' || PLATFORM_HOSTS.includes(m[1]) || m[1].endsWith('.example.org') || m[1].includes('$'), m[0]);
  assert.deepEqual(find(['src/embed/live-fixtures.js'], /http:\/\//), []);
  const fx = read('src/fixtures.js');
  for (const m of fx.matchAll(/https?:\/\/([^/'"`$]*)/g)) assert.ok(m[1] === '' || m[1].endsWith('.example') || m[1].includes('$'), m[0]);
});

test('no @import, remote @font-face or remote stylesheet', () => {
  assert.deepEqual(find(CSS, /@import|@font-face|url\(\s*['"]?https?:/), []);
  assert.deepEqual(find(['index.html'], /rel="stylesheet"\s+href="https?:/), []);
});

test('no serif family (sans-serif is fine)', () => {
  for (const f of [...CSS, ...JS].filter((x) => !CHECKS.includes(x))) assert.ok(!/serif/i.test(read(f).replace(/sans-serif/gi, '')), f);
  assert.ok(!/\b(Georgia|Times|Cambria)\b/.test(CSS.map(read).join('')));
});

test('no overflow auto or scroll, no resize, no list-style other than none', () => {
  assert.deepEqual(find([...CSS, ...JS], /overflow(-[xy])?\s*:\s*(auto|scroll)/), []);
  assert.deepEqual(find(CSS, /resize\s*:\s*(?!none)[a-z]/), []);
  assert.deepEqual(find(CSS, /list-style\s*:\s*(?!none)/), []);
  assert.deepEqual(find(CSS, /auto-fit|auto-fill/), []);
});

test('index.html has the CSP with default-src none and the required directives, and no inline script, style or handler', () => {
  const html = read('index.html');
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(d), d);
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(html));
  assert.ok(!/<style|\sstyle=|\son[a-z]+=/.test(html));
});

test('CSP frame-src is exactly the four platform hosts; script, connect, img, media and default stay closed', () => {
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const dir = (name) => (csp.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${name} `)) || '').slice(name.length + 1);
  assert.equal(dir('frame-src'), 'https://www.youtube-nocookie.com https://www.tiktok.com https://www.instagram.com https://www.facebook.com');
  assert.ok(!/\*|https:(?!\/\/)|data:/.test(dir('frame-src')));
  assert.deepEqual([dir('script-src'), dir('connect-src'), dir('img-src'), dir('media-src'), dir('default-src'), dir('object-src')], ["'self'", "'self'", "'self' data:", "'self'", "'none'", "'none'"]);
  assert.ok(!/child-src|worker-src/.test(csp));
});

test('embedded players: the sandbox and allow strings are fixed and minimal, no wildcard postMessage, no platform script, no fetch', () => {
  const ad = read('src/embed/adapters.js');
  assert.ok(/SANDBOX = 'allow-scripts allow-same-origin allow-presentation'/.test(ad));
  assert.ok(!/allow-(top-navigation|popups|forms|modals|downloads|pointer-lock|storage-access)/.test(ad));
  for (const m of ad.matchAll(/allow: '([^']*)'/g)) assert.ok(!/camera|microphone|geolocation|display-capture|clipboard|payment|usb/.test(m[1]), m[1]);
  assert.deepEqual(find(JS, /postMessage\([^)]*,\s*['"]\*['"]\)/), []);
  assert.ok(/postMessage\(.*, ad\.origin\)/.test(ad));
  assert.deepEqual(find([...JS, 'src/embed/live-fixtures.js'], /createElement\(['"]script['"]\)|iframe_api|(?<![\w-])embed\.js|connect\.facebook|sdk\.js|platform\.instagram/), []);
  assert.ok(!/\.src\s*=|\.srcdoc|innerHTML/.test(ad), 'attributes only, from validated ids');
  assert.ok(!/frame\.setAttribute\('(src|srcdoc)', (spec|raw|url)/.test(ad));
});

test('the platform link fixtures are loaded only by a dynamic import behind ?live=1 and are not reachable statically', () => {
  assert.ok(!JS.includes('src/embed/live-fixtures.js'));
  assert.ok(/params\.live && [^\n]*await import\('\.\/embed\/live-fixtures\.js'\)/.test(read('src/main.js')));
  assert.deepEqual(find(JS, /live-fixtures/).filter((f) => f !== 'src/main.js'), []);
});

test('no setInterval and no orphan timers: the controller clock is the only timer (main.js adds the check wait; probe.js only counts)', () => {
  assert.deepEqual(find(APP, /setInterval|requestAnimationFrame/), []);
  assert.deepEqual(find(APP.filter((f) => !['src/main.js', 'src/fcontroller.js', 'src/dock.js'].includes(f)), /setTimeout/), [], 'only the controller, the dock (through the controller clock) and main.js name a timer');
  const probe = read('src/probe.js');
  assert.ok(/\?check=|\[\?&\]check=/.test(probe) || probe.includes('check='), 'the probe is active only for ?check=');
  assert.ok(!/(?<![.\w])(setTimeout|setInterval|requestAnimationFrame)\(/.test(probe.replace(/globalThis\.\w+ = function[^{]*\{[^]*?\};/g, '')), 'the probe schedules nothing of its own');
});

test('the probe script is a classic script loaded before the module, and nothing else is inline', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('src/probe.js') > 0 && html.indexOf('src/probe.js') < html.indexOf('type="module"'));
});

test('no <a>, no list tags, no form controls built anywhere in the sources (h() bans them too)', () => {
  assert.deepEqual(find(APP.filter((f) => f !== 'src/fixtures.js' && f !== 'src/dom.js' && !CHECKS.includes(f)), /h\(['"](a|ul|ol|li|form|input|iframe)['"]/), []);
});

test('no pink or red hue in tokens', () => {
  const t = read('styles/tokens.css');
  for (const m of t.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    assert.ok(!(r > 120 && r > g + 60 && r > b + 30 && g < 120), `red/pink-like ${m[0]}`);
    assert.ok(!(r > 150 && b > 120 && g < r - 50 && g < b - 30), `pink/magenta-like ${m[0]}`);
  }
});

test('the reference product name never appears as a word in source or styles', () => {
  const needle = new RegExp(`\\b${['r', 'o', 's', 'e'].join('')}\\b`, 'i');
  assert.deepEqual(ALL.filter((f) => needle.test(read(f))), []);
});

test('the panels never style or mark the mock: no filter or transform on #mock; float styles never name mock selectors; the stage touches no mock attribute', () => {
  const mock = read('styles/mock.css');
  assert.ok(!/#mock\s*\{[^}]*(filter|backdrop-filter|transform)/.test(mock));
  assert.ok(!/#mock(-base|-cards)?\b/.test(['float', 'windows', 'preview', 'video'].map((n) => read(`styles/${n}.css`)).join('')));
  const st = read('src/float-stage.js');
  assert.ok(!/mock\.(style|classList|dataset)|mock-base|mock\.(set|remove)Attribute/.test(st));
});

test('no scrim, no grid, no @property and no full-screen layer in the float styles', () => {
  const css = read('styles/float.css');
  assert.ok(!/@property|scrim|backdrop-filter|grid-template-areas/.test(css));
  assert.ok(!/#fp-layer[^{]*\{[^}]*background/.test(css));
  assert.ok(!/(wall|rw-stage|rw-scrim)/.test(read('index.html')));
});

test('media: only local assets, the allow-list path pattern, no controls or autoplay attribute, and a media-src self CSP', () => {
  assert.deepEqual(find(JS.filter((f) => !CHECKS.includes(f)), /\.(src|poster)\s*=\s*['"`]h|autoplay\s*=\s*true|controls\s*=\s*true|setAttribute\('(autoplay|controls)'/), []);
  assert.ok(/media-src 'self'/.test(read('index.html')));
  assert.ok(read('src/assets.js').includes('PATH_RE = /^assets'));
});

test('no remote requests: fetch only appears in check.js, and only to /upload', () => {
  assert.deepEqual(find(JS.filter((f) => f !== 'src/check.js'), /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/), []);
  assert.ok(/fetch\(`\/upload\?name=/.test(read('src/check.js')));
});
