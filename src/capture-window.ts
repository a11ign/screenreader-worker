/**
 * THE CAPTURE WINDOW HAS ITS LAST SIZE BEFORE THE PAGE IS OPENED (A11-1262).
 *
 * Two things gave a page several sizes: the window was maximised after the load, and the move off `about:blank` took
 * away the browser UI that a new tab shows. So, over DevTools, before any request for the page: maximise the window,
 * leave the new tab for a page of the browser's own, and wait until that page has had no `resize` for a while.
 * See docs/window-size-a11-1262.md.
 */
import type { Comparison, Diag, Mark, OpenSizingWindow, RestedSize, Sized, SizingWindow } from "./capture-window.types.ts";
import { openSizingWindow, REST_LIMIT_MS } from "./capture-window-devtools.ts";
import { errorText } from "./error-text.ts";

const SIZE_KEYS = ["innerWidth", "innerHeight", "devicePixelRatio"] as const;

/**
 * Give the capture's window its last size, and mark `windowSized`. Safe to call twice: a window that is already
 * maximised and that an earlier call saw come to rest is only read. One it did not is sized again, so that a
 * failure of a start made ahead, whose log no record keeps, cannot read as `ok` here. Never throws: a window that
 * cannot be sized is captured as it is, and the record says so.
 *
 * @param diag where the mark goes
 * @param open how the browser's first window is reached
 */
export async function sizeCaptureWindow(diag: Diag, open: OpenSizingWindow = openSizingWindow): Promise<void> {
  const startedAt = Date.now();
  const sized = await sizeOrSayWhy(open);
  diag.mark("windowSized", { ...sized, tookMs: Date.now() - startedAt });
}

async function sizeOrSayWhy(open: OpenSizingWindow): Promise<Sized> {
  try {
    return await sizeAndClose(await open());
  } catch (error) {
    return { ok: false, why: errorText(error) };
  }
}

async function sizeAndClose(target: SizingWindow): Promise<Sized> {
  try {
    return await (await isSized(target) ? readSized(target) : size(target));
  } finally {
    target.close();
  }
}

async function isSized(target: SizingWindow): Promise<boolean> {
  return await target.isAtRest() && await target.state() === "maximized";
}

async function readSized(target: SizingWindow): Promise<Sized> {
  const read = await target.size();
  return { ok: true, ...read, windowState: "maximized", limitReached: false, already: true };
}

async function size(target: SizingWindow): Promise<Sized> {
  const maximised = await maximise(target);
  await target.hold();
  const rested = await target.rest();
  const why = shortcoming(maximised.windowState, rested);
  if (why === null) await target.noteAtRest();
  return { ok: why === null, ...rested, ...maximised, already: false, ...(why !== null && { why }) };
}

async function maximise(target: SizingWindow) {
  const beforeMaximising = await target.size();
  await target.maximize();
  const windowState = await target.state();
  return { beforeMaximising, windowState, afterMaximising: await target.size() };
}

/**
 * What keeps a sized window from being `ok`, or null.
 *
 * @param state the window state read back
 * @param rested how the wait for rest ended
 */
function shortcoming(state: string, rested: RestedSize): string | null {
  if (state !== "maximized") return `the window is ${state}, not maximized`;
  return rested.limitReached ? `the window had not come to rest after ${REST_LIMIT_MS} ms` : null;
}

/**
 * The last mark of that name in this attempt. A retried capture writes into the same list, after `browserSelected`.
 *
 * @param entries the capture's diagnostics
 * @param event the mark's name
 */
export function lastOfAttempt(entries: readonly Mark[], event: string): Mark | undefined {
  let found: Mark | undefined;
  for (const mark of entries) {
    if (mark.event === "browserSelected") found = undefined;
    else if (mark.event === event) found = mark;
  }
  return found;
}

/**
 * Mark `viewportChanged` when the two readings differ, and say whether they are the same.
 *
 * @param diag where the mark goes
 * @param comparison the two readings, and between what they were taken
 */
export function markViewportChange(diag: Diag, comparison: Comparison): boolean | null {
  const { between, from, to } = comparison;
  const same = sameViewport(from, to);
  if (same === false) diag.mark("viewportChanged", { between, from: sizeOf(from), to: sizeOf(to) });
  return same;
}

/**
 * Do two readings give one size? null when either failed. A value only one of them holds is not compared.
 *
 * @param from the earlier reading
 * @param to the later reading
 */
export function sameViewport(from: Mark | undefined, to: Mark | undefined): boolean | null {
  if (!isRead(from) || !isRead(to)) return null;
  return SIZE_KEYS.every((key) => typeof from?.[key] !== "number" || typeof to?.[key] !== "number" || from[key] === to[key]);
}

function isRead(mark: Mark | undefined) {
  return typeof mark?.innerWidth === "number" && typeof mark.innerHeight === "number";
}

function sizeOf(mark: Mark | undefined) {
  return Object.fromEntries(SIZE_KEYS.flatMap((key) => (typeof mark?.[key] === "number" ? [[key, mark[key]]] : [])));
}
