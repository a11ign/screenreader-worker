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

test("A11-1250: an empty walk of a page that may hold the type is asked again from the top, a landmark sweep too", () => {
  const walk = { prevStop: "exhausted", anchoredAtEnd: true, found: 0, mayHold: true };
  for (const type of LEAF_SWEEP_TYPES) assert.equal(forwardWalkAfter({ ...walk, type }), "fromTop", type);
  assert.equal(forwardWalkAfter({ ...walk, type: "landmark", anchoredAtEnd: false }), "fromTop");
  for (const type of ["list", "frame"]) assert.equal(forwardWalkAfter({ ...walk, type, anchoredAtEnd: false }), "fromHere", type);
});

test("A11-1250: a walk that found something, ended another way, or has nothing to find keeps its walk", () => {
  const walk = { type: "landmark", prevStop: "exhausted", anchoredAtEnd: false, found: 0, mayHold: true };
  assert.equal(forwardWalkAfter({ ...walk, found: 1 }), "fromHere");
  assert.equal(forwardWalkAfter({ ...walk, mayHold: false }), "fromHere");
  for (const stop of ["cap", "budget", "deadline", "error"]) assert.equal(forwardWalkAfter({ ...walk, prevStop: stop }), "fromHere", stop);
  assert.equal(forwardWalkAfter({ ...walk, type: "formField", anchoredAtEnd: true, found: 1 }), "tail");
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
