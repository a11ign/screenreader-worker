/** WHAT THE CONFIGURED PASS KNOWS ABOUT NVDA'S MODE (A11-773, A11-852), driven through its seams, no guidepup. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import {
  guardedAdvance, decideEscape, fillInFocusMode, DEEP_ACTIVE_ELEMENT_EXPRESSION,
  type FillSeams, type ModeMemory, type WalkFocusSeams,
} from "./configured-walk-focus.ts";
import type { FocusDescriptor, InputEntry } from "./browse-mode-guard.ts";

const typing = { hasFocus: true, crossOrigin: false, tag: "input", type: "text", role: null, editable: true };
const onButton = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };
const entry: InputEntry = { field: "input[text] q", frame: "main", event: "input", inputType: "insertText", data: "f", window: null };

function seams(over: Partial<WalkFocusSeams> = {}) {
  const log = { marks: [] as Array<[string, Record<string, unknown>]> };
  const base: WalkFocusSeams = {
    press: async () => "Search the site, edit, blank",
    typed: () => [],
    mark: (event, fields) => { log.marks.push([event, fields]); },
    ...over,
  };
  return { base, log };
}

test("landing sends nothing: the advance has no key but its press, and marks nothing", async () => {
  const { base, log } = seams();
  assert.equal(await guardedAdvance("formFill", base)("formFill"), "Search the site, edit, blank");
  assert.deepEqual(log.marks, []);
});

const decide = (focus: FocusDescriptor, node: number | null, memory: ModeMemory) =>
  decideEscape(async () => focus, async () => node, memory);

test("Escape is sent for a field NVDA is not known to be in browse mode on, and not for one it is", async () => {
  assert.equal((await decide(typing, 3, { browseOn: null })).send, true);
  assert.equal((await decide(typing, 3, { browseOn: 4 })).send, true);
  assert.deepEqual(await decide(typing, 3, { browseOn: 3 }), { verdict: "types", send: false, alreadyBrowse: true, node: 3 });
});

test("when unsure, Escape is sent: an unknown focus, or a field with no readable node", async () => {
  assert.equal((await decide(null, 3, { browseOn: 3 })).send, true);
  assert.equal((await decide(typing, null, { browseOn: null })).send, true);
  assert.equal((await decideEscape(async () => typing, async () => { throw new Error("no page"); }, { browseOn: null })).send, true);
});

test("a clear focus sends nothing and forgets the field", async () => {
  assert.deepEqual(await decide(onButton, 3, { browseOn: 3 }), { verdict: "clear", send: false, alreadyBrowse: false, node: null });
});

function fillSeams(over: Partial<FillSeams> = {}) {
  const log: string[] = [];
  const base: FillSeams = {
    toggle: async () => { log.push("toggle"); },
    readDocumentOrigin: async () => 1,
    readNodeId: async () => 3,
    returnToTop: async () => { log.push("top"); },
    mark: (event, fields) => { log.push(`${event}:${String(fields.via)}`); },
    ...over,
  };
  return { base, log };
}

test("keystrokes that throw still leave focus mode by the toggle, and the field is remembered", async () => {
  const { base, log } = fillSeams();
  const memory: ModeMemory = { browseOn: null };
  await assert.rejects(fillInFocusMode("formFill", async () => { throw new Error("key lost"); }, base, memory));
  assert.deepEqual(log, ["toggle", "toggle", "top", "formFillFocusExit:toggle", "formFillBrowseRestored:toggle"]);
  assert.equal(memory.browseOn, 3);
});

test("an unreadable document origin still leaves by the toggle", async () => {
  const { base, log } = fillSeams({ readDocumentOrigin: async () => { throw new Error("no page"); } });
  await fillInFocusMode("formFill", async () => undefined, base, { browseOn: null });
  assert.deepEqual(log.slice(0, 2), ["toggle", "toggle"]);
});

test("a toggle out that fails is marked as no exit, and nothing is remembered", async () => {
  let toggles = 0;
  const { base, log } = fillSeams({ toggle: async () => { toggles += 1; if (toggles === 2) throw new Error("timeout"); } });
  const memory: ModeMemory = { browseOn: 9 };
  assert.equal(await fillInFocusMode("formFill", async () => undefined, base, memory), true);
  assert.deepEqual(log, ["top", "formFillFocusExit:none", "formFillBrowseRestored:none"]);
  assert.equal(memory.browseOn, null);
});

test("the node asked about is the deep active element, through a shadow root and a frame", () => {
  const field = { id: "field" };
  const frame = { contentDocument: { activeElement: field } };
  const host = { shadowRoot: { activeElement: frame } };
  const run = new Function("document", `return ${DEEP_ACTIVE_ELEMENT_EXPRESSION};`);
  assert.equal(run({ activeElement: host }), field);
  assert.equal(run({ activeElement: field }), field);
});

test("the first typed key stops the walk: later presses are not sent", async () => {
  let presses = 0;
  let typedNow: InputEntry[] = [];
  const { base, log } = seams({ press: async () => { presses += 1; typedNow = [entry]; return "x"; }, typed: () => typedNow });
  const advance = guardedAdvance("configuredSubmit", base);
  await advance("configuredSubmit");
  assert.equal(advance.typedStop()?.length, 1);
  await advance("configuredSubmit");
  assert.equal(presses, 1);
  assert.deepEqual(log.marks, [["configuredWalkTyped", { where: "configuredSubmit", step: 1, entries: 1 }]]);
});

test("a typed key stops every walk that shares the latch, not only its own", async () => {
  let presses = 0;
  let typedNow: InputEntry[] = [];
  const latch = { entries: null as InputEntry[] | null };
  const { base } = seams({ press: async () => { presses += 1; typedNow = [entry]; return "x"; }, typed: () => typedNow });
  await guardedAdvance("formFill", base, latch)("formFill");
  const later = guardedAdvance("configuredSubmit", base, latch);
  assert.equal(await later("configuredSubmit"), "");
  assert.equal(presses, 1);
  assert.equal(later.typedStop()?.length, 1);
});
