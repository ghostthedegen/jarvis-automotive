import test from 'node:test';
import assert from 'node:assert/strict';
import { openableUrl, parseVideoUrl } from '../src/embed/parse.js';

const YT = 'dQw4w9WgXcQ';
const TT = '6718335390845095173';
const yt = (u) => parseVideoUrl(u);

test('YouTube: watch, shorts, embed, live, youtu.be, mobile and www hosts give one id and a rebuilt canonical URL', () => {
  for (const u of [`https://www.youtube.com/watch?v=${YT}`, `https://youtube.com/watch?v=${YT}&t=5&list=x`, `https://m.youtube.com/watch?v=${YT}`, `https://music.youtube.com/watch?v=${YT}`,
    `https://youtu.be/${YT}?si=abc`, `https://www.youtube.com/embed/${YT}`, `https://www.youtube.com/live/${YT}?feature=share`, `HTTPS://WWW.YOUTUBE.COM/watch?v=${YT}`]) {
    const p = yt(u);
    assert.deepEqual([p.platform, p.id, p.canonicalUrl, p.embedKind], ['youtube', YT, `https://www.youtube.com/watch?v=${YT}`, 'iframe-api'], u);
  }
  const s = yt(`https://www.youtube.com/shorts/${YT}`);
  assert.deepEqual([s.id, s.canonicalUrl], [YT, `https://www.youtube.com/shorts/${YT}`]);
});

test('YouTube: bad ids, extra segments and music.youtube.com non-watch paths are not video cards', () => {
  for (const u of ['https://www.youtube.com/watch?v=short', 'https://www.youtube.com/watch?v=dQw4w9WgXc!', 'https://www.youtube.com/watch', 'https://youtu.be/', `https://youtu.be/${YT}/x`,
    `https://www.youtube.com/embed/${YT}/x`, `https://music.youtube.com/embed/${YT}`, 'https://www.youtube.com/@channel', `https://www.youtube.com/watch?v=${YT}x`]) assert.equal(yt(u).platform, 'other', u);
});

test('TikTok: video and player URLs; short links are other', () => {
  const a = yt(`https://www.tiktok.com/@scout2015/video/${TT}?lang=en`);
  assert.deepEqual([a.platform, a.id, a.canonicalUrl], ['tiktok', TT, `https://www.tiktok.com/@scout2015/video/${TT}`]);
  assert.equal(yt(`https://m.tiktok.com/@a.b_c/video/${TT}`).platform, 'tiktok');
  assert.equal(yt(`https://tiktok.com/player/v1/${TT}`).id, TT);
  for (const u of ['https://vm.tiktok.com/ZMabc/', 'https://www.tiktok.com/t/ZTabc/', 'https://www.tiktok.com/@a/video/123', 'https://www.tiktok.com/@a/video/abc', `https://www.tiktok.com/video/${TT}`]) assert.equal(yt(u).platform, 'other', u);
});

test('Instagram: reel, reels, user-prefixed reel; /p/ only when the manifest marks it video', () => {
  assert.deepEqual([yt('https://www.instagram.com/reel/DEqUnhhzuyt/?igsh=x').platform, yt('https://www.instagram.com/reel/DEqUnhhzuyt/').canonicalUrl], ['instagram', 'https://www.instagram.com/reel/DEqUnhhzuyt/']);
  assert.equal(yt('https://instagram.com/reels/DEqUnhhzuyt').id, 'DEqUnhhzuyt');
  assert.equal(yt('https://www.instagram.com/some.user/reel/DEqUnhhzuyt/').id, 'DEqUnhhzuyt');
  assert.equal(yt('https://www.instagram.com/p/DEqUnhhzuyt/').platform, 'other');
  const p = parseVideoUrl('https://www.instagram.com/p/DEqUnhhzuyt/', { video: true });
  assert.deepEqual([p.platform, p.variant, p.canonicalUrl], ['instagram', 'p', 'https://www.instagram.com/p/DEqUnhhzuyt/']);
  assert.equal(yt('https://www.instagram.com/reel/ab/').platform, 'other');
});

