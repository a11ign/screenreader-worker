/**
 * A modal open at capture start survives the probes before the Tab walk, and one a probe opened is still closed (A11-724).
 * Scripted seams: no NVDA, no browser. The real probes are driven in `pre-walk-probes-hold.test.ts`.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { anchorWith } from "./capture-setup.ts";
import type { FocusDescriptor } from "./browse-mode-guard.ts";
import { dialogAtStartFrom, escapeHeldForDialog, escapeHoldFor, focusRevealHeldForDialogAtStart } from "./pre-walk-dialog-state.ts";

const BANNER = { open: true, name: "div" };
const NONE = { open: false, name: null };
const button: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "button", type: "", role: "", editable: false };
const startedIn = (record: object) => [{ event: "pageCalmed" }, { event: "dialogAtStart", atMs: 1, ...record }];

/** A page whose modal closes when Escape is pressed, as OneTrust's does with focus inside it. */
function pageWith(initial: { open: boolean; name: string | null }) {
  const state = { open: initial, escapes: 0 };
  return {
    state,
    reads: { readOpen: async () => state.open, readFocus: async () => button },
    press: async () => { state.escapes += 1; state.open = NONE; },
  };
}

test("the recorded dialog is the last dialogAtStart mark, and an unreadable one is none", () => {
  assert.deepEqual(dialogAtStartFrom(startedIn(BANNER)), BANNER);
  assert.deepEqual(dialogAtStartFrom([...startedIn(NONE), { event: "dialogAtStart", ...BANNER }]), BANNER, "a retried capture's second mark wins");
  assert.equal(dialogAtStartFrom([{ event: "pageCalmed" }]), null);
  assert.equal(dialogAtStartFrom(startedIn({ open: null, name: null })), null);
});

test("Escape is held only for the same modal that was open at the start", () => {
  assert.equal(escapeHeldForDialog(BANNER, BANNER), true);
  assert.equal(escapeHeldForDialog(BANNER, { open: true, name: "a probe's own dialog" }), false, "another dialog is not the recorded one");
  assert.equal(escapeHeldForDialog(BANNER, NONE), false);
  assert.equal(escapeHeldForDialog(BANNER, null), false, "an unreadable page is not a yes");
  assert.equal(escapeHeldForDialog(NONE, BANNER), false, "nothing was open at the start");
  assert.equal(escapeHeldForDialog(null, BANNER), false);
});

test("a modal open at the start survives the probe's Escapes, and the probe says it held back", async () => {
  const page = pageWith(BANNER);
  const marks: Record<string, unknown>[] = [];
  const hold = escapeHoldFor(startedIn(BANNER), page.reads, (fields) => marks.push(fields));
  assert.equal(await hold.pressUnlessHeld(page.press), false);
  assert.equal(await hold.pressUnlessHeld(page.press), false);
  assert.equal(await hold.shouldHold(), true, "and the anchor's own Escape asks the same question");
  assert.equal(page.state.escapes, 0, "no Escape reached the page");
  assert.deepEqual(page.state.open, BANNER, "the banner is still open");
  assert.equal(hold.held(), 3);
  assert.equal(marks[0]?.escapeHeldForDialogAtStart, true);
});

test("the hold needs focus to read clear: a field, or a focus that cannot be read, is sent the Escape (A11-820)", async () => {
  for (const readFocus of [async () => ({ ...button, tag: "input", type: "text" }), async () => null, async () => { throw new Error("socket"); }]) {
    const page = pageWith(BANNER);
    const hold = escapeHoldFor(startedIn(BANNER), { ...page.reads, readFocus }, () => {});
    assert.equal(await hold.pressUnlessHeld(page.press), true);
    assert.equal(page.state.escapes, 1);
  }
});

test("with no dialog at the start the rule reads nothing from the page", async () => {
  let reads = 0;
  const hold = escapeHoldFor(startedIn(NONE), { readOpen: async () => { reads += 1; return BANNER; }, readFocus: async () => { reads += 1; return button; } }, () => {});
  assert.equal(await hold.shouldHold(), false);
  assert.equal(reads, 0);
});

test("a modal a probe opened itself is still closed", async () => {
  const page = pageWith(NONE);
  const hold = escapeHoldFor(startedIn(NONE), page.reads, () => {});
  page.state.open = { open: true, name: "the probe's dialog" };
  assert.equal(await hold.pressUnlessHeld(page.press), true);
  assert.equal(page.state.escapes, 1);
  assert.equal(page.state.open.open, false);
  assert.equal(hold.held(), 0);
});

