/**
 * The tab order is a CYCLE, and detecting the wrap is what makes the 150-stop cap a fallback rather
 * than the usual answer.
 *
 * Before this, the cap was 12 and `truncated` meant "hit the cap" — which on real pages was ALWAYS
 * true. Measured 2026-08-24 across 77 real pages: the focus probe truncated on 77 of them, coverage
 * was 924 stops against 6,887 focusable elements (13.4%), and 2.1.1, 2.1.2, 2.4.1 and 2.4.3 came back
 * `cantTell` on almost every page as a result. No corpus page has more than 22 focusable elements, so
 * nothing in the corpus could have shown it.
 *
 * `capture-core.ts` needs real NVDA on Windows and has no local test. This function is pure, which is
 * exactly the part that can be tested here — and the ambiguity it resolves is one this project has
 * already paid for once, in a sweep that reported 5 graphics of 66 because four avatars announced
 * identically.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

// capture-core is plain .mjs, deliberately: it runs under bare node on the worker.
// capture-pure, not capture-core — see known-gaps §12: capture-core imports guidepup, which throws at
// module scope on any host without a screen reader, so this file died on CI while passing on a Mac.
import { focusOrderCycled } from "./capture-pure.ts";

const stops = (...phrases: string[]) => phrases;

test("a wrap back to the opening controls is a cycle", () => {
  assert.equal(focusOrderCycled(stops("a", "b", "c", "d", "e", "a", "b", "c")), true);
});

test("ONE repeated phrase is not a cycle — that ambiguity cost 61 graphics once", () => {
  // Four avatars with identical alt text announce identically. If a single match ended the probe, a page
  // whose second control sounds like its first would report a tab order of two.
  assert.equal(focusOrderCycled(stops("a", "b", "c", "d", "e", "a")), false);
  assert.equal(focusOrderCycled(stops("a", "b", "c", "d", "e", "a", "b")), false);
});

test("the recurrence must be IN ORDER, not merely present", () => {
  // The opening phrases reappearing shuffled is a page that reuses labels, not a wrap.
  assert.equal(focusOrderCycled(stops("a", "b", "c", "d", "e", "c", "a", "b")), false);
});

test("a short tab order cannot be mistaken for a cycle", () => {
  // Fewer stops than two confirmations means there is nothing to confirm against. A three-control page
  // whose controls all announce the same must not read as "we walked the whole page".
  assert.equal(focusOrderCycled(stops("a", "a", "a")), false);
  assert.equal(focusOrderCycled(stops()), false);
  assert.equal(focusOrderCycled(stops("a")), false);
});

test("a page walked exactly once, with no wrap, is NOT complete", () => {
  // The case that must stay `truncated`: we stopped because we ran out of budget, not because we
  // returned to the start. Reporting this as complete would assert a clean pass on unexamined content.
  assert.equal(focusOrderCycled(stops("a", "b", "c", "d", "e", "f", "g", "h")), false);
});

// crates.io, round two's f1 record (announcement-emulator, agreement-round-2): stops 0 to 5, a later page stop, then the
// return to the search field, which reads `selected parser`, and the two stops after it.
const CRATES_FIRST_LAP = [
  "Search, edit, focused, required, parser",
  "Search, button, focused",
  "Change color scheme. Current: system, button, focused, collapsed",
  "Log in with Git Hub, button, focused",
  "Relevance, button, focused, collapsed",
  "parser, link, focused, linked",
  "crates dot io, link, focused, linked",
];
const CRATES_RETURN = [
  "Search, edit, focused, required, selected parser",
  "Search, button, focused",
  "Change color scheme. Current: system, button, focused, collapsed",
];

test("a returning stop whose state words differ still ends the lap (crates.io, A11-682)", () => {
  assert.equal(focusOrderCycled([...CRATES_FIRST_LAP, ...CRATES_RETURN]), true);
});

test("a returning stop with the first's name whose next stops differ is not a lap", () => {
  assert.equal(focusOrderCycled([...CRATES_FIRST_LAP, CRATES_RETURN[0]!, "Search, button, focused", "Something else, link"]), false);
});

test("the same name with a different control is not a lap: `Search, edit` then `Search, button`", () => {
  const first = ["Search, edit, focused", "Search, button, focused", "Help, link", "x, link", "y, link"];
  assert.equal(focusOrderCycled([...first, "Search, button, focused", "Search, edit, focused", "Help, link"]), false);
});
