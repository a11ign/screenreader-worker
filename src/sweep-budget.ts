/**
 * The structure sweeps' time, divided so no single type can starve the rest (A11-724, the Owner's 04:45 decision).
 *
 * Check v0.22.11 (fj-20261219T041418Z-06c4e3) ran the form-field sweep to its cap and the graphic sweep to the deadline, and the link, list and frame
 * sweeps after them each ended on the deadline with nothing found, on all 4 captures. The sweeps now run in the order of what a page's structure is
 * worth, and each takes its share of what is LEFT when it starts: a sweep that finishes early hands its unused time to those after it, and one that
 * would overrun is cut at its own share with the later types still to run.
 *
 * Pure, so it is tested without NVDA or a clock.
 */

/** Value order, graphics last. `weight` is the share of the remaining time a type is owed: the link and form-field sweeps are the long ones. */
export const SWEEP_ORDER = [
  { label: "heading", weight: 2 },
  { label: "landmark", weight: 1 },
  { label: "link", weight: 4 },
  { label: "formField", weight: 3 },
  { label: "list", weight: 1 },
  { label: "frame", weight: 1 },
  { label: "graphic", weight: 2 },
] as const;

export type SweepLabel = (typeof SWEEP_ORDER)[number]["label"];

/**
 * `take(label)` is the deadline for that type's sweep, read at the moment it starts: the time left to `end`, times its weight over the weight of
 * every type not yet taken. The last type takes everything that remains. A type taken twice, or an unknown one, is a bug and throws.
 */
export function sweepBudget(end: number, now: () => number = Date.now) {
  const left = new Map<string, number>(SWEEP_ORDER.map(({ label, weight }) => [label, weight]));
  return {
    end,
    take(label: string): number {
      const weight = left.get(label);
      if (weight === undefined) throw new Error(`sweep budget: ${label} is not a sweep type or was already taken`);
      const owed = [...left.values()].reduce((sum, w) => sum + w, 0);
      left.delete(label);
      const started = now();
      const remaining = end - started;
      if (remaining <= 0) return end;
      return Math.min(end, started + Math.floor((remaining * weight) / owed));
    },
  };
}
