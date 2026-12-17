/**
 * WHAT THE DISCLOSURE PROBE OPENS, IT CLOSES — A11-589.
 *
 * On caselaw.nationalarchives.gov.uk/search the sweep pressed "Apply filters, button, collapsed", left the filter
 * panel open, and the Tab walk that followed was of a page no visitor was shown: 43 of 150 stops agreed with the
 * emulator, against 95 of 150 with the panel open for both.
 *
 * The probe is driven through its `io`, so these run the real press-and-close sequence against a fake page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  alreadyClosedAgain, disclosureRestore, enterOnlyFocuses, leftOpenBeforeWalk, mayPressToClose,
} from "./capture-pure.ts";
import { probeDisclosure, type DisclosureIo } from "./capture-probes.ts";

const CLOSED = "Apply filters, button, collapsed";
const OPEN = "Hide filters, button, focused, expanded";
const CLOSED_AGAIN = "Apply filters, button, focused, collapsed";

type Entry = { control: string; after: string | null; restored?: boolean | null; restoreError?: string; error?: string };

/** A page whose focus reads `reads[n]` after the n-th press; a press beyond the list throws. */
function fakePage(reads: (string | Error)[]) {
  let presses = 0;
  const io: DisclosureIo = {
    press: async () => {
      presses += 1;
      if (presses > reads.length) throw new Error("act timed out");
      return "";
    },
    readFocus: async () => {
      const read = reads[presses - 1];
      if (read instanceof Error) throw read;
      return read;
    },
  };
  return { io, presses: () => presses };
}

async function probe(control: string, reads: (string | Error)[]) {
  const page = fakePage(reads);
  const interaction = { stateChanges: [] as Entry[], sweepLog: [] as string[] };
  await probeDisclosure(control, { interaction }, page.io);
  return { presses: page.presses(), entry: interaction.stateChanges[0], entries: interaction.stateChanges.length };
}

test("an opened disclosure is pressed again, and the entry keeps what the FIRST press exposed", async () => {
  const { presses, entry } = await probe(CLOSED, [OPEN, CLOSED_AGAIN]);
  assert.equal(presses, 2);
  assert.equal(entry.after, OPEN, "`after` is the 4.1.2 evidence; closing the panel must not overwrite it");
  assert.equal(entry.restored, true);
  assert.deepEqual(leftOpenBeforeWalk([entry]), []);
});

test("a menu button that stays focused is closed too: sheffield.ac.uk's \"About\" (A11-590)", async () => {
  const { presses, entry } = await probe("About, button, collapsed",
    ["About, button, focused, expanded", "About, button, focused, collapsed"]);
  assert.equal(presses, 2);
  assert.equal(entry.restored, true);
});

test("a disclosure that will not close is `restored: false`, and is named as left open", async () => {
  const { entry } = await probe(CLOSED, [OPEN, OPEN]);
  assert.equal(entry.restored, false);
  assert.deepEqual(leftOpenBeforeWalk([entry]), [CLOSED]);
});

test("a second press that throws keeps the measured entry and says why", async () => {
  const { entry, entries } = await probe(CLOSED, [OPEN]);
  assert.equal(entries, 1, "one entry: the throw must not reach the probe's catch and add `after: null`");
  assert.equal(entry.after, OPEN);
  assert.equal(entry.restored, false);
  assert.match(String(entry.restoreError), /act timed out/);
});

test("focus that moved elsewhere is never pressed: that press would hit a different control (#812)", async () => {
  const { presses, entry } = await probe("list, with 6 items, Platform, button, collapsed",
    ["Outline, menu button, focused, collapsed, sub Menu"]);
  assert.equal(presses, 1);
  assert.equal(entry.restored, null);
});

test("focus moved into an EXPANDED combo box is never pressed: Enter there submits or picks a suggestion", async () => {
  const { presses, entry } = await probe("Show search, button, collapsed", ["Search, combo box, focused, expanded"]);
  assert.equal(presses, 1);
  assert.equal(entry.restored, null);
});

test("a first press that failed records `restored: null`, not a missing field", async () => {
  const { presses, entry } = await probe(CLOSED, []);
  assert.equal(presses, 1);
  assert.equal(entry.after, null);
  assert.equal(entry.restored, null);
});

test("the gate reads the ROLE and the LAST state, not a word inside the name", () => {
  assert.equal(mayPressToClose(CLOSED, OPEN), true);
  assert.equal(mayPressToClose("Menu, menu button, collapsed", "Menu, menu button, focused, expanded, sub Menu"), true);
  assert.equal(mayPressToClose(CLOSED, "Search button options, combo box, expanded"), false);
  assert.equal(mayPressToClose("Sort, combo box, collapsed", OPEN), false, "what was activated was not a button");
  assert.equal(mayPressToClose(CLOSED, "Expanded view, button, focused, collapsed"), false);
  assert.equal(mayPressToClose(CLOSED, "Collapsed sections, button, focused, expanded"), true);
  assert.equal(mayPressToClose(CLOSED, ""), false);
});

