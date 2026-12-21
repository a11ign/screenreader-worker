/** THE GUARDED ADVANCE OF THE CONFIGURED PASS (A11-773), driven through its seams, no guidepup. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { guardedAdvance, type WalkFocusSeams } from "./configured-walk-focus.ts";
import type { InputEntry } from "./browse-mode-guard.ts";

const typing = { hasFocus: true, crossOrigin: false, tag: "input", type: "text", role: null, editable: true };
const onButton = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };
const entry: InputEntry = { field: "input[text] q", frame: "main", event: "input", inputType: "insertText", data: "f", window: null };

function seams(over: Partial<WalkFocusSeams> & { announce?: string } = {}) {
  const log = { escapes: 0, marks: [] as Array<[string, Record<string, unknown>]> };
  const base: WalkFocusSeams = {
    press: async () => over.announce ?? "Search the site, edit, blank",
    readFocus: async () => typing,
    readFocusedName: async () => "Search the site",
    escape: async () => { log.escapes += 1; },
    typed: () => [],
    mark: (event, fields) => { log.marks.push([event, fields]); },
    ...over,
  };
  return { base, log };
}

test("landing on the focused text field sends Escape and marks it", async () => {
  const { base, log } = seams();
  await guardedAdvance("configuredSubmit", base)("configuredSubmit");
  assert.equal(log.escapes, 1);
  assert.deepEqual(log.marks, [["configuredWalkFocusExit", { where: "configuredSubmit", step: 1, verdict: "types", name: "Search the site", landedOnFocus: true, sent: true }]]);
});

test("landing on another control while focus is in the field sends no Escape", async () => {
  const { base, log } = seams({ announce: "Exact match, check box, not checked" });
  await guardedAdvance("formFill", base)("formFill");
  assert.equal(log.escapes, 0);
  assert.deepEqual(log.marks.map(([, f]) => [f.landedOnFocus, f.sent]), [[false, false]]);
});

test("a clear focus sends nothing and marks nothing", async () => {
  const { base, log } = seams({ readFocus: async () => onButton });
  await guardedAdvance("formFill", base)("formFill");
  assert.deepEqual([log.escapes, log.marks], [0, []]);
});

test("an unknown focus sends nothing and says so", async () => {
  const { base, log } = seams({ readFocus: async () => { throw new Error("no page"); } });
  await guardedAdvance("formFill", base)("formFill");
  assert.equal(log.escapes, 0);
  assert.deepEqual(log.marks.map(([, f]) => [f.verdict, f.sent]), [["unknown", false]]);
});

test("a name that cannot be read sends nothing", async () => {
  const { base, log } = seams({ readFocusedName: async () => null });
  await guardedAdvance("formFill", base)("formFill");
  assert.equal(log.escapes, 0);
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
