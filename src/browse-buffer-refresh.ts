/**
 * THE BUFFER REFRESH KEY IS PRESSED ONLY WHERE NVDA CAN TAKE IT (A11-943).
 *
 * NVDA has no script for NVDA+F5 outside a browse-mode document, so the browser gets F5 and RELOADS the page. On 18182, whose
 * Tab walk leaves the keyboard on Edge's own "Search tabs" button, that emptied the document the last probes read. So: ask
 * before the key, and check after it whether the document was replaced, which also covers a screen reader that cannot say
 * its mode (guidepup). Over seams, so it is tested without NVDA or a browser.
 */
import { faultCode } from "./capture-faults.ts";
import { BUFFER_READY_BUDGET_MS } from "./capture-pure.ts";
import { errorText } from "./error-text.ts";
import type { ReadingMode } from "./screen-reader-session.ts";

/**
 * NVDA's OWN signals for "the virtual buffer is still building" and "it finished".
 *
 * Read out of NVDA's source rather than inferred from behaviour (`source/virtualBuffers/__init__.py`):
 *
 *   def _loadProgress(self):
 *     # Translators: Reported while loading a document.
 *     ui.message(_("Loading document..."))
 *
 *   def _get_isReady(self):
 *     return bool(self.VBufHandle and not self.isLoading)
 *
 * and in `_loadBufferDone`, `ui.message(_("Refreshed"))` followed by `event_treeInterceptor_gainFocus()`.
 *
 * Two facts that change what a capture should do. The buffer is filled by a **daemon thread with no timeout**,
 * so on a large DOM `isLoading` simply stays true for as long as it takes — and NVDA says so out loud after one
 * second. A blank title during that window is not a broken page, it is "we asked too early", and this project's
 * own first rule is that those must never be the same observation. Reactivating Edge in that window, which is
 * what the code did, cannot help: the browser is fine and NVDA is busy.
 *
 * **These strings are translated.** The guests run English NVDA, so matching them is sound here and stated as a
 * limitation rather than pretended away; a non-English guest falls back to the budget, which is why the budget
 * still exists.
 */
export const NVDA_LOADING_RE = /loading document/i;
export const NVDA_REFRESHED_RE = /\brefreshed\b/i;

/** How long NVDA+F5 waits for the first phrase of its answer. NVDA says "Loading document..." after one second. */
export const REFRESH_ANSWER_MS = 3_000;
/** One wait for the end of a load that was announced. */
export const LOAD_LISTEN_MS = 5_000;

/**
 * guidepup logs what is heard DURING one of its actions, and by default only the first phrase within 500 ms. A refresh
 * logs every phrase instead: an answer behind a live region, or a slow one, is still heard.
 */
export const hearingFor = (ms: number) => ({ capture: true, captureOptions: { initialTimeout: ms } });

export type RefreshAnswerSeams = {
  /** NVDA+F5, hearing its answer. */
  refresh: () => Promise<unknown>;
  /** Press nothing and log what is said meanwhile. */
  listen: () => Promise<unknown>;
  spokenLog: () => Promise<string[]>;
  now: () => number;
};

/** Was "Refreshed" in the speech that is new since NVDA+F5? A load NVDA announced is listened to until its end. */
export async function heardRefreshed(seams: RefreshAnswerSeams): Promise<boolean> {
  const before = (await seams.spokenLog()).length;
  const startedAt = seams.now();
  await seams.refresh();
  for (;;) {
    const heard = (await seams.spokenLog()).slice(before).join(" | ");
    if (NVDA_REFRESHED_RE.test(heard)) return true;
    if (!NVDA_LOADING_RE.test(heard) || seams.now() - startedAt >= BUFFER_READY_BUDGET_MS) return false;
    await seams.listen();
  }
}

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

/** An ask that failed found no mode, and says why. A fault is the capture's own. */
async function askMode(readingMode: () => Promise<ReadingMode | null>): Promise<{ mode: ReadingMode | null; failed?: string }> {
  try {
    return { mode: await readingMode() };
  } catch (error) {
    if (faultCode(error)) throw error;
    return { mode: null, failed: errorText(error) };
  }
}

/** Why the key must not be pressed, after bringing the page to the front where that could help; `null` when it may. */
async function whyNotPress({ holdsKeyboard, bringToFront, readingMode }: RefreshKeySeams<unknown>): Promise<string | null> {
  if (!(await holdsKeyboard())) await bringToFront();
  if (readingMode && (await askMode(readingMode)).mode === null) {
    await bringToFront();
    const { mode, failed } = await askMode(readingMode);
    if (failed) return failed;
    // Focus on the browser's own controls has no document either: that is the page not holding the keyboard (A11-1013).
    if (mode === null) return (await holdsKeyboard()) ? NO_DOCUMENT_MODE : NO_PAGE_KEYBOARD;
  }
  return (await holdsKeyboard()) ? null : NO_PAGE_KEYBOARD;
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
