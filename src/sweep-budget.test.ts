/**
 * The structure sweeps' budget (A11-724): every type takes its share of what is left, so none can starve the rest.
 * The scenario is v0.22.11's own 18112 pass 1 (fj-20261219T041418Z-06c4e3): a sweep budget of 179 s, a heading sweep of 13 s and a landmark sweep of 8 s,
 * then a form-field sweep that ran to its cap in 114 s, a graphic sweep that took the rest, and nothing left for link, list and frame.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { censusMayHold, SWEEP_ORDER, sweepBudget } from "./sweep-budget.ts";

/** Run the sweeps in `order`, each wanting `wants[label]` ms but stopping at its deadline; returns the time each got and whether it found anything. */
function run(end: number, order: readonly string[], wants: Record<string, number>, shared: boolean) {
  let clock = 0;
  const budget = sweepBudget(end, () => clock);
  const got: Record<string, number> = {};
  for (const label of order) {
    const deadline = shared ? budget.take(label) : end;
    const spent = Math.max(0, Math.min(wants[label] ?? 0, deadline - clock));
    got[label] = spent;
    clock += spent;
  }
  return got;
}

const WANTS = { heading: 13_000, landmark: 8_000, link: 300_000, formField: 114_000, list: 3_000, frame: 3_000, graphic: 400_000 };

test("v0.22.11's order, with every sweep owed the whole budget, leaves link, list and frame nothing", () => {
  const got = run(179_000, ["heading", "landmark", "formField", "graphic", "link", "list", "frame"], WANTS, false);
  assert.equal(got.link, 0);
  assert.equal(got.list, 0);
  assert.equal(got.frame, 0);
});

test("the value order with a share each: no type is left with nothing, however greedy the others", () => {
  const got = run(179_000, SWEEP_ORDER.map((s) => s.label), WANTS, true);
  for (const { label } of SWEEP_ORDER) assert.ok(got[label]! >= 3_000, `${label} got ${got[label]} ms`);
  assert.ok(got.link! > 30_000, `the link sweep, the long one, gets a real share (${got.link} ms)`);
  assert.ok(got.graphic! > 0, "and graphics, last, still get what is left");
});

test("a sweep that finishes early hands its unused time to those after it", () => {
  const quick = run(179_000, SWEEP_ORDER.map((s) => s.label), { ...WANTS, heading: 1_000, landmark: 1_000 }, true);
  const slow = run(179_000, SWEEP_ORDER.map((s) => s.label), WANTS, true);
  assert.ok(quick.link! > slow.link!, `link ${quick.link} vs ${slow.link}`);
});

test("the order is by value, graphics last", () => {
  assert.deepEqual(SWEEP_ORDER.map((s) => s.label), ["heading", "landmark", "link", "formField", "list", "frame", "graphic"]);
});

test("the last type takes everything that remains, and a budget already spent stays spent", () => {
  let clock = 0;
  const budget = sweepBudget(100, () => clock);
  for (const { label } of SWEEP_ORDER.slice(0, -1)) budget.take(label);
  assert.equal(budget.take("graphic"), 100);
  clock = 150;
  assert.equal(sweepBudget(100, () => clock).take("heading"), 100, "past the end: the end");
});

test("a type taken twice is a bug, not a second share", () => {
  const budget = sweepBudget(100, () => 0);
  budget.take("heading");
  assert.throws(() => budget.take("heading"));
  assert.throws(() => budget.take("table"));
});

const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");

test("sweepEveryStructuralType takes its shares in that order, with graphics last (source text: the sweeps need a live NVDA)", () => {
  const body = PROBES.slice(PROBES.indexOf("async function sweepEveryStructuralType("));
  const fn = body.slice(0, body.indexOf("\n}\n"));
  assert.ok(fn.includes("const budget = sweepBudget(deadline);"), "anti-vacuity: the budget moved");
  const at = (needle: string) => { const i = fn.indexOf(needle); assert.ok(i >= 0, `${needle} is gone`); return i; };
  const order = [at('budget.take("heading")'), at('budget.take("landmark")'), at('["links"]'), at('budget.take("formField")'), at('["lists", "frames", "graphics"]')];
  assert.deepEqual([...order].sort((a, b) => a - b), order, "heading, landmark, links, formField, then lists, frames and graphics");
  assert.ok(!/onItem: [a-zA-Z]+, deadline, reservedMs/.test(fn), "no sweep is given the whole sweep deadline");
});

// ---- A11-763: the step plan --------------------------------------------------------------------------------------------------------------------------
import { sweepStepPlan, SWEEP_STEP_BUDGET_MS, SWEEP_STEP_P90_MS } from "./sweep-budget.ts";

