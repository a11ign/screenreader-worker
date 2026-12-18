/**
 * The runaway-interval rule (A11-700).
 *
 * Dev page 18115 (businessinsider.com) ran `_ = () => { if (!ready) return void setInterval(_, 1e3); ... }`: while its
 * tracking never became ready (a frozen copy blocks every outside request), each tick of every live interval
 * armed ANOTHER interval of the same function, so the live intervals doubled every second. Within 30 s there were
 * thousands, the renderer grew about 90 MB/s with a flat JS heap and DOM, and the watchdog ended it at 2048 MB.
 * The page also grew with scripts only, with no input, so it was never the walk or the images.
 *
 * The rule is keyed on the mechanism, never on a URL: at most `MAX_LIVE_INTERVALS_PER_CALLBACK` intervals of the
 * same callback function at once. A further `setInterval` of that function is not scheduled, and returns an id that
 * `clearInterval` accepts. A page that arms one interval per callback, or a few, is untouched. The source is a
 * string because it runs in the page, as part of the prelude, and in `node:vm` for a test.
 */

/** Far above any page that arms a callback on purpose (a handful), far below the thousands a leak reaches. */
export const MAX_LIVE_INTERVALS_PER_CALLBACK = 8;

export function runawayIntervalRuleSource(): string {
  return `(() => {
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  if (typeof realSet !== "function" || typeof realClear !== "function") return;
  const live = new Map();      // callback -> live interval count
  const owner = new Map();     // interval id -> callback
  let refused = 0;
  globalThis.setInterval = function (handler, delay, ...rest) {
    if (typeof handler !== "function") return realSet.call(this, handler, delay, ...rest);
    const count = live.get(handler) || 0;
    if (count >= ${MAX_LIVE_INTERVALS_PER_CALLBACK}) return -(++refused); // never a real id: those are positive
    const id = realSet.call(this, handler, delay, ...rest);
    live.set(handler, count + 1);
    owner.set(id, handler);
    return id;
  };
  // clearTimeout stops an interval too (one id space), and both coerce the id like the real ones do.
  const release = (id) => {
    const key = Number(id);
    const handler = owner.get(key);
    if (handler === undefined) return;
    owner.delete(key);
    const count = (live.get(handler) || 1) - 1;
    if (count > 0) live.set(handler, count); else live.delete(handler);
  };
  const wrapClear = (real) => function (id) { release(id); return real.call(this, id); };
  globalThis.clearInterval = wrapClear(realClear);
  if (typeof globalThis.clearTimeout === "function") globalThis.clearTimeout = wrapClear(globalThis.clearTimeout);
})();`;
}