test('Facebook: reel, watch, page videos, bare videos; fb.watch is other', () => {
  assert.equal(yt('https://www.facebook.com/reel/1234567890').canonicalUrl, 'https://www.facebook.com/reel/1234567890');
  assert.equal(yt('https://m.facebook.com/watch/?v=10153231379946729&ref=x').canonicalUrl, 'https://www.facebook.com/watch/?v=10153231379946729');
  assert.equal(yt('https://www.facebook.com/facebook/videos/10153231379946729/').canonicalUrl, 'https://www.facebook.com/facebook/videos/10153231379946729/');
  assert.equal(yt('https://facebook.com/videos/10153231379946729').id, '10153231379946729');
  for (const u of ['https://fb.watch/abc/', 'https://www.facebook.com/facebook', 'https://www.facebook.com/watch/?v=abc', 'https://www.facebook.com/reel/12']) assert.equal(yt(u).platform, 'other', u);
});

test('lookalike and hostile hosts are never platforms', () => {
  for (const u of [`https://youtube.com.evil.example/watch?v=${YT}`, `https://evilyoutube.com/watch?v=${YT}`, `https://www.youtube.com.example/watch?v=${YT}`, `https://notyoutu.be/${YT}`,
    `https://youtube-nocookie.com/embed/${YT}`, `https://www.tiktok.com.evil.example/@a/video/${TT}`, 'https://instagram.com.evil.example/reel/DEqUnhhzuyt/', 'https://facebook.com.evil.example/reel/1234567890']) {
    const p = yt(u);
    assert.equal(p.platform, 'other', u);
    assert.ok(!p.id);
  }
});

test('refused outright: non-https, credentials, ports, control characters, spaces, over-length, non-strings', () => {
  const bad = [`http://www.youtube.com/watch?v=${YT}`, 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com/x', `https://user@www.youtube.com/watch?v=${YT}`, `https://u:p@www.youtube.com/watch?v=${YT}`,
    `https://www.youtube.com:8443/watch?v=${YT}`, `https://www.youtube.com/watch?v=${YT}\n`, ` https://www.youtube.com/watch?v=${YT}`, `https://www.youtube.com/watch?v=${YT}\u0000`, `https://www.youtube.com/wat ch?v=${YT}`,
    '', 'not a url', '//www.youtube.com/watch?v=x', `https://example.com/${'a'.repeat(2100)}`, null, undefined, 42, {}, ['https://example.com/']];
  for (const u of bad) assert.equal(parseVideoUrl(u), null, String(u).slice(0, 60));
  assert.equal(yt(`https://www.youtube.com:443/watch?v=${YT}`).platform, 'youtube'); // the default port is no port
});

test('other https hosts: host and rebuilt URL, no fragment, no credentials; IP, punycode, unicode and dotless hosts are plain text', () => {
  const o = yt('https://News.Example.org/a/b?x=1#frag');
  assert.deepEqual(o, { platform: 'other', host: 'news.example.org', canonicalUrl: 'https://news.example.org/a/b?x=1', plain: false });
  for (const u of ['https://192.168.0.1/x', 'https://[::1]/x', 'https://xn--e1afmkfd.example/x', 'https://пример.example/x', 'https://localhost/x']) {
    const p = yt(u);
    assert.deepEqual([p.platform, p.plain, p.canonicalUrl], ['other', true, null], u);
  }
});

test('canonicalisation never echoes the input: query, fragment and extra params are dropped', () => {
  const p = yt(`https://www.youtube.com/watch?v=${YT}&feature=x&utm=%3Cscript%3E#evil`);
  assert.equal(p.canonicalUrl, `https://www.youtube.com/watch?v=${YT}`);
  assert.ok(!JSON.stringify(p).includes('script') && !JSON.stringify(p).includes('evil'));
});

test('openableUrl returns only a rebuilt https URL, or null', () => {
  assert.equal(openableUrl(`https://youtu.be/${YT}?si=1`), `https://www.youtube.com/watch?v=${YT}`);
  assert.equal(openableUrl('https://news.example.org/a'), 'https://news.example.org/a');
  for (const u of ['javascript:alert(1)', 'http://news.example.org/', 'https://192.168.0.1/', null, '']) assert.equal(openableUrl(u), null);
});
