import { strict as assert } from "node:assert";
import { test } from "@rstest/core";

import { LEAF_SWEEP_TYPES, forwardWalkAfter, shouldRecoverSilence } from "./sweep-walk-plan.ts";

test("a leaf sweep anchored at the end: exhausted gives the tail check, cap gives the walk from the top", () => {
  for (const type of LEAF_SWEEP_TYPES) {
    assert.equal(forwardWalkAfter({ type, prevStop: "exhausted", anchoredAtEnd: true, found: 0 }), "tail", type);
    assert.equal(forwardWalkAfter({ type, prevStop: "cap", anchoredAtEnd: true, found: 0 }), "fromTop", type);
    for (const prevStop of ["deadline", "error", "leftSite", "silent", "focusModeStuck", "channelReset"]) {
      assert.equal(forwardWalkAfter({ type, prevStop, anchoredAtEnd: true, found: 0 }), "fromHere", `${type} ${prevStop}`);
    }
  }
});

test("a container always walks forward from where the caret is", () => {
  for (const type of ["landmark", "list", "frame"]) {
    for (const prevStop of ["exhausted", "cap", "deadline"]) {
      assert.equal(forwardWalkAfter({ type, prevStop, anchoredAtEnd: true, found: 0 }), "fromHere");
    }
  }
});

test("a leaf sweep that did not anchor at the end walks forward from where the caret is", () => {
  assert.equal(forwardWalkAfter({ type: "link", prevStop: "exhausted", anchoredAtEnd: false, found: 0 }), "fromHere");
});

test("a silence is recovered only when no step was taken and no row found", () => {
  assert.equal(shouldRecoverSilence({ prevStop: "silent", prevSteps: 0, found: 0 }), true);
  assert.equal(shouldRecoverSilence({ prevStop: "silent", prevSteps: 3, found: 3 }), false);
  assert.equal(shouldRecoverSilence({ prevStop: "silent", prevSteps: 0, found: 2 }), false);
  assert.equal(shouldRecoverSilence({ prevStop: "exhausted", prevSteps: 0, found: 0 }), false);
});

test("A11-804: a budget stop gives the walk from the top for heading, graphic and link, and fromHere for a form field", () => {
  for (const type of ["heading", "graphic", "link"]) {
    assert.equal(forwardWalkAfter({ type, prevStop: "budget", anchoredAtEnd: true, found: 0 }), "fromTop", type);
    assert.equal(forwardWalkAfter({ type, prevStop: "budget", anchoredAtEnd: false, found: 0 }), "fromHere", `${type} not anchored`);
  }
  assert.equal(forwardWalkAfter({ type: "formField", prevStop: "budget", anchoredAtEnd: true, found: 0 }), "fromHere");
  assert.equal(forwardWalkAfter({ type: "formField", prevStop: "budget", anchoredAtEnd: false, found: 0 }), "fromHere");
  assert.equal(forwardWalkAfter({ type: "formField", prevStop: "cap", anchoredAtEnd: true, found: 0 }), "fromTop");
  for (const type of ["landmark", "list", "frame"]) assert.equal(forwardWalkAfter({ type, prevStop: "budget", anchoredAtEnd: true, found: 0 }), "fromHere", type);
});
