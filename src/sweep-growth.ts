/**
 * Which sweep changed the page (A11-782).
 *
 * NVDA's caret scrolls the page while a sweep walks it, and a feed that loads more on scroll grows under the sweep (18135: 167 -> 244
 * links during the `link` sweep). Nothing on the record said which sweep did it. Every sweep already writes a `pageState` mark before
 * it starts (`beforeProbe: "sweep:<label>"`), so the count one sweep started from is the count the sweep before it left. This reads those
 * marks, plus a census taken after the last sweep, and names each sweep whose `link` or `tabbable` count differs across it.
 *
 * COUNTS ONLY. It does not mark a sweep incomplete or say what growth means: that is the measure's decision (`sweep-page-extent.ts`, A11-661).
 */

/** The two counts a feed's growth shows in. */
type Counts = { link: number | null; tabbable: number | null };

/** A reading of a count before and after a sweep; `null` when that side could not be read. */
export type CountChange = [before: number | null, after: number | null];

/** One sweep that did not provably leave the page as it found it. */
export type SweepGrowthEntry = { sweep: string; link: CountChange; tabbable: CountChange };

type MarkLike = { event: string; [key: string]: unknown };

const SWEEP_PREFIX = "sweep:";

const countOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

const countsOf = (state: Record<string, unknown> | null | undefined): Counts =>
  ({ link: countOf(state?.link), tabbable: countOf(state?.tabbable) });

/** True when the pair is two readings that agree. An unreadable side is not agreement: there is nothing to compare. */
const unchanged = ([before, after]: CountChange) => before !== null && after !== null && before === after;

/**
 * One entry per sweep whose `link` or `tabbable` count differs before and after it, or whose count could not be read on either side.
 * `[]` means every sweep was checked and none changed the page. `marks` are the capture's marks in order; `after` is the census
 * taken once the last sweep had ended (`null` when it could not be read).
 */
export function sweepGrowth(marks: readonly MarkLike[], after: Record<string, unknown> | null): SweepGrowthEntry[] {
  const starts = marks.filter((mark) => mark.event === "pageState" && typeof mark.beforeProbe === "string" && mark.beforeProbe.startsWith(SWEEP_PREFIX));
  const entries: SweepGrowthEntry[] = [];
  starts.forEach((start, index) => {
    const from = countsOf(start);
    const to = index + 1 < starts.length ? countsOf(starts[index + 1]) : countsOf(after);
    const link: CountChange = [from.link, to.link];
    const tabbable: CountChange = [from.tabbable, to.tabbable];
    if (unchanged(link) && unchanged(tabbable)) return;
    entries.push({ sweep: String(start.beforeProbe).slice(SWEEP_PREFIX.length), link, tabbable });
  });
  return entries;
}
