/**
 * Has a sweep found its place again after the page moved NVDA's cursor (A11-918)? Pure, guidepup-free.
 *
 * After a cancelled key NVDA stands at the field the page focused, so repeating the key would skip what lies between. The
 * sweep instead presses the OPPOSITE command, recording nothing, and asks here after each step whether what it has heard
 * proves where it is. One matching name proves nothing (two links can share a name).
 */
import { LONG_RUN_NAMES, LONG_RUN_STEPS, distinctNames, sameElement } from "./sweep-meeting.ts";

export type Proof = {
  /** The announcements the sweep must now hear, pressing its own command again, to stand on the last item read. */
  back: string[];
  /** `back[0]` may not be heard: the cursor may already be on it. */
  mayStartLater: boolean;
  /** What was heard up to and including the last item read; a second loss at that item stops there. Absent when it was not heard. */
  path?: string[];
};

/** The path of an earlier proof at the same item, and whether the field that took the focus then took it this time. */
export type KnownPath = { path: readonly string[]; sameField: boolean };

/** Do the steps from `start` on follow `chain` downwards from index `from`, one for one? */
function follows(heard: readonly string[], start: number, chain: readonly string[], from: number): boolean {
  return heard.slice(start).every((phrase, step) => from - step >= 0 && sameElement(phrase, chain[from - step]));
}

/** The first step from which everything heard since is the last item read and then the ones read before it. */
function runStart(chain: readonly string[], heard: readonly string[]): number {
  return heard.findIndex((_, start) => follows(heard, start, chain, chain.length - 1));
}

/**
 * The same steps as the first time, announcement for announcement: they were heard the same way from the same place, so a
 * container suffix is no match. A path of one name is proof only from the same field (A11-981): two items can share a
 * name, but the cursor went to the same element both times.
 */
const repeatsPath = (heard: readonly string[], { path, sameField }: KnownPath) =>
  (sameField || distinctNames(path) > 1) && heard.length === path.length && heard.every((phrase, step) => phrase === path[step]);

/** The second loss at one item (stops short of going past it), or a run too long to be a coincidence. */
export function proveOnTheWay(chain: readonly string[], heard: readonly string[], known?: KnownPath): Proof | null {
  if (known && repeatsPath(heard, known)) return { back: [], mayStartLater: false, path: [...known.path] };
  const start = runStart(chain, heard);
  if (start < 0) return null;
  const run = heard.length - start;
  if (run < LONG_RUN_STEPS || distinctNames(heard.slice(start)) < LONG_RUN_NAMES) return null;
  return { back: chain.slice(chain.length - run + 1), mayStartLater: false, path: heard.slice(0, start + 1) };
}

/**
 * NVDA said there is no further one, and `chain[0]` is the first item read from that edge of the document. Either what was
 * heard ends with every item read, or all of it lies among the items read: the cursor was moved back, not ahead. Both ways
 * the sweep then reads its way from the edge to the last item read.
 *
 * One item may lie beyond `chain[0]`: the one under the caret where the walk started, which quick navigation could not
 * reach then. The cursor is on it, so `chain[0]` is read again too.
 */
export function proveAtEdge(chain: readonly string[], heard: readonly string[]): Proof | null {
  const proof = proveAmong(chain, heard);
  if (proof || heard.length === 0) return proof;
  const within = proveAmong(chain, heard.slice(0, -1));
  return within && { ...within, back: [...chain], mayStartLater: false };
}

function proveAmong(chain: readonly string[], heard: readonly string[]): Proof | null {
  const start = runStart(chain, heard);
  if (start >= 0 && heard.length - start === chain.length) {
    return { back: chain.slice(1), mayStartLater: false, path: heard.slice(0, start + 1) };
  }
  if (heard.length === 0) return { back: chain.length > 1 ? [...chain] : [], mayStartLater: true };
  if (heard.length < chain.length && follows(heard, 0, chain, heard.length - 1)) return { back: chain.slice(1), mayStartLater: false };
  return null;
}

/** Where the walk stands in `back` after hearing `phrase` with `at` of it behind; null when it is not the expected item. */
export function stepBack({ back, mayStartLater }: Proof, at: number, phrase: string): number | null {
  if (sameElement(phrase, back[at])) return at + 1;
  if (at === 0 && mayStartLater && back.length > 1 && sameElement(phrase, back[1])) return 2;
  return null;
}
