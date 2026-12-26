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
import { errorText } from "./error-text.ts";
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

type Answered = FocusAnswer & { waitedMs: number };

const named = (source: FocusAnswer["source"]) =>
  (source ? `${source.role ?? "an object of no role"} ${JSON.stringify(source.name ?? "")}` : "no object at all");

export async function ensureDocumentFocus(
  { documentFocus }: Pick<ScreenReaderSession, "documentFocus">, diag: Pick<CaptureDiagnostics, "mark">,
  bringToFront: () => Promise<{ ok: boolean }>,
  /** What the page and the desktop look like, asked only when the capture is about to fail for want of a document. */
  lookAround: () => Promise<Record<string, unknown>>,
): Promise<void> {
  if (!documentFocus) return;
  const startedAt = Date.now();
  const found = await documentFocus.mode();
  const { answers, broughtToFront } = found === null ? await askForTheDocument(documentFocus, bringToFront) : { answers: [], broughtToFront: null };
  const last = answers.at(-1);
  const ended = howItEnded(last);
  diag.mark("documentFocus", { asked: answers.length > 0, answers, broughtToFront, waitedMs: Date.now() - startedAt, ended });
  if (ended === "none") {
    await markNoDocument(diag, lookAround);
    throw captureFault(FAULT.OWN_NVDA_NO_DOCUMENT,
      `NVDA has no document: asked ${ASKS} times for its focus again, it is on ${named(last!.source)}, outside any web document`);
  }
}

/** A browser that no longer answers would otherwise hold the fault back for a minute and more. */
const PAGE_LOOK_MS = 5_000;

type ProcessRead = { ok: true; processes: { type: string; mb: number }[] } | { ok: false; reason: string };

/** How many processes the browser has and which is largest. A list that could not be read is not a count of none. */
function countProcesses(read: ProcessRead) {
  if (!read.ok) return read;
  const [largest] = [...read.processes].sort((a, b) => b.mb - a.mb);
  return { ok: true, count: read.processes.length, largestType: largest?.type ?? null, largestMb: largest?.mb ?? 0 };
}

export type Look = {
  askPage: () => Promise<unknown>;
  readWindows: () => Promise<unknown>;
  readProcesses: () => Promise<ProcessRead>;
};

/** The page, the desktop and the browser's processes, each on its own: a page that cannot be asked loses neither of the others. */
export async function lookAtPageAndDesktop({ askPage, readWindows, readProcesses }: Look, pageMs = PAGE_LOOK_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<unknown>((resolve) => { timer = setTimeout(resolve, pageMs, { error: `no answer in ${pageMs} ms` }); });
  try {
    const [page, windows, read] = await Promise.all([Promise.race([askPage(), silent]), readWindows(), readProcesses()]);
    return { page, windows, processes: countProcesses(read) };
  } finally {
    clearTimeout(timer);
  }
}

/** A look that fails is recorded as that, and the capture still fails for the document. */
async function markNoDocument(diag: Pick<CaptureDiagnostics, "mark">, lookAround: () => Promise<Record<string, unknown>>) {
  try {
    diag.mark("noDocument", await lookAround());
  } catch (error) {
    diag.mark("noDocument", { error: errorText(error) });
  }
}

/** Up to `ASKS` questions, until one puts NVDA in a mode; the page is brought to the front before each after the first. */
async function askForTheDocument(documentFocus: DocumentFocusControl, bringToFront: () => Promise<{ ok: boolean }>) {
  const answers: Answered[] = [];
  let broughtToFront: boolean | null = null; // `null`: not tried
  while (answers.length < ASKS && !answers.at(-1)?.mode) {
    // In case the window was what kept NVDA out.
    if (answers.length > 0) broughtToFront = (await bringToFront()).ok;
    const askedAt = Date.now();
    const answer = await documentFocus.takeAgain();
    answers.push({ ...answer, waitedMs: Date.now() - askedAt });
  }
  return { answers, broughtToFront };
}

/** `last` is the last answer, absent when nothing was asked. */
function howItEnded(last: Answered | undefined): Ended {
  if (!last) return "had one";
  if (last.mode) return "taken again";
  return last.inDocument ? "none, in the page" : "none";
}
