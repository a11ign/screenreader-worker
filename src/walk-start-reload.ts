/**
 * The Tab walk starts from the page as it loaded when the probes before it changed it (A11-762).
 *
 * Fleet job fj-20261220T065659Z-1064f6: 18139/home.html was captured twice on 1920x1080 boxes with the same probe order. Both
 * sweeps saw the same booking form, and the walk of pass 2 began with 217 tabbable elements against pass 1's 278, so it skipped
 * the form's 16 stops. Nothing in the walk ended early (`tabbableAfter: 0`); the page it was handed differed.
 *
 * The census at load (`tabbableAtLoad`, marked once the page has settled) and the count at the walk's start are the same
 * counter. When they differ, a probe changed the page, so the page is loaded again and calmed before the walk. When they match,
 * nothing is done: a reload on every capture would add a load to captures that are already alike.
 *
 * The press step (A11-808) runs the same sequence before it presses, and `force`s it after a probe that can change the
 * page without changing the count.
 *
 * A frozen-page capture (A11-697) prepares the page after it settles, and a feed loads more in that scroll pass (18135: 10 results
 * become 20). The reload prepares the page the same way (A11-782), in the order the first load used: settle, prepare, calm.
 *
 * A reload succeeds only with content that stands still (A11-943): where the load had tab stops, the count must be above 0
 * and equal in two reads `IDLE_QUIET_MS` apart within `IDLE_MAX_MS`. Equal to the load's count is not asked: healthy reloads
 * of 18182 hold 289 or 290 against 311.
 *
 * The reveal walk (A11-1013) runs the same sequence, forced, where its buffer refresh found NVDA in no document: an earlier
 * walk had filled 18128's live region ("5 suggestions available"), which a Tab onto the same box does not add again.
 */
import { lastRefreshFoundNoDocument } from "./browse-buffer-refresh.ts";
import { lastMark, type CaptureDiagnostics } from "./capture-pure.ts";
import { IDLE_MAX_MS, IDLE_QUIET_MS } from "./frozen-page.ts";

/** What the capture read of the page right after it settled and was calmed: how many tab stops, at which URL. */
export type TabbableAtLoad = { count: number | null; url: string | null };

/** The `walkStartReload` record: written on every walk, so "did not need one" and "never checked" are different records. */
export type WalkStartReload = {
  atLoad: number | null;
  atWalk: number | null;
  afterReload: number | null;
  reloaded: boolean;
  /** Why the reload did not happen or did not finish. `null` when it was not needed or it worked. */
  error: string | null;
  /** Present when the reloaded page still held no tab stop at the limit, where the load had some: it is not the page. */
  stayedEmpty?: true;
};

/** Everything the reload touches outside this file, so a test can script it. */
export type WalkStartReloadSeams = {
  tabbableCount: () => Promise<number | null>;
  currentPageUrl: () => Promise<string | null>;
  navigate: (url: string) => Promise<unknown>;
  settle: () => Promise<unknown>;
  /** The frozen guard's preparation (network idle, a scroll pass, idle), so the page is as the load left it; a no-op without a guard. */
  prepare: () => Promise<unknown>;
  calm: () => Promise<{ error?: string | null }>;
  installFocusListener: () => Promise<{ installed: boolean; error?: string }>;
  installDialogWatch: () => Promise<{ installed: boolean; error?: string }>;
  /**
   * Asks NVDA to rebuild its browse buffer for the new document (a no-op the capture marks when the window was launched, not
   * reused). `documentReplaced` when the key reloaded the page instead (A11-943).
   */
  refreshBuffer: () => Promise<{ documentReplaced?: boolean | null } | void>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
};

/** True when both counts were read and they differ. An unreadable count is not a difference: there is nothing to compare. */
export function walkStartReloadNeeded({ atLoad, atWalk }: { atLoad: number | null; atWalk: number | null }): boolean {
  return typeof atLoad === "number" && typeof atWalk === "number" && atLoad !== atWalk;
}

/** The capture's own `tabbableAtLoad` mark; the last one wins, as a retried capture appends a second. `null` when absent. */
export function tabbableAtLoadFrom(diag: Pick<CaptureDiagnostics, "entries">): TabbableAtLoad | null {
  const mark = lastMark(diag, "tabbableAtLoad");
  if (!mark) return null;
  return {
    count: typeof mark.count === "number" ? mark.count : null,
    url: typeof mark.url === "string" ? mark.url : null,
  };
}

/** The reload's `prepare` seam for a capture: the open frozen guard's own preparation, or a no-op when the capture is not frozen. */
export const preparationFor = (guard: { prepare: () => Promise<unknown> } | null): (() => Promise<unknown>) =>
  guard ? () => guard.prepare() : async () => {};

const reloadRecord = (fields: Partial<WalkStartReload> & Pick<WalkStartReload, "atLoad" | "atWalk">): WalkStartReload =>
  ({ afterReload: null, reloaded: false, error: null, ...fields });

/** The message of a thrown value. */
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Settles, prepares and calms the loaded document, and puts back the two page-side listeners a load removes. Returns why the
 * preparation failed, or `null`; throws what else failed.
 */
