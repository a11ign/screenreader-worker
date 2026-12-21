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
 */
import { lastMark, type CaptureDiagnostics } from "./capture-pure.ts";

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
  /** Asks NVDA to rebuild its browse buffer for the new document (a no-op the capture marks when the window was launched, not reused). */
  refreshBuffer: () => Promise<unknown>;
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

/** Loads `url` again, settles, prepares and calms the page, and puts back the two page-side listeners a load removes. Returns why the preparation failed, or `null`; throws what else failed. */
async function reloadAndCalm(url: string, seams: WalkStartReloadSeams) {
  await seams.navigate(url);
  await seams.settle();
  // A preparation that fails is recorded, not fatal: the page is still loaded, and the listeners below must go back on it.
  const prepareError = await seams.prepare().then(() => null, (error: unknown) => `the reloaded page could not be prepared: ${messageOf(error)}`);
  const calmed = await seams.calm();
  if (calmed.error) throw new Error(`the reloaded page could not be calmed: ${calmed.error}`);
  const listener = await seams.installFocusListener();
  if (!listener.installed) throw new Error(`the focus-event listener was not reinstalled${listener.error ? `: ${listener.error}` : ""}`);
  await seams.installDialogWatch();
  await seams.refreshBuffer();
  return prepareError;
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
  const afterReload = await seams.tabbableCount();
  if (landed !== atLoad.url) {
    return reloadRecord({ ...counts, afterReload, reloaded: true, error: `the page landed on ${landed ?? "no readable URL"}, not on ${atLoad.url}` });
  }
  return reloadRecord({ ...counts, afterReload, reloaded: true, error: prepareError });
}
