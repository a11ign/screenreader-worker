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
  // A11-763: under a step plan the time share is not the planned end; `take` still checks the order and then hands out the whole end as a backstop.
  let backstopOnly = false;
  return {
    end,
    /** A11-763: from now on `take` returns `end` (the clock is a backstop, not the plan). */
    useBackstopOnly() { backstopOnly = true; },
    take(label: string): number {
      const weight = left.get(label);
      if (weight === undefined) throw new Error(`sweep budget: ${label} is not a sweep type or was already taken`);
      const owed = [...left.values()].reduce((sum, w) => sum + w, 0);
      left.delete(label);
      if (backstopOnly) return end;
      const started = now();
      const remaining = end - started;
      if (remaining <= 0) return end;
      return Math.min(end, started + Math.floor((remaining * weight) / owed));
    },
  };
}

/**
 * A11-763: each sweep's LENGTH is fixed in steps before the first sweep starts, from the page's census and constants, never from the clock
 * (ADR A11-763-adr-0001). A11-724's time shares above stay as the fallback for a page whose census could not be read.
 *
 * In A11-760's gate job (fj-20261220T065659Z-1064f6) 22 pages ended a sweep on `deadline` in both passes and read different rows, because
 * each pass's share was read from its own `Date.now()`. 18101 and 18123 had identical censuses in both passes and still read 139 vs 130 links.
 *
 * READINGS, from that job's 1920x1080 captures (118 sweep marks; the script stays in the worker's scratchpad):
 *   - a step: a sweep's `prevMs + nextMs` over the rows it found, on sweeps that found 20 or more, so the fixed per-sweep cost (page-state read,
 *     browse-mode guard) is not spread over a handful of rows. p90 per type: heading 530, landmark 668, link 528, list 579, graphic 697 ms.
 *     600 ms is the p90 over those types; the form-field sweep is left out because its time is mostly activations.
 *   - an activation: the `activationBudget` mark's `spentMs / allowed`, 114 captures: p50 519 ms, p90 2 616 ms. 2 600 ms.
 *   - the budget: the smallest `sweepReserve.sweepEndsInMs` on a 1920x1080 box in that job was 121 877 ms. Less a 15% margin is 103 600 ms: 100 000 ms.
 */
export const SWEEP_STEP_BUDGET_MS = 100_000;
export const SWEEP_STEP_P90_MS = 600;
export const ACTIVATION_P90_MS = 2_600;

/** A container is walked both ways (quick navigation cannot reach the element the caret is inside), so its steps count twice; a leaf is walked once backward plus a short tail. */
const CONTAINERS: readonly SweepLabel[] = ["landmark", "list", "frame"];

/** The census counts the plan reads (`domCensus`); `tabbable` stands in for the form fields, because quick-nav `F` also reaches buttons. */
export type SweepCensus = Partial<Record<"heading" | "landmark" | "link" | "graphic" | "formField" | "tabbable", unknown>>;

export type SweepStepPlan = {
  /** The most steps each direction of a type may take. `maxSteps` means the type is fully funded: it ends on the page, as it did before the plan. */
  caps: Record<SweepLabel, number>;
  /** The most form-field activations the form-field sweep may offer. */
  activations: number;
  /** Steps each type asks for (both directions, in step units of the plain quick-nav step). */
  demand: Record<SweepLabel, number>;
  /** What the budget buys, in plain steps. */
  totalSteps: number;
  /** False when the census could not be read: the caller keeps A11-724's time shares. */
  fromCensus: boolean;
};

export type SweepStepConstants = { budgetMs: number; stepMs: number; activationMs: number; activationsOn: boolean };
const DEFAULTS: SweepStepConstants = { budgetMs: SWEEP_STEP_BUDGET_MS, stepMs: SWEEP_STEP_P90_MS, activationMs: ACTIVATION_P90_MS, activationsOn: true };

const countOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);

/** What the `census` says of the sweep `label`: its count, and whether an empty walk of it is worth asking again. */
export const censusOfType = (label: SweepLabel, census: SweepCensus | null) => ({ census: censusCountOf(label, census), mayHold: censusMayHold(label, census) });