test("a second dialog over the recorded one is not held for, because it is not the recorded one", async () => {
  const page = pageWith({ open: true, name: "confirm" });
  const hold = escapeHoldFor(startedIn(BANNER), page.reads, () => {});
  assert.equal(await hold.pressUnlessHeld(page.press), true);
});

test("anchorToTop skips its Escape while held and still goes to the top, and presses both otherwise", async () => {
  const run = async (hold: (() => Promise<boolean>) | undefined) => {
    const keys: string[] = [];
    await anchorWith({ press: async (key) => { keys.push(key); }, settle: async () => { keys.push("settle"); } }, hold);
    return keys;
  };
  assert.deepEqual(await run(async () => true), ["Control+Home", "settle"]);
  assert.deepEqual(await run(async () => false), ["Escape", "Control+Home", "settle"]);
  assert.deepEqual(await run(undefined), ["Escape", "Control+Home", "settle"], "no hold given: as before");
});

test("focusReveal is held for the start dialog's name, and only for an open one (A11-760)", () => {
  assert.equal(focusRevealHeldForDialogAtStart(startedIn({ open: true, name: "Item added to your cart" })), "Item added to your cart");
  assert.equal(focusRevealHeldForDialogAtStart(startedIn(NONE)), null);
  assert.equal(focusRevealHeldForDialogAtStart([{ event: "pageCalmed" }]), null, "no mark");
  assert.equal(focusRevealHeldForDialogAtStart(startedIn({ open: null, name: null })), null, "unreadable mark");
  assert.equal(focusRevealHeldForDialogAtStart([...startedIn(BANNER), { event: "dialogAtStart", ...NONE }]), null, "the last mark wins");
  assert.equal(focusRevealHeldForDialogAtStart([...startedIn(NONE), { event: "dialogAtStart", ...BANNER }]), "div");
});

const sealedEntry = (entered: boolean) => ({ event: "sealedModal", sealed: true, entered });
const field: FocusDescriptor = { ...button, tag: "input", type: "text" };

/** How many of one `shouldHold` call hold, over marks and what the page answers. */
async function holds(entries: { event: string; [key: string]: unknown }[], readOpen: () => Promise<typeof BANNER | typeof NONE | null>, focus: FocusDescriptor = field) {
  return escapeHoldFor(entries, { readOpen, readFocus: async () => focus }, () => {}).shouldHold();
}

test("A11-819: after entering a sealing modal Escape is held whatever focus reads, and while the page cannot be read", async () => {
  const entries = [...startedIn(BANNER), sealedEntry(true)];
  assert.equal(await holds(entries, async () => BANNER), true, "a field has focus");
  assert.equal(await holds(entries, async () => ({ open: true, name: "another" })), true, "any open modal");
  assert.equal(await holds(entries, async () => null), true, "unreadable");
  assert.equal(await holds(entries, async () => { throw new Error("socket"); }), true, "a read that throws");
  assert.equal(await holds([...startedIn(NONE), sealedEntry(true)], async () => BANNER), true, "the entry's word, not dialogAtStart's");
  assert.equal(await holds(entries, async () => NONE), false, "the modal is gone");
});

test("A11-819: a failed entry, or an earlier attempt's, leaves A11-820's rule as it was", async () => {
  assert.equal(await holds([...startedIn(BANNER), sealedEntry(false)], async () => BANNER), false);
  assert.equal(await holds([...startedIn(BANNER), sealedEntry(false)], async () => BANNER, button), true);
  assert.equal(await holds([...startedIn(BANNER), sealedEntry(true), ...startedIn(BANNER)], async () => BANNER), false,
    "a retried capture's new dialogAtStart outdates the earlier entry");
  assert.equal(await holds([...startedIn(BANNER), sealedEntry(true), sealedEntry(false)], async () => null), false, "the last entry wins");
});

test("A11-819: a sealed hold is recorded as one", async () => {
  const marks: Record<string, unknown>[] = [];
  const hold = escapeHoldFor([...startedIn(BANNER), sealedEntry(true)], { readOpen: async () => BANNER, readFocus: "anyFocus" }, (f) => marks.push(f));
  await hold.shouldHold();
  assert.deepEqual(marks, [{ escapeHeldForSealedModal: true, dialog: "div", held: 1 }]);
});
