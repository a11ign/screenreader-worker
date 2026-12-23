/**
 * A FOCUS READ THAT LETS THE PAGE REACT FIRST (A11-913).
 *
 * A quick-navigation key scrolls the page. A page may answer the scroll by focusing a field, from its `scroll` listener,
 * a frame or more after the key. A read made at once says `clear`, and the next key is typed into the field. So when the
 * scroll position is not the one seen at the last read, the read waits for two animation frames first.
 */
import { FOCUS_DESCRIPTOR_EXPRESSION, type FocusDescriptor } from "./browse-mode-guard.ts";

/** The wait ends here when the page's frames do not run (a hidden or frozen page). */
export const SETTLE_CEILING_MS = 150;

export type SettledRead = { scroll: string; focus: FocusDescriptor };

/** `previous` is the `scroll` of the last read, `null` when there was none; `always` waits whatever the page did. */
export type ReadSettledFocus = (previous: string | null, always: boolean) => Promise<SettledRead | null>;

/** One evaluation, so the page cannot move between the scroll read and the focus read without being seen. Await it. */
export const settledFocusExpression = (previous: string | null, always: boolean) => `(async () => {
  const at = () => window.scrollX + "," + window.scrollY;
  const previous = ${JSON.stringify(previous)};
  if (${always} || previous === null || at() !== previous) {
    await new Promise((resolve) => {
      const ceiling = setTimeout(resolve, ${SETTLE_CEILING_MS});
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(ceiling); resolve(); }));
    });
  }
  return { scroll: at(), focus: ${FOCUS_DESCRIPTOR_EXPRESSION} };
})()`;
