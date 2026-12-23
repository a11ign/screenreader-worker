/**
 * What makes a capture start clean and read a calmed page (A11-667).
 *
 * Two captures of one page disagreed for reasons that belong to the browser, not the page: capture 2 read
 * links as `visited` because capture 1 had opened them, NVDA read a focused control while the page was still
 * scrolling it into view (`off screen`), and animations moved the page between the two reads.
 *
 * Everything here is data or a string the page receives, so a test can run the very text Edge runs.
 */
import { FAULT } from "./capture-faults.ts";
import { describeHolders, type HolderReading, type ProfileEnded } from "./profile-release.ts";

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

type Cleared = { cleared: string[]; missing: string[]; failed: string[] };

/** What `startCleanCapture` needs from the capture path, so a test can watch its order and its refusal. */
export type CleanStartSteps = {
  closeReusable: () => Promise<void>;
  /** End every process of the capture profile and wait for them to go (A11-679). */
  endProfile: () => Promise<ProfileEnded>;
  clear: () => Cleared;
  /** Record a clean exit in the profile, so the launch is not offered a restore (A11-910). */
  recordCleanExit: () => Record<string, unknown>;
  /** Only asked when a store is still locked after the second end. */
  holders: (failed: string[]) => Promise<HolderReading>;
  mark: (event: string, detail: Record<string, unknown>) => void;
  refuse: (failed: string[], holders: string) => Error;
};

/**
 * Get ready to launch a clean browser: close any reused window, END the profile's browser, delete the page-state
 * stores, mark the result, record a clean exit.
 *
 * A store still locked gets exactly one more chance, after the processes are ended again. Then it throws (through
 * `refuse`, naming the holder), so the capture never launches with history.
 */
export async function startCleanCapture(
  { closeReusable, endProfile, clear, recordCleanExit, holders, mark, refuse }: CleanStartSteps) {
  await closeReusable();
  mark("profileProcessesEnded", { ...await endProfile() });
  let result = clear();
  let attempts = 1;
  if (result.failed.length > 0) {
    mark("profileProcessesEnded", { ...await endProfile(), retry: true });
    const again = clear();
    attempts = 2;
    result = {
      cleared: [...result.cleared, ...again.cleared],
      missing: again.missing.filter((name) => !result.cleared.includes(name)),
      failed: again.failed,
    };
  }
  const reading = result.failed.length > 0 ? await holders(result.failed) : null;
  mark("browserStateCleared", { ...result, attempts, holders: reading });
  if (reading) throw refuse(result.failed, describeHolders(reading));
  mark("browserExitState", recordCleanExit());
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