test("restored is true only for the PRESSED control read back collapsed", () => {
  const restore = (reread: string, control = CLOSED) => disclosureRestore({ control, reread });
  assert.deepEqual(restore(CLOSED_AGAIN), { restored: true });
  assert.deepEqual(restore(OPEN), { restored: false });
  assert.deepEqual(restore("Apply filters, combo box, focused, collapsed"), { restored: false });
  assert.deepEqual(restore(""), { restored: false });
  // The sweep can put a container before the name, or say the name after the state.
  for (const control of ["list, with 6 items, Platform, button, collapsed", "button, collapsed, Platform"]) {
    assert.deepEqual(restore("Platform, button, focused, collapsed", control), { restored: true }, control);
  }
  assert.deepEqual(disclosureRestore({ control: CLOSED, error: "boom" }), { restored: false, restoreError: "boom" });
});

test("closing an accordion INSIDE the panel is not closing the panel", async () => {
  // Opening moved focus onto an already-open button within; the second press closed that one.
  const { entry } = await probe(CLOSED, ["Court, button, focused, expanded", "Court, button, focused, collapsed"]);
  assert.equal(entry.restored, false);
  assert.deepEqual(leftOpenBeforeWalk([entry]), [CLOSED]);
});

test("one disclosure heard with and without its list is pressed once, not twice over", async () => {
  const bare = "Platform, button, collapsed";
  const listed = "list, with 6 items, Platform, button, collapsed";
  for (const [first, second] of [[bare, listed], [listed, bare]]) {
    const page = fakePage(["Platform, button, focused, expanded", "Platform, button, focused, collapsed"]);
    const interaction = { stateChanges: [] as Entry[], sweepLog: [] as string[] };
    await probeDisclosure(first, { interaction }, page.io);
    await probeDisclosure(second, { interaction }, page.io);
    assert.equal(page.presses(), 2, `${first} then ${second}`);
    assert.equal(interaction.stateChanges.length, 1);
  }
});

test("a control not closed, or in a differently sized list, is still probed", () => {
  const listed = "list, with 3 items, Read more, button, collapsed";
  assert.equal(alreadyClosedAgain([{ control: listed, restored: false }], "Read more, button, collapsed"), false);
  assert.equal(alreadyClosedAgain([{ control: listed, restored: true }],
    "list, with 4 items, Read more, button, collapsed"), false);
});

test("left open is every control not SHOWN closed, in order", () => {
  assert.deepEqual(leftOpenBeforeWalk([
    { control: "a", restored: true }, { control: "b", restored: false },
    { control: "c", restored: null }, { control: "d", restored: true },
  ]), ["b", "c"]);
});

// A11-601. In the cases marked "captured", the control and the read are NVDA's own, from captures of real pages.
const ONLY_FOCUSED: [string, string, string][] = [
  ["a combo box", "Sort, combo box, collapsed", "Sort, combo box, focused, collapsed"],
  ["a combo box with a value (captured)", "Sort by, combo box, collapsed, Relevance",
    "Sort by, combo box, Relevance, focused, collapsed"],
  ["an unnamed combo box (captured)", "combo box, collapsed, opens dialog, Add currency",
    "combo box, Add currency, focused, collapsed, opens dialog"],
  ["a combo box heard after its container (captured)",
    "Greenest City, grouping, cities of the world, combo box, collapsed, select a city from this list",
    "cities of the world, combo box, select a city from this list, focused, collapsed"],
  ["an edit with autocomplete", "Search, edit, has auto complete, collapsed",
    "Search, edit, focused, has auto complete, collapsed"],
  ["a tree view item", "Courts, tree view item, collapsed, 1 of 4, level 1",
    "Courts, tree view item, focused, collapsed, 1 of 4, level 1"],
  ["a tree view item the read calls selected", "Courts, tree view item, collapsed, level 1",
    "Courts, tree view item, focused, selected, collapsed, level 1"],
  ["an unnamed clickable combo box", "clickable, combo box, collapsed", "combo box, focused, collapsed, blank"],
  ["a read-only edit, which NVDA still only focuses", "Date, edit, read only, collapsed",
    "Date, edit, focused, read only, collapsed"],
];

