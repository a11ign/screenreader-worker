/**
 * The focus reset puts the walk at the document start on EVERY pass, whether or not a modal dialog is open (A11-724, the Owner's 04:45 decision).
 * Run in `node:vm` over a fake document: the anchor goes in body's first child, never in a dialog.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import vm from "node:vm";

import { FOCUS_RESET_EXPRESSION } from "./browser-session.ts";

function run({ modalOpen, focusInside }: { modalOpen: boolean; focusInside: boolean }) {
  const inserted: string[] = [];
  const dialog = { id: "dialog", firstChild: null, insertBefore: () => { inserted.push("dialog"); } };
  const body = { id: "body", firstChild: null, insertBefore: () => { inserted.push("body"); } };
  const held = focusInside ? { blur: () => undefined, id: "Close" } : body;
  const document = {
    body, activeElement: held,
    // A page that a rule looking for an open modal WOULD find one on; the reset must not ask.
    querySelectorAll: () => (modalOpen ? [dialog] : []),
    createElement: () => ({ setAttribute: () => undefined, focus: () => undefined, blur: () => undefined, remove: () => undefined }),
    addEventListener: () => undefined, removeEventListener: () => undefined,
  };
  const value = JSON.parse(JSON.stringify(vm.runInNewContext(FOCUS_RESET_EXPRESSION, { document, window: {} })));
  return { value, inserted };
}

test("with a modal open the anchor goes at the document start, not in the dialog", () => {
  const { value, inserted } = run({ modalOpen: true, focusInside: true });
  assert.deepEqual(inserted, ["body"]);
  assert.equal(value.scope, "document");
  assert.equal(value.blurred, true, "the control a probe left focused is still blurred");
});

test("with no modal open it is the same: one rule on every pass", () => {
  const { value, inserted } = run({ modalOpen: false, focusInside: false });
  assert.deepEqual(inserted, ["body"]);
  assert.equal(value.scope, "document");
});
