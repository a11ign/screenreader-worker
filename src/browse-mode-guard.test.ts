/**
 * A CAPTURE NEVER TYPES INTO THE PAGE (A11-702): the pure half of the guard, and `ensureBrowseMode` against a fake
 * NVDA and a fake page. The live half (a real Chromium) is `browse-mode-guard-cdp.test.ts`.
 */
import { strict as assert } from "node:assert";
import { test } from "@rstest/core";

import {
  ensureBrowseMode, focusTypesIntoPage, modeAnnounced, unexpectedInput, pageTypedIntoMessage,
  type BrowseModeIo, type FocusDescriptor,
} from "./browse-mode-guard.ts";

const focus = (over: Partial<NonNullable<FocusDescriptor>>): FocusDescriptor => ({
  hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false, ...over,
});

test("focusTypesIntoPage: every kind NVDA passes a key through on", () => {
  for (const type of ["", "text", "search", "email", "url", "tel", "password", "number"]) {
    assert.equal(focusTypesIntoPage(focus({ tag: "input", type })), "types", `input[${type}]`);
  }
  for (const over of [{ tag: "textarea" }, { tag: "select" }, { tag: "div", editable: true },
    { tag: "div", role: "textbox" }, { tag: "div", role: "searchbox" }, { tag: "div", role: "combobox" },
    { tag: "div", role: "spinbutton" }, { tag: "div", role: "slider" }, { tag: "div", role: "application" }]) {
    assert.equal(focusTypesIntoPage(focus(over)), "types", JSON.stringify(over));
  }
});

test("focusTypesIntoPage: buttons, links, checkboxes and the body are clear; no answer and cross-origin are unknown", () => {
  for (const over of [{ tag: "body" }, { tag: "a" }, { tag: "button" }, { tag: "input", type: "checkbox" }, { tag: "input", type: "submit" }]) {
    assert.equal(focusTypesIntoPage(focus(over)), "clear", JSON.stringify(over));
  }
  assert.equal(focusTypesIntoPage(null), "unknown");
  assert.equal(focusTypesIntoPage(focus({ crossOrigin: true, tag: null })), "unknown");
});

test("modeAnnounced reads the LAST mode NVDA said", () => {
  assert.equal(modeAnnounced(["Browse mode"]), "browse");
  assert.equal(modeAnnounced(["focus mode", "Browse mode"]), "browse");
  assert.equal(modeAnnounced(["Focus mode"]), "focus");
  assert.equal(modeAnnounced(["Search, edit"]), null);
  assert.equal(modeAnnounced([]), null);
});

/** A fake page and NVDA. NVDA is silent by default (its default gives the mode as a sound). */
function world({ startFocus, said = null, blurClearsFocus = true }: {
  startFocus: FocusDescriptor; said?: "browse" | "focus" | null; blurClearsFocus?: boolean;
}) {
  const state = { focus: startFocus, calls: [] as string[] };
  const io: BrowseModeIo = {
    readFocus: async () => { state.calls.push("read"); return state.focus; },
    blur: async () => { state.calls.push("blur"); if (blurClearsFocus) state.focus = focus({}); },
    escape: async () => { state.calls.push("escape"); },
    spokenMode: async () => said,
  };
  return { state, io };
}

test("a held Escape is not sent and not recorded as sent (A11-820)", async () => {
  const { state, io } = world({ startFocus: focus({ tag: "input", type: "search" }) });
  const check = await ensureBrowseMode({ ...io, holdEscape: async () => true });
  assert.equal(check.escaped, false);
  assert.equal(check.established, true);
  assert.deepEqual(state.calls.filter((c) => c !== "read"), ["blur"]);
});

test("a silent NVDA with focus clear: established by focus, and nothing is pressed", async () => {
  const { state, io } = world({ startFocus: focus({}) });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, true);
  assert.equal(check.decidedBy, "focus");
  assert.deepEqual(check.nvdaSaid, []);
  assert.deepEqual(state.calls.filter((c) => c !== "read"), [], "no blur, no Escape, and the io has no NVDA key at all");
});

test("the 18150 case: focus in the search field -> blurred BEFORE Escape, then established", async () => {
  const { state, io } = world({ startFocus: focus({ tag: "input", type: "search" }) });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, true);
  assert.equal(check.blurred, true);
  assert.equal(check.escaped, true);
  assert.deepEqual(state.calls.filter((c) => c !== "read"), ["blur", "escape"], "Escape alone clears a search field");
});

test("NVDA said focus mode: not established, and the mark says speech decided", async () => {
  const { io } = world({ startFocus: focus({}), said: "focus" });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, false);
  assert.equal(check.decidedBy, "focus+speech");
  assert.deepEqual(check.nvdaSaid, ["focus"]);
});

test("NVDA said browse mode: established, decided by focus+speech", async () => {
  const { io } = world({ startFocus: focus({}), said: "browse" });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, true);
  assert.equal(check.decidedBy, "focus+speech");
});

test("focus still in an editable after the blur: not established", async () => {
  const { io } = world({ startFocus: focus({ tag: "input", type: "text" }), blurClearsFocus: false });
  const check = await ensureBrowseMode(io);
  assert.equal(check.focusAfter, "types");
  assert.equal(check.established, false);
});

test("the page not answering, or a throwing seam: not established, and never thrown", async () => {
  const { io } = world({ startFocus: null });
  assert.equal((await ensureBrowseMode({ ...io, readFocus: async () => null })).established, false);
  assert.equal((await ensureBrowseMode({ ...io, blur: async () => { throw new Error("socket"); }, readFocus: async () => focus({ tag: "textarea" }) })).established, false);
});

test("a speech read that throws does not block when focus is clear", async () => {
  const { io } = world({ startFocus: focus({}) });
  assert.equal((await ensureBrowseMode({ ...io, spokenMode: async () => { throw new Error("log"); } })).established, true);
});

test("the mark callback receives every check, established or not", async () => {
  const seen: boolean[] = [];
  const { io } = world({ startFocus: focus({ tag: "textarea" }), blurClearsFocus: false });
  await ensureBrowseMode(io, (check) => seen.push(check.established));
  assert.deepEqual(seen, [false]);
});

test("unexpectedInput keeps only entries outside a typing window; ", () => {
  const entry = (window: string | null) => ({ field: "input[search]", frame: "", event: "input", inputType: "insertText", data: "H", window });
  assert.deepEqual(unexpectedInput([entry(null), entry("formFill")]), [entry(null)]);
  assert.deepEqual(unexpectedInput([]), []);
  assert.match(pageTypedIntoMessage([entry(null)]), /typed "H" into input\[search\].*never types into the page/);
});

test("A11-882: with the keyboard required, a clear focus in a document without it is not established, and says why", async () => {
  const io = { readFocus: async () => focus({ hasFocus: false }), blur: async () => undefined, escape: async () => undefined };
  const required = await ensureBrowseMode(io, undefined, { requireKeyboard: true });
  assert.equal(required.established, false);
  assert.match(required.why!, /did not hold the keyboard/);
  const notRequired = await ensureBrowseMode(io);
  assert.equal(notRequired.established, true);
  assert.equal("why" in notRequired, false);
});
