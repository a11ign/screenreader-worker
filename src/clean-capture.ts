/**
 * What makes a capture start clean and read a calmed page (A11-667).
 *
 * Two captures of one page disagreed for reasons that belong to the browser, not the page: capture 2 read
 * links as `visited` because capture 1 had opened them, NVDA read a focused control while the page was still
 * scrolling it into view (`off screen`), and animations moved the page between the two reads.
 *
 * Everything here is data or a string the page receives, so a test can run the very text Edge runs.
 */

/**
 * The profile's page-state stores, relative to the profile root, deleted before each capture's Edge starts.
 *
 * `History`, `History-journal` and `Visited Links` are what `:visited` is drawn from. CDP has no method that
 * clears history, so the files go while Edge is closed. `Local State`, `Preferences` and the profile's own
 * existence are NOT here: they are what suppress Edge's first-run surface (see `browser-profile.ts`).
 */
export const PAGE_STATE_STORES: readonly string[] = [
  "Default/History", "Default/History-journal", "Default/Visited Links",
  "Default/Cookies", "Default/Cookies-journal",
  "Default/Network/Cookies", "Default/Network/Cookies-journal",
  "Default/Local Storage", "Default/Session Storage", "Default/IndexedDB", "Default/Service Worker",
  "Default/Cache", "Default/Code Cache",
  "Default/Sessions", "Default/Current Session", "Default/Current Tabs",
  "Default/Last Session", "Default/Last Tabs",
];

/** Launch flags that calm the page from its first paint, with no CDP session to keep alive. */
export const CALM_LAUNCH_ARGS: readonly string[] = ["--force-prefers-reduced-motion", "--disable-smooth-scrolling"];

/** The style element's id: the expression is idempotent because it looks for this before adding one. */
export const CALM_STYLE_ID = "a11y-calm-page";

/**
 * Pause the page's animations and stop its transitions, the same way on every pass.
 *
 * Idempotent: a second run adds no second style element. Returns what it did, including what FAILED, so the capture
 * can mark it and `calmingIncomplete` can refuse an incomplete calming.
 * Timers are deliberately left alone: pausing them would also stop the handlers the probes press.
 */
export const CALM_PAGE_EXPRESSION = `(() => {
  const id = ${JSON.stringify(CALM_STYLE_ID)};
  if (!document.getElementById(id)) {
    const style = document.createElement("style");
    style.id = id;
    style.textContent = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important; scroll-behavior: auto !important; }";
    (document.head || document.documentElement).appendChild(style);
  }
  let animationsPaused = 0;
  let animationsFailed = 0;
  let error = null;
  try {
    for (const animation of document.getAnimations()) {
      try { animation.pause(); animationsPaused += 1; } catch (failure) { animationsFailed += 1; }
    }
  } catch (failure) { error = String(failure && failure.message || failure); }
  return { animationsPaused, animationsFailed, error, styleApplied: document.getElementById(id) !== null };
})()`;

/** How long the scroll position and the focused element's box must hold still, and the longest wait. */
export const SCROLL_STABLE_MS = 100;
export const SCROLL_MAX_MS = 1_000;

/**
 * Resolve once the scroll position and the focused element's box have not changed for `SCROLL_STABLE_MS`,
 * or at `SCROLL_MAX_MS`. Sampled once per animation frame in ONE awaited page-side promise, so there is no
 * CDP round trip per sample. A timer backs the frame loop: a window that is not painting never fires a frame.
 */
export const SCROLL_SETTLE_EXPRESSION = `new Promise((resolve) => {
  const start = performance.now();
  let finished = false;
  const finish = (timedOut) => {
    if (finished) return;
    finished = true;
    resolve({ settledMs: Math.round(performance.now() - start), timedOut });
  };
  const read = () => {
    const el = document.activeElement;
    const box = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return [window.scrollX, window.scrollY, box && box.top, box && box.left].join(",");
  };
  let last = read();
  let since = start;
  const tick = () => {
    if (finished) return;
    const now = performance.now();
    const current = read();
    if (current !== last) { last = current; since = now; }
    if (now - since >= ${SCROLL_STABLE_MS}) return finish(false);
    if (now - start >= ${SCROLL_MAX_MS}) return finish(true);
    requestAnimationFrame(tick);
  };
  setTimeout(() => finish(true), ${SCROLL_MAX_MS} + 50);
  requestAnimationFrame(tick);
})`;

/** What the Tab walk counts about its scroll waits, for the `focusOrder` mark. */
export type ScrollSettleTally = { waits: number; timedOut: number; maxMs: number };

export const newScrollSettleTally = (): ScrollSettleTally => ({ waits: 0, timedOut: 0, maxMs: 0 });

/** Fold one wait into the tally. A wait that gave no answer (`null`) is counted as a wait, not as settled. */
export function recordScrollSettle(tally: ScrollSettleTally, read: { settledMs: number; timedOut: boolean } | null) {
  tally.waits += 1;
  if (!read) { tally.timedOut += 1; return; }
  if (read.timedOut) tally.timedOut += 1;
  tally.maxMs = Math.max(tally.maxMs, read.settledMs);
}

/** A store Edge still holds open while it exits cannot be deleted yet: try again this often, this many times. */
export const CLEAR_RETRY_MS = 500;
export const CLEAR_RETRIES = 6;

type Cleared = { cleared: string[]; missing: string[]; failed: string[] };

/**
 * Clear the page-state stores, retrying the ones that could not be removed (Edge may still be exiting, since an
 * unowned browser's `taskkill` is not awaited). Bounded; the last result is returned, with `attempts`.
 */
export async function clearPageStateWithRetry(
  clear: () => Cleared, wait: (ms: number) => Promise<unknown>,
): Promise<Cleared & { attempts: number }> {
  let result = clear();
  let attempts = 1;
  while (result.failed.length > 0 && attempts <= CLEAR_RETRIES) {
    await wait(CLEAR_RETRY_MS);
    const again = clear();
    result = { cleared: [...result.cleared, ...again.cleared], missing: again.missing, failed: again.failed };
    attempts += 1;
  }
  return { ...result, attempts };
}

/** What `startCleanCapture` needs from the capture path, so a test can watch its order and its refusal. */
export type CleanStartSteps = {
  closeReusable: () => Promise<void>;
  clear: () => Promise<Cleared & { attempts: number }>;
  mark: (event: string, detail: Record<string, unknown>) => void;
  refuse: (failed: string[]) => Error;
};

/**
 * Get ready to launch a clean browser: close any reused window, delete the page-state stores, mark the result.
 * Throws (through `refuse`) when a store could not be deleted, so the capture never launches with history.
 */
export async function startCleanCapture({ closeReusable, clear, mark, refuse }: CleanStartSteps) {
  await closeReusable();
  const result = await clear();
  mark("browserStateCleared", result);
  if (result.failed.length > 0) throw refuse(result.failed);
}

/** What `calmPage` read back; `null` fields mean the page could not be asked. */
export type CalmRead = { animationsPaused: number | null; animationsFailed?: number | null; error?: string | null; styleApplied: boolean | null };

/** The reason calming did not complete, or `null` when the style is in and every animation was paused. */
export function calmingIncomplete(read: CalmRead): string | null {
  if (read.styleApplied !== true) return "the calming style could not be applied to the page";
  if (read.error) return `the page's animations could not be listed: ${read.error}`;
  if ((read.animationsFailed ?? 0) > 0) return `${read.animationsFailed} animation(s) would not pause`;
  if (read.animationsPaused === null) return "the page did not answer the calming step";
  return null;
}
