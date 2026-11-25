// Pure state machine for one platform video panel. No DOM, no timers: the host schedules the timeout and feeds `timeout` back in.
// idle -> loading -> ready | loaded | error ; ready -> playing <-> paused -> ended ; anything -> idle on stop.
// Invariants: nothing is "ready" or "playing" before the platform's own signal; Instagram and Facebook (no signal) never leave loaded.
export const SIGNALLING = ['youtube', 'tiktok']; // platforms whose player reports ready, state and errors
export const TIMEOUT_MS = { youtube: 12000, tiktok: 12000, instagram: 15000, facebook: 15000 };

export const ERROR_TEXT = {
  'embed-disabled': 'Removed, private, or embedding is turned off for this video',
  'private-or-removed': 'Removed, private, or not available for embedding',
  referrer: 'The player did not get a referrer (error 153)',
  invalid: 'The player rejected the video id',
  player: 'The player reported a playback error',
  server: 'The platform server reported an error',
  timeout: 'The player did not answer in time; it may be waiting for a consent prompt',
  reported: 'Reported unavailable by the research check',
  'too-small': 'The window is too small for the player; enlarge the window or open the original',
  unknown: 'The player reported an unknown error',
};

const IDLE = { status: 'idle', kind: '', requested: false };

/** The first state. A manifest availability other than ok/unknown skips loading and shows the fallback at once. */
export function init(platform, availability = 'unknown') {
  return { platform, ...IDLE, ...(['removed', 'private', 'restricted'].includes(availability) ? { status: 'error', kind: 'reported' } : {}) };
}

const to = (st, status, extra = {}) => ({ ...st, status, requested: false, kind: '', ...extra });
const live = (st) => ['loading', 'ready', 'playing', 'paused', 'ended'].includes(st.status);

/** step(state, event) -> state. Unknown or impossible events return the same object. */
export function step(st, ev) {
  switch (ev.type) {
    case 'load': return st.status === 'idle' ? to(st, 'loading') : st;
    case 'stop': return st.status === 'error' && st.kind === 'reported' ? st : to(st, 'idle');
    case 'loaded': return st.status === 'loading' && !SIGNALLING.includes(st.platform) ? to(st, 'loaded') : st;
    case 'ready': return st.status === 'loading' && SIGNALLING.includes(st.platform) ? to(st, 'ready') : st;
    case 'error': return live(st) ? to(st, 'error', { kind: ev.kind || 'unknown' }) : st;
    case 'too-small': return st.status === 'loading' ? to(st, 'error', { kind: 'too-small' }) : st;
    case 'timeout': return st.status === 'loading' ? to(st, 'error', { kind: 'timeout' }) : st;
    case 'autoplay-blocked': return st.status === 'ready' ? to(st, 'ready') : st;
    case 'play-request': return st.status === 'ready' || st.status === 'paused' || st.status === 'ended' ? { ...st, requested: true } : st;
    case 'player-state': return playerState(st, ev.value);
    default: return st;
  }
}

function playerState(st, value) {
  if (!SIGNALLING.includes(st.platform) || !['ready', 'playing', 'paused', 'ended'].includes(st.status)) return st;
  const next = { playing: 'playing', paused: 'paused', ended: 'ended' }[value];
  return next && next !== st.status ? to(st, next) : st;
}

/** The status line shown beside the player (never over it). It only says what the platform has actually told us. */
export function statusText(st, label) {
  const name = label.toUpperCase();
  switch (st.status) {
    case 'idle': return `NOT LOADED · NOTHING REQUESTED FROM ${name} YET`;
    case 'loading': return `CONNECTING TO ${name}...`;
    case 'ready': return st.requested ? 'PLAYER READY · STARTING' : 'PLAYER READY';
    case 'playing': return 'PLAYING';
    case 'paused': return 'PAUSED';
    case 'ended': return 'ENDED';
    case 'loaded': return 'PLAYER LOADED · PLAYBACK NOT CONFIRMED';
    default: return 'CANNOT BE PLAYED HERE · OPEN ORIGINAL';
  }
}
