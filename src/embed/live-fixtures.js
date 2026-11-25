// Live platform links for ?live=1&data=<platform>-<case>. Loaded only with ?live=1 (dynamic import in main.js), so the default fixtures stay offline.
// Titles and creators are research-manifest data written here by hand; nothing is ever fetched from a platform.
// Evidence (Chrome 158 headless, 2026-11-25): youtube-ok plays; youtube-blocked, -removed and -invalid all answer onError 150; tiktok-removed answers 1001;
// tiktok-ok showed a cookie-consent prompt inside the player and sent no onPlayerReady; Instagram and Facebook ids below render "unavailable" pages.
// Re-verify before relying on any id: private and embedding-disabled ids cannot be guaranteed stable.
const yt = (id, extra) => ({ kind: 'embed', url: `https://www.youtube.com/watch?v=${id}`, ...extra });

export const LIVE_VIDEOS = {
  'youtube-ok': yt('jNQXAC9IVRw', { title: 'Me at the zoo', creator: 'jawed', availability: 'ok', sourceId: 's1' }),
  'youtube-blocked': yt('dQw4w9WgXcQ', { title: 'Embedding refused by the owner (observed error 150)', creator: 'Example channel', availability: 'unknown', sourceId: 's1' }),
  'youtube-removed': yt('QH2-TGUlwu4', { title: 'A removed video', creator: 'Unknown', availability: 'unknown', sourceId: 's1' }),
  'youtube-invalid': yt('aaaaaaaaaaa', { title: 'An id that does not exist', creator: 'Unknown', availability: 'unknown', sourceId: 's1' }),
  'youtube-reported': yt('QH2-TGUlwu4', { title: 'Reported removed by the research check', creator: 'Unknown', availability: 'removed', sourceId: 's1' }),
  'tiktok-ok': { kind: 'embed', url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173', title: 'TikTok documentation example', creator: 'scout2015', availability: 'unknown', sourceId: 's1' },
  'tiktok-removed': { kind: 'embed', url: 'https://www.tiktok.com/@a/video/1111111111111111111', title: 'A video that does not exist', creator: 'a', availability: 'unknown', sourceId: 's1' },
  'instagram-ok': { kind: 'embed', url: 'https://www.instagram.com/reel/DEqUnhhzuyt/', title: 'Instagram reel (replace with a reel from the research sources)', creator: 'Unknown', availability: 'unknown', sourceId: 's1' },
  'instagram-unavailable': { kind: 'embed', url: 'https://www.instagram.com/reel/C0000000000/', title: 'A reel that does not exist', creator: 'Unknown', availability: 'unknown', sourceId: 's1' },
  'facebook-ok': { kind: 'embed', url: 'https://www.facebook.com/facebook/videos/10153231379946729/', title: 'Facebook documentation example video', creator: 'Facebook', availability: 'unknown', sourceId: 's1' },
  'facebook-unavailable': { kind: 'embed', url: 'https://www.facebook.com/facebook/videos/123456789012/', title: 'A video that does not exist', creator: 'Unknown', availability: 'unknown', sourceId: 's1' },
  'other-link': { kind: 'embed', url: 'https://news.example.org/articles/home-batteries?ref=jarvis', title: 'Interview about home batteries', creator: 'Example News', availability: 'unknown', sourceId: 's2' },
};
