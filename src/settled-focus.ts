/**
 * A FOCUS READ THAT LETS THE PAGE REACT FIRST (A11-913).
 *
 * A quick-navigation key scrolls the page. A page may answer the scroll by focusing a field, from its `scroll` listener,
 * a frame or more after the key, and with `scroll-behavior: smooth` only when the scroll REACHES its target, hundreds of
 * milliseconds later. A read made before that says `clear`, and the next key is typed into the field. So when the scroll
 * position is not the one seen at the last read, the read waits for the scroll to be at rest, then two frames more.
 */
import { FOCUS_DESCRIPTOR_EXPRESSION, type FocusDescriptor } from "./browse-mode-guard.ts";
import { withRealTimers } from "./held-timers.ts";

/**
 * The wait ends here when the scroll does not come to rest, or the page's frames do not run (a hidden or frozen page).
 * A smooth scroll of 2677 px was measured at 842 ms on the page that showed the fault.
 */
export const SETTLE_CEILING_MS = 1_500;

/** The scroll is at rest when its position held for this many frames in a row: an easing scroll repeats a position. */
const REST_FRAMES = 6;

/** `waitedMs` is what the read waited for the page, 0 when it read at once. */
export type SettledRead = { scroll: string; focus: FocusDescriptor; waitedMs: number };

/** `previous` is the `scroll` of the last read, `null` when there was none; `always` waits whatever the page did. */
export type ReadSettledFocus = (previous: string | null, always: boolean) => Promise<SettledRead | null>;

/** One evaluation, so the page cannot move between the scroll read and the focus read without being seen. Await it. */
export const settledFocusExpression = (previous: string | null, always: boolean) => withRealTimers(`(async () => {
  const at = () => window.scrollX + "," + window.scrollY;
  const previous = ${JSON.stringify(previous)};
  let waitedMs = 0;
  if (${always} || previous === null || at() !== previous) {
    const startedAt = performance.now();
    await new Promise((resolve) => {
      let done = false;
      const end = () => { done = true; clearTimeout(ceiling); resolve(); };
      const ceiling = setTimeout(end, ${SETTLE_CEILING_MS});
      let last = at();
      let still = 0;
      const untilAtRest = () => {
        if (done) return;
        still = at() === last ? still + 1 : 0;
        last = at();
        if (still < ${REST_FRAMES}) return requestAnimationFrame(untilAtRest);
        requestAnimationFrame(() => requestAnimationFrame(end));
      };
      requestAnimationFrame(untilAtRest);
    });
    waitedMs = Math.round(performance.now() - startedAt);
  }
  return { scroll: at(), focus: ${FOCUS_DESCRIPTOR_EXPRESSION}, waitedMs };
})()`);
