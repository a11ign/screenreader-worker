/**
 * Which walks a structure sweep makes, decided without NVDA (A11-695).
 *
 * A leaf element (a heading, form field, graphic or link) never contains another of its own type, so a backward walk
 * from the document's end reaches every one of them except the element the caret itself sits on. The forward walk the
 * sweeps used to make re-read everything the backward walk had read. A container (landmark, list, frame) can hold
 * the caret at the end, which a backward walk never reaches, so containers keep both walks.
 */

/** The sweep types whose elements cannot contain one another. */
export const LEAF_SWEEP_TYPES: readonly string[] = ["heading", "formField", "graphic", "link"];

/** Which forward walk follows the backward one: the tail check, a walk from the top, or the walk from wherever the caret is. */
export type ForwardWalk = "tail" | "fromTop" | "fromHere";

export function isLeafSweepType(type: string): boolean {
  return LEAF_SWEEP_TYPES.includes(type);
}

/**
 * A walk that found NOTHING where the census says the page may hold the type (`mayHold`) is asked again from the top: quick
 * navigation never reaches the element the caret is in, so the only one on the page may be under it (a link that ends the
 * page, A11-819; a page whose one form field is its last line, or whose one landmark holds where the sweep started,
 * A11-1250). The census only decides whether to ask NVDA again; it adds no row.
 *
 * `tail`: the backward walk reached the top, so only the element under the caret is unread. `fromTop`: the backward walk hit
 * its cap, or (A11-804) the page's step budget, so the first elements are unread; start there. A form-field sweep keeps
 * `fromHere` after `budget` by decision (its `cap` stays `fromTop`): the walk from where it stopped is the one its records
 * have always had. Anything else (a deadline, an error, a sweep that never
 * anchored at the end) keeps today's walk from where the caret is. A landmark sweep is never anchored at the end, and only
 * the empty case above changes its walk.
 */
export function forwardWalkAfter({ type, prevStop, anchoredAtEnd, found, mayHold = false }: {
  type: string; prevStop: string | undefined; anchoredAtEnd: boolean; found: number; mayHold?: boolean;
}): ForwardWalk {
  const isEmptyButMayHold = prevStop === "exhausted" && found === 0 && mayHold;
  if (type === "landmark") return isEmptyButMayHold ? "fromTop" : "fromHere";
  if (!anchoredAtEnd || !isLeafSweepType(type)) return "fromHere";
  if (prevStop === "exhausted") return isEmptyButMayHold ? "fromTop" : "tail";
  if (prevStop === "cap") return "fromTop";
  if (prevStop === "budget" && type !== "formField") return "fromTop";
  return "fromHere";
}

/** A sweep whose first step heard nothing was probably never able to ask: recover once. */
export function shouldRecoverSilence({ prevStop, prevSteps, found }: {
  prevStop: string | undefined; prevSteps: number | undefined; found: number;
}): boolean {
  return prevStop === "silent" && (prevSteps ?? 0) === 0 && found === 0;
}
