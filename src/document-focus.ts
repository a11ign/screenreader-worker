/**
 * Our NVDA in the page, before anything reads it (A11-973). `documentReady` checks the window's title, which Edge's window
 * has whether or not NVDA is in the page: NVDA has been left on an unnamed region of the window at its start, and the
 * capture then read on without a document. So NVDA is asked for its mode; without one it takes its focus again, twice at
 * most. That presses no key and leaves the page as it is (NVDA+F5 is not used: outside a document it reloads the page).
 *
 * A focus inside a web document with no mode is the page's own doing (an application region), and the capture goes on. A
 * backend that cannot say (guidepup) is asked nothing.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { ReadingMode, ScreenReaderSession } from "./screen-reader-session.ts";

const ASKS = 2;

/** What NVDA answered when asked to take its focus again, and the mode the wait for its document ended with. */
export interface FocusAnswer {
  inDocument: boolean;
  source: { role: string | null; states: string[]; name: string | null } | null;
  mode: ReadingMode | null;
}

export interface DocumentFocusControl {
  /** The mode NVDA is in once a loading document has loaded; `null` when its focus is in no document that has one. */
  mode(): Promise<ReadingMode | null>;
  takeAgain(): Promise<FocusAnswer>;
}

type Ended = "had one" | "taken again" | "none, in the page" | "none";

const named = (source: FocusAnswer["source"]) =>
  (source ? `${source.role ?? "an object of no role"} ${JSON.stringify(source.name ?? "")}` : "no object at all");

export async function ensureDocumentFocus(
  { documentFocus }: Pick<ScreenReaderSession, "documentFocus">, diag: Pick<CaptureDiagnostics, "mark">,
  bringToFront: () => Promise<unknown>,
): Promise<void> {
  if (!documentFocus) return;
  const startedAt = Date.now();
  const answers: (FocusAnswer & { waitedMs: number })[] = [];
  let broughtToFront = false;
  let mode = await documentFocus.mode();
  while (mode === null && answers.length < ASKS) {
    if (answers.length > 0) { // the second time, in case the window was what kept NVDA out
      await bringToFront();
      broughtToFront = true;
    }
    const askedAt = Date.now();
    const answer = await documentFocus.takeAgain();
    answers.push({ ...answer, waitedMs: Date.now() - askedAt });
    ({ mode } = answer);
  }
  const last = answers.at(-1);
  const ended: Ended = !last ? "had one" : mode !== null ? "taken again" : last.inDocument ? "none, in the page" : "none";
  diag.mark("documentFocus", { asked: answers.length > 0, answers, broughtToFront, waitedMs: Date.now() - startedAt, ended });
  if (ended === "none") {
    throw captureFault(FAULT.OWN_NVDA_NO_DOCUMENT,
      `NVDA has no document: asked ${ASKS} times for its focus again, it is on ${named(last!.source)}, outside any web document`);
  }
}
