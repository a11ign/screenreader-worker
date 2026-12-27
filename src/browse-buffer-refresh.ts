/**
 * THE BUFFER REFRESH KEY IS PRESSED ONLY WHERE NVDA CAN TAKE IT (A11-943).
 *
 * NVDA has no script for NVDA+F5 outside a browse-mode document, so the browser gets F5 and RELOADS the page. On 18182, whose
 * Tab walk leaves the keyboard on Edge's own "Search tabs" button, that emptied the document the last probes read. So: ask
 * before the key, and check after it whether the document was replaced, which also covers a screen reader that cannot say
 * its mode (guidepup). Over seams, so it is tested without NVDA or a browser.
 */
import type { ReadingMode } from "./screen-reader-session.ts";

export type RefreshKeySeams<T> = {
  /** `false` only when the document says it does not hold the keyboard. */
  holdsKeyboard: () => Promise<boolean>;
  bringToFront: () => Promise<unknown>;
  /** NVDA's mode, `null` when it has no ready browse or focus document. Absent where the backend cannot say. */
  readingMode?: (() => Promise<ReadingMode | null>) | undefined;
  /** `performance.timeOrigin`, `null` when it cannot be read. */
  documentOrigin: () => Promise<number | null>;
  /** The key itself, and whatever waits for its answer. */
  press: () => Promise<T>;
};

/** `documentReplaced` is `null` when the key was pressed and the document could not be told apart. */
export type RefreshKeyResult<T> =
  | { pressed: false; why: string; documentReplaced: false; answer: null }
  | { pressed: true; why: null; documentReplaced: boolean | null; answer: T };

const NO_DOCUMENT_MODE = "NVDA is in no browse-mode or focus-mode document, so the browser would take the key and reload the page";
const NO_PAGE_KEYBOARD = "the page does not hold the keyboard, so the browser would take the key and reload the page";

/** Why the key must not be pressed, after bringing the page to the front where that could help; `null` when it may. */
async function whyNotPress({ holdsKeyboard, bringToFront, readingMode }: RefreshKeySeams<unknown>): Promise<string | null> {
  if (!(await holdsKeyboard())) await bringToFront();
  if (readingMode && (await readingMode()) === null) {
    await bringToFront();
    // Focus on the browser's own controls has no document either: that is the page not holding the keyboard (A11-1013).
    if ((await readingMode()) === null) return (await holdsKeyboard()) ? NO_DOCUMENT_MODE : NO_PAGE_KEYBOARD;
  }
  return (await holdsKeyboard()) ? null : NO_PAGE_KEYBOARD;
}

/** `refreshBrowseBuffer`'s marks, one per time it is asked. */
const REFRESH_MARKS = ["browseBufferRefreshed", "browseBufferRefreshSkipped", "browseBufferRefreshFailed", "browseBufferFresh"];

/** True when the latest ask was refused because the page held the keyboard and NVDA was in none of its documents (A11-1013). */
export function lastRefreshFoundNoDocument(entries: readonly object[]): boolean {
  const asks = (entries as readonly { event?: string; why?: string | null }[]).filter((entry) => REFRESH_MARKS.includes(String(entry.event)));
  const last = asks.at(-1);
  return last?.why === NO_DOCUMENT_MODE;
}

export async function pressRefreshKey<T>(seams: RefreshKeySeams<T>): Promise<RefreshKeyResult<T>> {
  const why = await whyNotPress(seams);
  if (why) return { pressed: false, why, documentReplaced: false, answer: null };
  const before = await seams.documentOrigin();
  const answer = await seams.press();
  const after = await seams.documentOrigin();
  const documentReplaced = before === null || after === null ? null : before !== after;
  return { pressed: true, why: null, documentReplaced, answer };
}
