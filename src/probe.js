// Check instrument, active only with ?check=. Classic script, loaded before the app: it COUNTS timer and
// animation-frame calls so the self-check can prove "no interval, no timer left after close". It schedules nothing.
(function probe() {
  if (!/[?&]check=/.test(globalThis.location.search)) return;
  const p = { intervals: 0, frames: 0, set: 0, live: new Set() };
  globalThis.__probe = p;
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const every = globalThis.setInterval;
  const raf = globalThis.requestAnimationFrame;
  globalThis.setTimeout = function wrapSet(fn, ms, ...rest) {
    const id = set.call(globalThis, function fire(...a) { p.live.delete(id); return typeof fn === 'function' ? fn.apply(this, a) : undefined; }, ms, ...rest);
    p.live.add(id); p.set += 1;
    return id;
  };
  globalThis.clearTimeout = function wrapClear(id) { p.live.delete(id); return clear.call(globalThis, id); };
  globalThis.setInterval = function wrapEvery(...a) { p.intervals += 1; return every.apply(globalThis, a); };
  globalThis.requestAnimationFrame = function wrapFrame(fn) { p.frames += 1; return raf.call(globalThis, fn); };
}());