for (const [what, control, read] of ONLY_FOCUSED) {
  test(`Enter only focused ${what}: it is not left open`, async () => {
    const { presses, entry } = await probe(control, [read]);
    assert.equal(presses, 1);
    assert.equal(entry.restored, null, "the record still says nothing pressed it again");
    assert.equal(entry.after, read);
    assert.deepEqual(leftOpenBeforeWalk([entry]), []);
  });
}

const NOT_SHOWN_CLOSED: [string, string, string | Error][] = [
  ["a combo box that opened on focus (captured)", "Search, combo box, collapsed, editable, opens list, Search",
    "Search, combo box, focused, expanded, editable, opens list, Search, blank"],
  ["an expanded read whose description says collapsed", "View, combo box, collapsed",
    "View, combo box, focused, expanded, collapsed rows are hidden"],
  ["a combo box whose focus landed elsewhere (captured)", "To, combo box, collapsed, opens list",
    "Cookie banner, region, focused"],
  ["a combo box while focus reads ANOTHER one", "To, combo box, collapsed", "From, combo box, focused, collapsed"],
  ["a combo box while focus reads another whose name ends the same", "Departure, date, combo box, collapsed",
    "Return, date, combo box, focused, collapsed"],
  ["an unnamed combo box while focus reads another", "combo box, collapsed, opens dialog, EUR EUR",
    "combo box, USD USD, focused, collapsed, opens dialog"],
  ["a NAMED combo box while focus reads an unnamed one", "To, combo box, collapsed, opens list",
    "combo box, focused, collapsed"],
  ["a menu item with edit in its name", "View, edit, or cancel, menu item, collapsed, sub Menu",
    "View, edit, or cancel, menu item, focused, collapsed, sub Menu"],
  ["a link with edit in its name", "Add, edit, remove, link, collapsed", "Add, edit, remove, link, focused, collapsed"],
  ["a tab with edit in its name", "Draw, edit, and share, tab, collapsed",
    "Draw, edit, and share, tab, focused, collapsed"],
  ["a read-only tree view item, which NVDA clicks", "Courts, tree view item, collapsed, read only",
    "Courts, tree view item, focused, read only, collapsed"],
  ["a combo box whose read says no state", "Sort, combo box, collapsed", "Sort, combo box, focused"],
  ["a combo box whose read was empty", "Sort, combo box, collapsed", ""],
  ["a combo box whose read failed", "Sort, combo box, collapsed", new Error("reportFocus timed out")],
  ["a button that read back collapsed, as a silent disclosure does", CLOSED, CLOSED_AGAIN],
  ["a button inside a list", "list, with 6 items, Platform, button, collapsed",
    "Platform, button, focused, collapsed"],
  ["a menu item NAMED Edit", "Edit, menu item, collapsed", "Edit, menu item, focused, collapsed"],
  ["a menu button spoken with the edit it follows",
    "clickable, Regular expression, edit, has auto complete, multi line, Change regex flavor, menu button, collapsed",
    "Regular expression, edit, focused, collapsed"],
];

for (const [what, control, read] of NOT_SHOWN_CLOSED) {
  test(`${what} is still left open`, async () => {
    const { entry } = await probe(control, [read]);
    assert.deepEqual(leftOpenBeforeWalk([entry]), [control]);
  });
}

test("Enter only focuses a combo box, edit or tree view item, by its ROLE and not a word in a name", () => {
  for (const control of ["list, with 3 items, Sort, combo box, collapsed", "Search, edit, collapsed",
    "Courts, tree view item, collapsed"]) {
    assert.equal(enterOnlyFocuses(control), true, control);
  }
  for (const control of ["menu button", "toggle button", "Edit profile, button, collapsed",
    "Combo box settings, button, collapsed", "Edit, menu item, collapsed", ""]) {
    assert.equal(enterOnlyFocuses(control), false, control);
  }
});

// Source-reading: `probeFocusOrder` and `probePasses` press keys through NVDA, so the wiring is pinned as text.
const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");

test("the walk is told what the SWEEP left open, only when the sweep ran first, and marks it", () => {
  assert.match(PROBES, /const runSweep = async \(\) => \{\n\s+swept = true;/);
  assert.match(PROBES, /walk\.leftOpen = swept && probeFocus \? leftOpenBeforeWalk\(interaction\.stateChanges\) : undefined;/);
  const walk = PROBES.slice(PROBES.indexOf("async function probeFocusOrder("));
  assert.match(walk.slice(0, walk.indexOf("\n}\n")), /\.\.\.\(leftOpen \? \{ leftOpen \} : \{\}\),/);
  assert.match(PROBES, /formState,\n\s+leftOpen: walk\.leftOpen, emptyReason: walk\.emptyReason,\n\s+\}\);/, "and `observed` gets the same list");
});
