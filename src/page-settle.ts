/**
 * When is a page settled (A11-1243)? When its shape has not changed for `SETTLE_STILL_MS`.
 *
 * Two equal reads one poll apart were not enough: pages draw more than 400 ms after `load`, with no new element between
 * (18140 431 ms, 18662 473 ms, 18112 1009 ms), so half-drawn pages were read. No signal foretells a page's own timer,
 * so a time stands here (`docs/page-as-opened-a11-1243.md`). The network is not part of the rule: 18112 is never idle.
 *
 * SETTLED, never "has content": a page with no heading is the finding `1.3.1:no-headings` exists for, and the text of a
 * page that types for ever is not in its shape. A read that failed is not a reading: it neither confirms the shape nor
 * changes it, and the still time starts again after it.
 */
import { censusShape } from "./capture-pure.ts";
import type { PageSettled, Poll, SettleSeams, SettleWatch, ShapeRead, Still } from "./page-settle.types.ts";

/** Between two reads. A poll INTERVAL, not a guess at how long rendering takes. */
export const SETTLE_POLL_MS = 400;
/** The longest wait measured before more structure arrived was 1009 ms; this is half as much again. */
export const SETTLE_STILL_MS = 1500;
/** The ceiling. A page still changing after this is captured as it stands, and the mark says so. */
export const SETTLE_BUDGET_MS = 12_000;

/** Reads the page through `seams` until it is settled or `SETTLE_BUDGET_MS` has passed. */
export async function waitForStillPage(seams: SettleSeams): Promise<PageSettled> {
  let poll: Poll = { watch: { startedAt: seams.now(), reads: 0, still: null, isCensusSeen: false, tabbable: null }, mark: null };
  while (!poll.mark) poll = await pollAfter(poll.watch, seams);
  return poll.mark;
}

/** The next poll of `seams` after what `watch` has seen: one read and a sleep, or the ceiling's mark. */
async function pollAfter(watch: SettleWatch, seams: SettleSeams): Promise<Poll> {
  if (seams.now() - watch.startedAt >= SETTLE_BUDGET_MS) return { watch, mark: unsettledMark(watch, seams.now()) };
  const next = await readAfter(watch, seams);
  const mark = settledMark(next, seams.now());
  if (!mark) await seams.sleep(SETTLE_POLL_MS);
  return { watch: next, mark };
}

/** `watch`, with what `seams` read of the page now. */
async function readAfter(watch: SettleWatch, seams: SettleSeams): Promise<SettleWatch> {
  const [census, tabbable] = await Promise.all([seams.census(), seams.tabbable()]);
  const shape = censusShape(census);
  return {
    startedAt: watch.startedAt,
    reads: watch.reads + 1,
    still: stillAfter(watch.still, { shape, tabbable, since: seams.now() }),
    isCensusSeen: watch.isCensusSeen || (shape !== null && tabbable !== null),
    tabbable: tabbable ?? watch.tabbable,
  };
}

/** `still` while `read` has its shape and tab stops; the still time starts at `read` otherwise, and stops on a failed one. */
function stillAfter(still: Still | null, read: ShapeRead): Still | null {
  const { shape, tabbable, since } = read;
  if (shape === null || tabbable === null) return null;
  return still?.shape === shape && still.tabbable === tabbable ? still : { shape, tabbable, since };
}

/** The mark of a page that `watch` has seen still for long enough at the time `at`, else `null`. */
function settledMark(watch: SettleWatch, at: number): PageSettled | null {
  const { startedAt, reads, still } = watch;
  if (!still || at - still.since < SETTLE_STILL_MS) return null;
  return { reads, waitedMs: at - startedAt, stillMs: at - still.since, tabbable: still.tabbable, shape: still.shape };
}

/** The mark of a page still moving, or never read, at the ceiling: `watch` as it stood at the time `at`. */
function unsettledMark(watch: SettleWatch, at: number): PageSettled {
  const { startedAt, reads, still, isCensusSeen, tabbable } = watch;
  const stillMs = still ? at - still.since : 0;
  return { reads, waitedMs: at - startedAt, stillMs, tabbable, settled: false, sawCensus: isCensusSeen };
}
