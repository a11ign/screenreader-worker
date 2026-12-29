/**
 * What makes a capture start clean and read a calmed page (A11-667).
 *
 * A new profile per capture holds no history (A11-1046); what is left here is the page's calming.
 *
 * Two captures of one page disagreed for reasons that belong to the browser, not the page: capture 2 read
 * links as `visited` because capture 1 had opened them, NVDA read a focused control while the page was still
 * scrolling it into view (`off screen`), and animations moved the page between the two reads.
 *
 * Everything here is data or a string the page receives, so a test can run the very text Edge runs.
 */
import { FAULT } from "./capture-faults.ts";
import { PAGE_FOCUS_FUNCTION, type PageFocus } from "./focus-place.ts";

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
 *
 * It also answers `place`: where the focused element is once it has settled or been given up on, and which ancestors are
 * scrolled (A11-1124). For both readers, and read after the wait has ended: it changes no key and no wait.
 */
export const SCROLL_SETTLE_EXPRESSION = `new Promise((resolve) => {
  const start = performance.now();
  let finished = false;
  ${PAGE_FOCUS_FUNCTION}
  const finish = (timedOut) => {
    if (finished) return;
    finished = true;
    const settledMs = Math.round(performance.now() - start);
    let place = null;
    try { place = a11ignPageFocus(); } catch (error) { /* a place that cannot be read must not lose the wait */ }
    resolve({ settledMs, timedOut, place });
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

/** What one scroll wait answered; `place` is `null` when the page could not say. */
export type ScrollSettleRead = { settledMs: number; timedOut: boolean; place?: PageFocus | null };

/** What the Tab walk counts about its scroll waits, for the `focusOrder` mark. `places` is one a wait, in order. */
export type ScrollSettleTally = { waits: number; timedOut: number; maxMs: number; places: (PageFocus | null)[] };

export const newScrollSettleTally = (): ScrollSettleTally => ({ waits: 0, timedOut: 0, maxMs: 0, places: [] });

/** Fold one wait into the tally. A wait that gave no answer (`null`) is counted as a wait, not as settled. */
export function recordScrollSettle(tally: ScrollSettleTally, read: ScrollSettleRead | null) {
  tally.waits += 1;
  tally.places.push(read?.place ?? null);
  if (!read) { tally.timedOut += 1; return; }
  if (read.timedOut) tally.timedOut += 1;
  tally.maxMs = Math.max(tally.maxMs, read.settledMs);
}

/** What the pre-read checks (landed, served, settled, calmed, viewport) hand to `endAfterPreReadFailure`. */
export type PreReadFailureSteps = {
  authenticated: boolean;
  abandonAuthenticated: () => Promise<void>;
  /** The whole profile's browser, ended and waited for. */
  endProfile: (why: string) => Promise<void>;
  stopBrowser: () => Promise<void>;
};

/**
 * A capture failed before it read anything. Its browser must not outlive it, so one stuck browser does not fail the
 * captures after it (A11-679). On a wrong page the browser on screen may not be the one this capture launched (a
 * launch onto a running profile hands the URL to the old instance), so the whole profile is ended.
 */
export async function endAfterPreReadFailure(error: unknown, steps: PreReadFailureSteps) {
  const wrongPage = (error as { code?: unknown } | null)?.code === FAULT.WRONG_PAGE;
  if (steps.authenticated) await steps.abandonAuthenticated(); else await steps.stopBrowser();
  if (wrongPage) await steps.endProfile("wrong page");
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
