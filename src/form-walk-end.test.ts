/** THE END OF A FORM-FIELD WALK, PURE — A11-749. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { formWalkEnd, MAX_CONSECUTIVE_REPEATS, type FormWalkTracker } from "./capture-pure.ts";

const fresh = (): FormWalkTracker => ({ previous: "", repeats: 0 });
const hear = (tracker: FormWalkTracker, announced: string, times: number) => {
  let last = null;
  for (let i = 0; i < times; i += 1) last = formWalkEnd(announced, tracker);
  return last;
};

test("NVDA's \"no next form field\" is the end, and so is \"no previous form field\"", () => {
  assert.equal(formWalkEnd("no next form field", fresh()), "exhausted");
  assert.equal(formWalkEnd("No previous form field", fresh()), "exhausted");
});

test("an empty announcement is silence", () => {
  assert.equal(formWalkEnd("", fresh()), "silent");
});

test("two, and one fewer than the limit, identical announcements in a row go on", () => {
  assert.equal(hear(fresh(), "Add to basket, button", 2), null);
  assert.equal(hear(fresh(), "Add to basket, button", MAX_CONSECUTIVE_REPEATS - 1), null);
});

test("the limit's worth of identical announcements in a row is a repeat", () => {
  assert.equal(hear(fresh(), "Add to basket, button", MAX_CONSECUTIVE_REPEATS), "repeat");
});

test("a different announcement in between resets the count", () => {
  const tracker = fresh();
  hear(tracker, "Add to basket, button", MAX_CONSECUTIVE_REPEATS - 1);
  assert.equal(formWalkEnd("Email, edit", tracker), null);
  assert.equal(hear(tracker, "Add to basket, button", MAX_CONSECUTIVE_REPEATS - 1), null);
});

test("a field named \"No more emails\" is not the end", () => {
  assert.equal(formWalkEnd("No more emails, check box, not checked", fresh()), null);
});
