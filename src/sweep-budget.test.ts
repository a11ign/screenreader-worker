/**
 * The structure sweeps' budget (A11-724): every type takes its share of what is left, so none can starve the rest.
 * The scenario is v0.22.11's own 18112 pass 1 (fj-20261219T041418Z-06c4e3): a sweep budget of 179 s, a heading sweep of 13 s and a landmark sweep of 8 s,
 * then a form-field sweep that ran to its cap in 114 s, a graphic sweep that took the rest, and nothing left for link, list and frame.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SWEEP_ORDER, sweepBudget } from "./sweep-budget.ts";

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