/** The census count a type's demand comes from; `null` when the census has none for it (list and frame), which means "as many as the cap allows". */
export function censusCountOf(label: SweepLabel, census: SweepCensus | null | undefined): number | null {
  // A11-804: `tabbable` only prices the form-field sweep; quick-nav `F` also reaches buttons, so it is no count of that sweep's elements.
  return census && label !== "formField" ? censusCount(label, census) : null;
}

/**
 * May the page of this `census` hold what the sweep `label` looks for? Not a count: it only says whether an empty walk is
 * worth asking again (A11-1250). For the form-field sweep it is a form field or anything tabbable, because quick-nav `F`
 * also reaches buttons. Lists and frames have no census count, and already start from the top.
 */
export function censusMayHold(label: SweepLabel, census: SweepCensus | null): boolean {
  if (!census) return false;
  const counts = label === "formField" ? [census.formField, census.tabbable] : [census[label as keyof SweepCensus]];
  return counts.some((count) => (countOf(count) ?? 0) > 0);
}

function censusCount(label: SweepLabel, census: SweepCensus): number | null {
  const key = label === "formField" ? "tabbable" : label;
  return countOf((census as Record<string, unknown>)[key]);
}

/**
 * The step plan for one page. Pure: the same census and constants always give the same plan, which is what makes two passes read the same rows.
 *
 * Demand that fits the budget leaves every type at `maxSteps`. Demand that does not is water-filled in `SWEEP_ORDER`, by its weights: a type that
 * needs less than its weighted share hands the rest to those after it, and integer remainders flow on in order (A11-724's rule, in steps).
 * While activations are on, each form-field step also costs an activation, so the form-field sweep's steps are weighted by that cost.
 */
export function sweepStepPlan(census: SweepCensus | null | undefined, maxSteps: number, constants: Partial<SweepStepConstants> = {}): SweepStepPlan {
  const { budgetMs, stepMs, activationMs, activationsOn } = { ...DEFAULTS, ...constants };
  const totalSteps = Math.floor(budgetMs / stepMs);
  const unfunded = { caps: Object.fromEntries(SWEEP_ORDER.map(({ label }) => [label, maxSteps])) as Record<SweepLabel, number>,
    activations: maxSteps * 2, demand: Object.fromEntries(SWEEP_ORDER.map(({ label }) => [label, 0])) as Record<SweepLabel, number>, totalSteps, fromCensus: false };
  // A census that carries none of the counts (an error object, a page that answered nothing) is as unreadable as no census: the time shares stay.
  const readable = census && typeof census === "object" && SWEEP_ORDER.some(({ label }) => censusCount(label, census) !== null);
  if (!readable) return unfunded;

  const cost = (label: SweepLabel) => (label === "formField" && activationsOn ? 1 + activationMs / stepMs : 1);
  const multiplier = (label: SweepLabel) => (CONTAINERS.includes(label) ? 2 : 1);
  const demand = { ...unfunded.demand };
  for (const { label } of SWEEP_ORDER) demand[label] = Math.min(censusCount(label, census) ?? maxSteps, maxSteps) * multiplier(label);
  const priced = (label: SweepLabel) => demand[label] * cost(label);
  const asked = SWEEP_ORDER.reduce((sum, { label }) => sum + priced(label), 0);
  if (asked <= totalSteps) return { ...unfunded, demand, fromCensus: true };

  const caps = { ...unfunded.caps };
  let activations = unfunded.activations;
  let remaining = totalSteps;
  let weightLeft = SWEEP_ORDER.reduce((sum, { weight }) => sum + weight, 0);
  for (const { label, weight } of SWEEP_ORDER) {
    const share = Math.floor((remaining * weight) / weightLeft);
    const spent = Math.min(priced(label), share);
    remaining -= spent;
    weightLeft -= weight;
    if (spent >= priced(label)) continue;
    caps[label] = Math.min(maxSteps, Math.floor(spent / cost(label) / multiplier(label)));
    if (label === "formField") activations = caps[label];
  }
  return { caps, activations, demand, totalSteps, fromCensus: true };
}
