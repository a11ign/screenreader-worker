/**
 * The REAL `probeFocusContext` and `probeFocusReveal`, driven over a fake NVDA and a fake page (A11-724): a modal open at the capture's start
 * survives both probes, and a modal a probe opened is still closed. Only the seams are stubbed (the screen reader, the browser reads); the
 * probes, `restoreBrowseMode`, `anchorWith` and the hold run as in production.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { anchorWith } from "./capture-setup.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  const state = {
    dialog: { open: false, name: null as string | null },
    /** Escape on a page whose dialog closes on it, as OneTrust's banner does with focus inside. */
    escapeCloses: true,
    keys: [] as string[],
    escapes: 0,
    tabs: 0,
    onCensus: () => {},
  };
  const nvda = {
    keyboardCommands: { reportCurrentFocus: "reportCurrentFocus" },
    press: async (key: string) => {
      state.keys.push(key);
      if (key === "Tab") state.tabs += 1;
      if (key === "Escape") { state.escapes += 1; if (state.escapeCloses) state.dialog = { open: false, name: null }; }
    },
    perform: async () => undefined,
    lastSpokenPhrase: async () => `stop ${state.tabs}, link`,
    spokenPhraseLog: async () => [],
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => {
  return {
    nvda: world.nvda,
    ensureGuidepup: async () => undefined,
    withTimeout: <T>(promise: Promise<T>) => promise,
    errMsg: (error: Error) => error.message,
    // The real `anchorWith` over the fake screen reader: the same two keys, in the same order, as `anchorToTop`.
    anchorToTop: (holdEscape?: () => Promise<boolean>) => anchorWith({ press: (key) => world.nvda.press(key), settle: async () => undefined }, holdEscape),
    waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
    refreshBrowseBuffer: async () => undefined,
    waitForPageToSettle: async () => undefined,
    reportedTitle: async () => "A page",
    NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
  };
});

rs.mock("./browser-session.ts", () => ({
  focusedElementIdentity: async () => ({ inPage: true, identity: null, pageAnswered: true }),
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  readOpenDialog: async () => world.state.dialog,
  // The hold reads focus too (A11-820): a link here, which does not type.
  openPageSession: () => ({ evaluate: async () => ({ hasFocus: true, crossOrigin: false, tag: "a", type: "", role: "", editable: false }), close: () => undefined }),
  resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, startMoved: false, scope: "document" }),
  structuralCensus: async () => { world.state.onCensus(); return { formControl: 3, link: 0, graphic: 0, heading: 0, landmark: 0 }; },
  documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
  // A11-1046: both probes load the page again first.
  currentPageUrl: async () => "http://pages.test/banner",
  tabbableCount: async () => 3,
  navigateExisting: async () => undefined,
  calmPage: async () => ({ error: null }),
  installFocusEventLog: async () => ({ installed: true }),
  installDialogWatch: async () => ({ installed: true }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: true }),
  collectDialogWatch: async () => ({ entries: [], frames: null }),
}));

import { createDiagnostics } from "./capture-pure.ts";
import { probeFocusContext, probeFocusReveal } from "./capture-probes.ts";

const BANNER = { open: true, name: "div" };

function capture(startedWith: { open: boolean; name: string | null }) {
  Object.assign(world.state, { dialog: startedWith, escapeCloses: true, keys: [], escapes: 0, tabs: 0 });
  const diag = createDiagnostics();
  diag.mark("dialogAtStart", startedWith); // what `captureWithNvda` writes before any probe
  diag.mark("tabbableAtLoad", { count: 3, url: "http://pages.test/banner" });
  const interaction = { sweepLog: [] as string[], stateChanges: [], formChanges: [] };
  return { diag, interaction, deadline: Date.now() + 60_000 };
}
const marksOf = (diag: ReturnType<typeof createDiagnostics>, event: string) => diag.entries.filter((m) => m.event === event);

test("focusContext leaves a modal that was open at the start open, presses no Escape, and says it held back", async () => {
  const run = capture(BANNER);
  await probeFocusContext(run);
  assert.equal(world.state.escapes, 0, `keys pressed: ${world.state.keys.join(",")}`);
  assert.deepEqual(world.state.dialog, BANNER, "the banner is still open");
  assert.ok(world.state.keys.includes("Tab") && world.state.keys.includes("Control+Home"), "the probe itself still ran, and the anchor still went to the top");
  assert.ok(marksOf(run.diag, "focusContextEscapeHeld").length >= 1);
  assert.equal(marksOf(run.diag, "focusContextEscapeHeld")[0]?.escapeHeldForDialogAtStart, true);
});

test("focusReveal does not run on a capture that began with a modal open, so it presses and tabs nothing (A11-760)", async () => {
  const run = capture(BANNER);
  const result = await probeFocusReveal(run);
  assert.equal(result, null);
  assert.deepEqual(world.state.keys.filter((key: string) => key === "Tab" || key === "Escape"), [], "no Tab and no Escape (the restore's Control+Home is the same as on a deadline skip)");
  assert.equal(world.state.tabs, 0);
  assert.deepEqual(world.state.dialog, BANNER);
  assert.deepEqual(marksOf(run.diag, "focusReveal")[0]?.skipped, "dialogAtStart");
  assert.equal(marksOf(run.diag, "focusReveal")[0]?.dialog, BANNER.name);
});

test("with no modal at the start, both probes press Escape as they always did", async () => {
  const none = { open: false, name: null };
  const context = capture(none);
  await probeFocusContext(context);
  assert.ok(world.state.escapes >= 1, "focusContext's anchors press Escape");
  const before = world.state.escapes;
  const reveal = capture(none);
  await probeFocusReveal(reveal);
  assert.ok(world.state.escapes >= 2 + 1, `focusReveal presses its two Escapes and its anchors (saw ${world.state.escapes}, earlier ${before})`);
  assert.equal(marksOf(reveal.diag, "focusRevealEscapeHeld").length, 0);
});

test("a modal a probe opened itself is closed by the probe's Escape, as before", async () => {
  const run = capture({ open: false, name: null });
  world.nvda.press = (async (key: string) => {
    world.state.keys.push(key);
    if (key === "Tab") { world.state.tabs += 1; world.state.dialog = { open: true, name: "the probe's own dialog" }; }
    if (key === "Escape") { world.state.escapes += 1; world.state.dialog = { open: false, name: null }; }
  });
  await probeFocusContext(run);
  assert.equal(world.state.dialog.open, false);
  assert.ok(world.state.escapes >= 1);
  assert.equal(marksOf(run.diag, "focusContextEscapeHeld").length, 0);
});

// A11-903: the walk that pressed no Tab asked the page nothing.
test("focusReveal whose deadline passed before its first Tab says it was skipped, not that nothing is focusable", async () => {
  const run = capture({ open: false, name: null });
  const clock = rs.spyOn(Date, "now");
  let now = 0;
  clock.mockImplementation(() => now);
  // The time runs out after the probe's own deadline check and before the walk's: the baseline census is between them.
  world.state.onCensus = () => { now = 10; };
  try {
    assert.equal(await probeFocusReveal({ ...run, deadline: 5 }), null);
  } finally {
    clock.mockRestore();
    world.state.onCensus = () => {};
  }
  assert.equal(world.state.tabs, 0);
  assert.equal(marksOf(run.diag, "focusReveal")[0]?.skipped, "deadline");
  assert.equal(marksOf(run.diag, "focusReveal")[0]?.why, undefined);
});
