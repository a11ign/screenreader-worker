/**
 * A11-693: the caret is anchored at the document's end before the FIRST probe, so the structure sweep's list does
 * not depend on where the read-through stopped.
 *
 * `capture-probes.ts` is not driven here (it needs NVDA). The decision is `probeSequencePlan`, in `capture-pure.ts`;
 * the model below is `collectByType`'s list shape, pure, built from vitacost's own heading record's shape: 105
 * headings, the backward walk meeting the forward one at `prevCount` 89 on one pass and 70 on the other.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { probeSequencePlan } from "./capture-pure.ts";

test("the first step of the default order is anchored and the second re-establishes browse mode", () => {
  assert.deepEqual(probeSequencePlan(["sweep", "focus"]), ["anchor-caret", "establish-browse-mode"]);
});

test("the first step of the focus-first order is anchored too", () => {
  assert.deepEqual(probeSequencePlan(["focus", "sweep"]), ["anchor-caret", "establish-browse-mode"]);
});

test("no step is left without a preparation", () => {
  for (const sequence of [["sweep", "focus"], ["focus", "sweep"], ["sweep"]]) {
    const plan = probeSequencePlan(sequence);
    assert.equal(plan.length, sequence.length);
    assert.ok(plan.every((p) => p === "anchor-caret" || p === "establish-browse-mode"));
  }
});

/** The sweep's list, as `collectByType` builds it: reverse(every element before the caret), then every element after. */
function sweepList(documentOrder: string[], caretAt: number): { list: string[]; prevCount: number } {
  const before = documentOrder.slice(0, caretAt);
  return { list: [...before.reverse(), ...documentOrder.slice(caretAt)], prevCount: before.length };
}

const HEADINGS = Array.from({ length: 105 }, (_, i) => `heading ${i + 1}`);

test("two caret positions mid-page list the same headings in a different order (vitacost, prevCount 89 against 70)", () => {
  const pass1 = sweepList(HEADINGS, 89), pass2 = sweepList(HEADINGS, 70);
  assert.equal(pass1.prevCount, 89);
  assert.deepEqual([...pass1.list].sort(), [...pass2.list].sort());
  assert.notDeepEqual(pass1.list, pass2.list);
});

test("from the document's end both passes list the headings in the same order", () => {
  assert.deepEqual(sweepList(HEADINGS, HEADINGS.length).list, sweepList(HEADINGS, HEADINGS.length).list);
  assert.equal(sweepList(HEADINGS, HEADINGS.length).list[0], "heading 105");
});
