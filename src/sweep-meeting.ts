/**
 * Where a leaf sweep's forward walk from the top meets its backward walk from the end (A11-804). Pure, guidepup-free.
 *
 * After a `cap` or `budget` stop the forward walk starts at the document's top and reads towards the part the backward walk
 * read. Without a stop it would spend a whole cap re-reading it. It stops when it can be SURE it has reached that part.
 * Two different links can share a name, so one matching name proves nothing: the walks have met when the forward steps follow
 * the backward steps, in exact reverse order, for a run long enough that a coincidence is ruled out.
 *
 * It compares every step each walk HEARD, not the recorded rows: the rows have already lost repeated announcements.
 *
 * When unsure it keeps the rows and marks them (`maybeRepeatedRows`). A false "met" would hide unread links, and a kept
 * repeat is visible.
 */

/** A run this long, with `LONG_RUN_NAMES` different names, proves the meeting on its own. */
export const LONG_RUN_STEPS = 10;
export const LONG_RUN_NAMES = 8;
/** A shorter run proves it only when the page's census count agrees (below). Never shorter than this, whatever the census says. */
export const SHORT_RUN_STEPS = 4;
export const SHORT_RUN_NAMES = 4;
/** How far the implied element total may differ from the census count and still agree. */
export const CENSUS_TOLERANCE = 1;

/**
 * The same element: the announcements are equal, or one ends with `", "` and the other. NVDA only puts container words in
 * front of an announcement, and which ones differs by the direction the walk came from.
 */
export function sameElement(a: string, b: string): boolean {
  const x = a.trim();
  const y = b.trim();
  return x === y || x.endsWith(`, ${y}`) || y.endsWith(`, ${x}`);
}

/** How many different elements a run of announcements names. */
export function distinctNames(names: readonly string[]): number {
  const kept: string[] = [];
  for (const name of names) if (!kept.some((other) => sameElement(other, name))) kept.push(name);
  return kept.length;
}

export type Meeting = {
  met: boolean;
  /** Steps in the run that proved the meeting, or 0. */
  run: number;
  /** The forward step the run began at; null when not met. */
  start: number | null;
};

const NOT_MET: Meeting = { met: false, run: 0, start: null };

/** Does a run of `run` steps starting at forward step `start` prove the meeting, given `backwardSteps` read and the census count? */
function proves({ names, run, start, backwardSteps, census }: {
  names: number; run: number; start: number; backwardSteps: number; census: number | null;
}): boolean {
  if (run >= LONG_RUN_STEPS && names >= LONG_RUN_NAMES) return true;
  if (run < SHORT_RUN_STEPS || names < SHORT_RUN_NAMES || census === null) return false;
  return Math.abs(start + backwardSteps - census) <= CENSUS_TOLERANCE;
}

/**
 * Have the walks met? `backward` is every step the backward walk heard, in the order it heard them (the last is the topmost
 * element it read); `forward` is every step the forward walk has heard so far; `census` is the page's count of this type, or
 * null when it could not be read.
 *
 * A run starts only where a forward step matches the backward walk's last step, then follows the backward steps upwards one
 * for one. Several runs can be open at once, because that first name can repeat.
 */
export function findMeeting({ backward, forward, census }: {
  backward: readonly string[]; forward: readonly string[]; census: number | null;
}): Meeting {
  const top = backward.length - 1;
  if (top < 0) return NOT_MET;
  for (let start = 0; start < forward.length; start += 1) {
    if (!sameElement(forward[start], backward[top])) continue;
    let run = 0;
    while (run <= top && start + run < forward.length && sameElement(forward[start + run], backward[top - run])) run += 1;
    const names = distinctNames(forward.slice(start, start + run));
    if (proves({ names, run, start, backwardSteps: backward.length, census })) return { met: true, run, start };
  }
  return NOT_MET;
}

/**
 * The rows a forward walk recorded that may repeat a row of the backward walk: those at or after `fromRow` whose announcement
 * matches a backward step. Indexes into `rows`. Used when the walks did not meet, so nothing is removed.
 */
export function maybeRepeatedRows(rows: readonly string[], fromRow: number, backward: readonly string[]): number[] {
  const marked: number[] = [];
  for (let index = fromRow; index < rows.length; index += 1) {
    if (backward.some((step) => sameElement(rows[index], step))) marked.push(index);
  }
  return marked;
}

/** What a forward walk's watch says once the walk has ended. */
export type MeetingResult = {
  met: boolean;
  run: number;
  /** How many rows the run recorded and `settle` removed from the list: they are already in the backward half. */
  rowsRemoved: number;
  /** Indexes into the sweep's `phrases`; empty when `met`. */
  maybeRepeated: number[];
};

/**
 * Watches one forward walk from the top. `hear` is called after every step that heard an announcement, with the row count
 * after that step has been recorded; it answers true when the walks have met, which ends the walk. `settle` then removes the
 * rows the run recorded, or marks the possible repeats when the walks did not meet. `unhear` takes the last step back, when
 * its row is read again (A11-1080).
 */
export function watchMeeting({ backward, census, rowsAtStart }: {
  backward: readonly string[]; census: number | null; rowsAtStart: number;
}) {
  const forward: string[] = [];
  /** The row count before each forward step: the length the list returns to when the run that starts at that step is removed. */
  const rowsBefore: number[] = [];
  let rowsNow = rowsAtStart;
  let meeting: Meeting = NOT_MET;
  return {
    hear(phrase: string, rowsAfter: number): boolean {
      rowsBefore.push(rowsNow);
      rowsNow = rowsAfter;
      forward.push(phrase);
      meeting = findMeeting({ backward, forward, census });
      return meeting.met;
    },
    unhear(): void {
      forward.pop();
      rowsNow = rowsBefore.pop() ?? rowsAtStart;
      meeting = NOT_MET;
    },
    settle(rows: string[]): MeetingResult {
      if (!meeting.met || meeting.start === null) {
        return { met: false, run: 0, rowsRemoved: 0, maybeRepeated: maybeRepeatedRows(rows, rowsAtStart, backward) };
      }
      const keep = rowsBefore[meeting.start];
      const rowsRemoved = rows.length - keep;
      rows.length = keep;
      return { met: true, run: meeting.run, rowsRemoved, maybeRepeated: [] };
    },
  };
}
