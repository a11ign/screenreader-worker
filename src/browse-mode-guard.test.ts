/**
 * A CAPTURE NEVER TYPES INTO THE PAGE (A11-702): the pure half of the guard, and `ensureBrowseMode` against a fake
 * NVDA and a fake page. The live half (a real Chromium) is `browse-mode-guard-cdp.test.ts`.
 */
import { strict as assert } from "node:assert";
import test from "node:test";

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

/** A fake page and NVDA: `mode` flips on each toggle and NVDA says so, unless `silent`. */
function world({ startFocus, startMode, silent = false, blurClearsFocus = true }: {
  startFocus: FocusDescriptor; startMode: "browse" | "focus"; silent?: boolean; blurClearsFocus?: boolean;
}) {
  const state = { focus: startFocus, mode: startMode, calls: [] as string[] };
  const io: BrowseModeIo = {
    readFocus: async () => { state.calls.push("read"); return state.focus; },
    blur: async () => { state.calls.push("blur"); if (blurClearsFocus) state.focus = focus({}); },
    escape: async () => { state.calls.push("escape"); },
    toggleMode: async () => {
      state.calls.push("toggle");
      state.mode = state.mode === "browse" ? "focus" : "browse";
      return silent ? [] : [state.mode === "browse" ? "Browse mode" : "Focus mode"];
    },
  };
  return { state, io };
}

test("the 18150 case: focus in the search field, NVDA in focus mode -> blurred, escaped, browse mode, established", async () => {
  const { state, io } = world({ startFocus: focus({ tag: "input", type: "search" }), startMode: "focus" });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, true);
  assert.equal(check.blurred, true);
  assert.equal(check.escaped, true);
  assert.deepEqual(state.calls.filter((c) => c !== "read"), ["blur", "escape", "toggle"], "blur BEFORE Escape: Escape alone clears a search field");
});

test("already in browse mode: the first toggle says focus mode, the second says browse mode, established, no blur", async () => {
  const { state, io } = world({ startFocus: focus({}), startMode: "browse" });
  const check = await ensureBrowseMode(io);
  assert.equal(check.established, true);
  assert.equal(check.blurred, false);
  assert.deepEqual(check.nvdaSaid, ["focus", "browse"]);
  assert.equal(state.mode, "browse");
});

test("NVDA silent: not established", async () => {
  const { io } = world({ startFocus: focus({}), startMode: "browse", silent: true });
  assert.equal((await ensureBrowseMode(io)).established, false);
});

test("focus still in an editable after the blur: not established", async () => {
  const { io } = world({ startFocus: focus({ tag: "input", type: "text" }), startMode: "focus", blurClearsFocus: false });
  const check = await ensureBrowseMode(io);
  assert.equal(check.focusAfter, "types");
  assert.equal(check.established, false);
});

test("the page not answering, or a throwing seam: not established, and never thrown", async () => {
  const { io } = world({ startFocus: null, startMode: "browse" });
  assert.equal((await ensureBrowseMode({ ...io, readFocus: async () => null })).established, false);
  assert.equal((await ensureBrowseMode({ ...io, toggleMode: async () => { throw new Error("socket"); } })).established, false);
});

test("the mark callback receives every check, established or not", async () => {
  const seen: boolean[] = [];
  const { io } = world({ startFocus: focus({}), startMode: "browse", silent: true });
  await ensureBrowseMode(io, (check) => seen.push(check.established));
  assert.deepEqual(seen, [false]);
});

test("unexpectedInput keeps only entries outside a typing window; an unreadable log is null, not empty", () => {
  const entry = (window: string | null) => ({ field: "input[search]", frame: "", event: "input", inputType: "insertText", data: "H", window });
  assert.deepEqual(unexpectedInput([entry(null), entry("formFill")]), [entry(null)]);
  assert.deepEqual(unexpectedInput([]), []);
  assert.equal(unexpectedInput(undefined), null);
  assert.match(pageTypedIntoMessage([entry(null)]), /typed "H" into input\[search\].*never types into the page/);
});