const MAX = 150;
const SMALL = { heading: 10, landmark: 3, link: 20, graphic: 5, tabbable: 30 };
// 18144's census in A11-760's gate job, pass 2 (fj-20261220T065659Z-1064f6): 298 tabbable, 143 headings, 114 graphics.
const BIG = { heading: 143, landmark: 6, link: 250, graphic: 114, tabbable: 298 };

test("a demand that fits the budget leaves every type at MAX_SWEEP_STEPS", () => {
  const plan = sweepStepPlan(SMALL, MAX, { activationsOn: false, budgetMs: 1_000_000 });
  assert.equal(plan.fromCensus, true);
  for (const { label } of SWEEP_ORDER) assert.equal(plan.caps[label], MAX, label);
});

test("an over-budget census is water-filled in SWEEP_ORDER, and graphics, last, are cut first", () => {
  const plan = sweepStepPlan(BIG, MAX);
  assert.ok(plan.caps.graphic < plan.demand.graphic, "graphics are cut");
  assert.ok(plan.caps.link < MAX, "links are cut");
  const spent = SWEEP_ORDER.reduce((sum, { label }) => sum + (plan.caps[label] === MAX ? plan.demand[label] : plan.caps[label] * (["landmark", "list", "frame"].includes(label) ? 2 : 1)), 0);
  assert.ok(spent <= plan.totalSteps + SWEEP_ORDER.length * 3 * 2, "the caps stay within the budget (activation cost aside)");
});

test("list and frame have no census count, so their demand is MAX_SWEEP_STEPS per direction (the Owner's decision on #163), and it is not guessed lower", () => {
  const plan = sweepStepPlan(SMALL, MAX, { activationsOn: false });
  assert.equal(plan.demand.list, MAX * 2);
  assert.equal(plan.demand.frame, MAX * 2);
});

test("the same census gives the same caps every time", () => {
  assert.deepEqual(sweepStepPlan(BIG, MAX), sweepStepPlan({ ...BIG }, MAX));
});

test("a type that needs less than its share gives the rest to the types after it", () => {
  const lean = sweepStepPlan({ ...BIG, heading: 2 }, MAX);
  const full = sweepStepPlan(BIG, MAX);
  assert.ok(lean.caps.link >= full.caps.link);
  assert.ok(lean.caps.graphic > full.caps.graphic, `graphic ${lean.caps.graphic} vs ${full.caps.graphic}`);
});

test("formField demand reads tabbable, not formField (the census's DOM count of 3 on 18144)", () => {
  assert.equal(sweepStepPlan({ ...SMALL, formField: 3, tabbable: 30 } as never, MAX).demand.formField, 30);
});

test("form-field steps cost an activation each, so activations cut the form-field cap and set the activation count", () => {
  const on = sweepStepPlan(BIG, MAX, { activationsOn: true });
  const off = sweepStepPlan(BIG, MAX, { activationsOn: false });
  assert.ok(on.caps.formField < off.caps.formField, `${on.caps.formField} vs ${off.caps.formField}`);
  assert.equal(on.activations, on.caps.formField);
});

test("a census that could not be read returns fromCensus: false", () => {
  assert.equal(sweepStepPlan(null, MAX).fromCensus, false);
  assert.equal(sweepStepPlan(undefined, MAX).fromCensus, false);
  assert.equal(sweepStepPlan({ error: "not counted" } as never, MAX).fromCensus, false, "a census with none of the counts is unreadable too");
});

test("A11-1250: the page may hold a type when the census counts it; a form field also when anything is tabbable", () => {
  for (const label of ["heading", "landmark", "link", "graphic"] as const) {
    assert.equal(censusMayHold(label, { [label]: 1 }), true, label);
    assert.equal(censusMayHold(label, { [label]: 0, tabbable: 5, formField: 5 }), false, label);
  }
  assert.equal(censusMayHold("formField", { formField: 1, tabbable: 0 }), true);
  assert.equal(censusMayHold("formField", { formField: 0, tabbable: 1 }), true);
  assert.equal(censusMayHold("formField", { formField: 0, tabbable: 0 }), false);
  assert.equal(censusMayHold("list", { link: 1 }), false);
  assert.equal(censusMayHold("link", null), false);
});

test("the budget is a step count of the constants", () => {
  assert.equal(sweepStepPlan(BIG, MAX).totalSteps, Math.floor(SWEEP_STEP_BUDGET_MS / SWEEP_STEP_P90_MS));
});

test("under a plan, take hands every type the whole end and still refuses a type taken twice", () => {
  const budget = sweepBudget(100, () => 0);
  assert.ok(budget.take("heading") < 100, "before the plan: the time share");
  const planned = sweepBudget(100, () => 0);
  planned.useBackstopOnly();
  assert.equal(planned.take("heading"), 100);
  assert.throws(() => planned.take("heading"));
});
