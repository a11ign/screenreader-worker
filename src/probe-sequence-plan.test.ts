/**
 * A11-693: the caret is anchored at the document's end before the FIRST probe, so the structure sweep's list does
 * not depend on where the read-through stopped.
 *
 * `capture-probes.ts` is not driven here (it needs NVDA). The decision is `probeSequencePlan`, in `capture-pure.ts`;
 * the model below is `collectByType`'s list shape, pure, built from vitacost's own heading record's shape: 105
 * headings, the backward walk meeting the forward one at `prevCount` 89 on one pass and 70 on the other.
 */
import { test } from "@rstest/core";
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

// --- `runProbeSequence` itself, driven over a recording seam (no NVDA) -------------------------------------------------

import { runProbeSequence, type ProbeSequenceIo } from "./capture-probes.ts";

type Calls = string[];

/** A seam that records what `runProbeSequence` did, in order. `restoredFrom` is what the focus restore reports. */
function recorder(calls: Calls, restoredFrom: string | null): ProbeSequenceIo {
  return {
    establishBrowseMode: async () => { calls.push("establish-browse-mode"); },
    anchorCaretAtEnd: async (before) => { calls.push(`anchor-caret(before ${before})`); },
    markPageState: async () => null,
    restoreFocusBeforeSweeps: async () => { calls.push("restore"); return restoredFrom; },
  };
}

async function run(probeOrder: string | undefined, restoredFrom: string | null): Promise<Calls> {
  const calls: Calls = [];
  const diag = { mark: () => undefined, sinceStart: () => 0 } as unknown as Parameters<typeof runProbeSequence>[0]["diag"];
  await runProbeSequence({
    probeOrder, diag, observed: {},
    runSweep: async () => { calls.push("SWEEP"); },
    runFocus: async () => { calls.push("FOCUS"); },
  }, recorder(calls, restoredFrom));
  return calls;
}

test("the caret is anchored after the restore and before the first probe, and browse mode is re-established before the second", async () => {
  assert.deepEqual(await run(undefined, null), ["restore", "anchor-caret(before sweep)", "SWEEP", "establish-browse-mode", "FOCUS"]);
});

test("the focus-first order anchors before its first probe too", async () => {
  assert.deepEqual(await run("focus-first", null), ["restore", "anchor-caret(before focus)", "FOCUS", "establish-browse-mode", "SWEEP"]);
});

test("when a focus restore ran, which anchors by itself, there is no second anchor", async () => {
  assert.deepEqual(await run(undefined, "frame"), ["restore", "SWEEP", "establish-browse-mode", "FOCUS"]);
});