async function makeReady(seams: WalkStartReloadSeams) {
  await seams.settle();
  // A preparation that fails is recorded, not fatal: the page is still loaded, and the listeners below must go back on it.
  const prepareError = await seams.prepare().then(() => null, (error: unknown) => `the reloaded page could not be prepared: ${messageOf(error)}`);
  const calmed = await seams.calm();
  // Both listeners go back before anything can throw: the walks that follow read this page whatever the reload says (A11-1013).
  const listener = await seams.installFocusListener();
  await seams.installDialogWatch();
  if (calmed.error) throw new Error(`the reloaded page could not be calmed: ${calmed.error}`);
  if (!listener.installed) throw new Error(`the focus-event listener was not reinstalled${listener.error ? `: ${listener.error}` : ""}`);
  return prepareError;
}

/** Loads `url` again, makes it ready and refreshes NVDA's buffer; answers as `makeReady` does. */
async function reloadAndCalm(url: string, seams: WalkStartReloadSeams) {
  await seams.navigate(url);
  const prepareError = await makeReady(seams);
  const refreshed = await seams.refreshBuffer();
  // The key replaced the document: make the new one ready. No second key press, as NVDA builds a new buffer for it (A11-943).
  return refreshed?.documentReplaced ? makeReady(seams) : prepareError;
}

/** Reads the tab-stop count until it is above 0 and equal twice in a row, or the limit; answers the last read. */
async function waitForContent(seams: WalkStartReloadSeams): Promise<{ count: number | null; still: boolean }> {
  const startedAt = seams.now();
  let previous = await seams.tabbableCount();
  for (;;) {
    await seams.sleep(IDLE_QUIET_MS);
    const count = await seams.tabbableCount();
    if (count !== null && count > 0 && count === previous) return { count, still: true };
    if (seams.now() - startedAt >= IDLE_MAX_MS) return { count, still: false };
    previous = count;
  }
}

/** What the record says of a reloaded page's content, where the load held `atLoad` tab stops. */
async function reloadedContent(atLoad: number | null, seams: WalkStartReloadSeams): Promise<Pick<WalkStartReload, "afterReload" | "stayedEmpty"> & { why: string | null }> {
  if (!atLoad) return { afterReload: await seams.tabbableCount(), why: null };
  const { count, still } = await waitForContent(seams);
  if (still) return { afterReload: count, why: null };
  const limit = `${IDLE_MAX_MS / 1000} s`;
  if (count === 0) return { afterReload: count, stayedEmpty: true, why: `the reloaded page held 0 tab stops after ${limit}, where the load held ${atLoad}` };
  const seen = count === null ? "could not be counted" : `did not stand still (last ${count})`;
  return { afterReload: count, why: `the reloaded page's tab stops ${seen} within ${limit}, where the load held ${atLoad}` };
}

/**
 * Compare the page's tab-stop count now with the count at load and, when they differ, load the page again before the walk.
 * Never throws and never fails a capture: a reload that could not be done leaves the walk as it was and says why in `error`.
 */
export async function reloadBeforeWalk(atLoad: TabbableAtLoad | null, seams: WalkStartReloadSeams, { force = false } = {}): Promise<WalkStartReload> {
  const atWalk = await seams.tabbableCount();
  const counts = { atLoad: atLoad?.count ?? null, atWalk };
  if (!atLoad) return reloadRecord({ ...counts, error: "the capture marked no tabbableAtLoad, so there is nothing to compare" });
  if (!force && !walkStartReloadNeeded(counts)) return reloadRecord(counts);
  if (!atLoad.url) return reloadRecord({ ...counts, error: "the capture recorded no URL at load to load again" });
  let prepareError: string | null;
  try {
    prepareError = await reloadAndCalm(atLoad.url, seams);
  } catch (error) {
    return reloadRecord({ ...counts, error: messageOf(error) });
  }
  const landed = await seams.currentPageUrl();
  if (landed !== atLoad.url) {
    const afterReload = await seams.tabbableCount();
    return reloadRecord({ ...counts, afterReload, reloaded: true, error: `the page landed on ${landed ?? "no readable URL"}, not on ${atLoad.url}` });
  }
  const { why, ...content } = await reloadedContent(counts.atLoad, seams);
  return reloadRecord({ ...counts, ...content, reloaded: true, error: why ?? prepareError });
}

/** The marks that carry a reload's record; `keyboardReturn` carries it as `reload`. */
const RELOAD_MARKS = ["walkStartReload", "revealStartReload", "pressStartReload", "sweepStartReload", "afterPressReload", "keyboardReturn"];

/**
 * A11-1013: before the reveal walk, load the page again when the refresh just before it was refused for want of a document.
 * `reload` records its own failure and never throws. False when the reload left the page empty, which is no page to walk.
 */
export async function reloadWhereRefreshRefused(diag: Pick<CaptureDiagnostics, "entries" | "mark">, reload: () => Promise<WalkStartReload>): Promise<boolean> {
  if (!lastRefreshFoundNoDocument(diag.entries)) return true;
  const record = await reload();
  diag.mark("revealStartReload", record);
  return !record.stayedEmpty;
}

/** Why the page is not to be read as the page: the last reload that ran left it empty (A11-943). `null` otherwise. */
export function emptyPageLeftBy({ entries }: Pick<CaptureDiagnostics, "entries">): string | null {
  let why: string | null = null;
  for (const entry of entries as ({ event?: string; reload?: WalkStartReload } & Partial<WalkStartReload>)[]) {
    if (!RELOAD_MARKS.includes(String(entry.event))) continue;
    const reload = entry.reload ?? entry;
    if (reload.reloaded) why = reload.stayedEmpty ? reload.error ?? null : null;
  }
  return why;
}
