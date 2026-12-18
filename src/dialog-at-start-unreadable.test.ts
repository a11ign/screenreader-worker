// A11-698: a modal read that throws is "unreadable", never "no modal": the reset must not anchor at the document.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { FOCUS_RESET_EXPRESSION } from "./browser-session.ts";

function run(querySelectorAll: () => unknown[]) {
  let anchored = 0;
  const body = { firstChild: null, insertBefore: () => { anchored += 1; } };
  const document = {
    body, activeElement: body, querySelectorAll,
    createElement: () => ({ setAttribute: () => undefined, focus: () => undefined, blur: () => undefined, remove: () => undefined }),
    addEventListener: () => undefined, removeEventListener: () => undefined,
  };
  const value = JSON.parse(JSON.stringify(vm.runInNewContext(FOCUS_RESET_EXPRESSION, { document, window: {} })));
  return { value, anchored };
}

test("a modal read that throws reports scope unreadable and moves no anchor", () => {
  const { value, anchored } = run(() => { throw new Error("closest failed"); });
  assert.equal(value.scope, "unreadable");
  assert.equal(value.startMoved, false);
  assert.equal(anchored, 0);
});

test("a readable page with no modal still anchors at the document", () => {
  const { value, anchored } = run(() => []);
  assert.equal(value.scope, "document");
  assert.equal(anchored, 1);
});
