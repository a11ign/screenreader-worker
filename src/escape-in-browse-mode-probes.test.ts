/**
 * A11-1243: where the probes apply the browse-mode hold. The sweeps' check and anchor, the check between two probes and the
 * walk's start hold their Escape from an NVDA in browse mode; a probe's own Escapes are sent as before. Only the screen
 * reader and the browser are stubbed. No NVDA runs here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { rs } from "@rstest/core";

import type { anchorToTop as actualAnchorToTop } from "./capture-setup.ts";
import { anchorWith } from "./capture-setup.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  const state = { mode: "browse", keys: [] as string[] };
  const nvda = {
    keyboardCommands: {},
    press: async (key: string) => { state.keys.push(key); },
    perform: async () => undefined,
    lastSpokenPhrase: async () => "stop, link",
    spokenPhraseLog: async () => [],
    readingMode: { current: async () => state.mode },
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: (...[hold]: Parameters<typeof actualAnchorToTop>) => anchorWith({ press: (key) => world.nvda.press(key), settle: async () => undefined }, hold),
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  waitForPageToSettle: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

const body = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };

rs.mock("./browser-session.ts", () => ({
  readOpenDialog: async () => ({ open: false, name: null }),
  openPageSession: () => ({ evaluate: async () => body, close: () => undefined }),
  domCensus: async () => ({}),
  resetFocusToDocumentStart: async () => ({ blurred: false }),
  structuralCensus: async () => ({ formControl: 0, link: 0, graphic: 0, heading: 0, landmark: 0 }),
  documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
  currentPageUrl: async () => "http://pages.test/", tabbableCount: async () => 3, navigateExisting: async () => undefined,
  calmPage: async () => ({ error: null }), installFocusEventLog: async () => ({}), installDocumentWatches: async () => ({}),
  collectDialogWatch: async () => ({ entries: [], frames: null }), readLiveTextSnapshot: async () => null,
  documentOrigin: async () => 1, pageHoldsKeyboard: async () => true,
}));

import type { BrowseModeIo } from "./browse-mode-guard.ts";
import { checkBrowseMode, collectByType, type CollectSeams,guardedSweepIo, landOnControl, probeFocusContext, runProbeSequence, startSeams } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";
import type { dialogAtStartFrom } from "./pre-walk-dialog-state.ts";

const field = { ...body, tag: "input", type: "search" };

function reset(mode = "browse") {
  Object.assign(world.state, { mode, keys: [] });
  const diag = createDiagnostics();
  const holds = () => (diag.entries as Parameters<typeof dialogAtStartFrom>[0]).filter((mark) => mark.event === "escapeHeld");
  return { diag, holds };
}

/** A page that focused a field, which a blur clears. */
function fieldPage() {
  const state = { focus: field, escapes: 0 };
  const io: BrowseModeIo = {
    readFocus: async () => state.focus,
    blur: async () => { state.focus = body; },
    escape: async () => { state.escapes += 1; },
  };
  return { state, io };
}

for (const [mode, escapes] of [["browse", 0], ["focus", 1]] as const) {
  test(`the browse mode check of a sweep sends ${escapes} Escape in ${mode} mode`, async () => {
    const { diag } = reset(mode);
    const page = fieldPage();
    assert.equal(await checkBrowseMode("sweep:headings", diag, page.io), true);
    assert.equal(page.state.escapes, escapes);
  });
}

test("a sweep whose Escape was held in browse mode still presses its keys, after a field took focus too", async () => {
  const { diag, holds } = reset();
  const page = fieldPage();
  const swept = await guardedSweepIo("sweep:headings", diag, page.io);
  page.state.focus = field;
  assert.equal(await swept.beforeKey?.("headings"), true);
  assert.deepEqual(holds().map((mark) => mark.where), ["sweep:headings", "sweep:headings:keyBlocked"]);
});

/** A walk that takes only its anchor and its Escape, then stops. */
function anchorAndEscapeOnly(): CollectSeams {
  return {
    pageState: async () => null,
    sweepIo: async () => ({}) as Awaited<ReturnType<CollectSeams["sweepIo"]>>,
    installLiveTextLog: async () => true,
    walk: (async (...[, walks]: Parameters<CollectSeams["walk"]>) => {
      await walks.anchorTop();
      await walks.escape?.();
      throw new Error("the walk itself is not under test");
    }) as CollectSeams["walk"],
  };
}

test("a sweep's own anchor and Escape are held in browse mode", async () => {
  const { diag, holds } = reset();
  const trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  await assert.rejects(collectByType({ prev: {}, next: {} }, { label: "links", diag, trips, deadline: Date.now() + 60_000 } as Parameters<typeof collectByType>[1], anchorAndEscapeOnly()), /not under test/);
  assert.deepEqual(world.state.keys, ["Control+Home"]);
  assert.deepEqual(holds().map((mark) => mark.where), ["sweep:links", "sweep:links"]);
});

test("between two probes browse mode is re-established without an Escape, and counts as established", async () => {
  const { diag, holds } = reset();
  await runProbeSequence({ probeOrder: undefined, diag, runSweep: async () => undefined, runFocus: async () => undefined });
  assert.ok(!world.state.keys.includes("Escape"), world.state.keys.join(","));
  assert.ok(holds().some((mark) => mark.where === "establishBrowseMode" && mark.escapeHeldInBrowseMode));
  const established = (diag.entries as Parameters<typeof dialogAtStartFrom>[0]).find((mark) => mark.event === "establishBrowseMode");
  assert.equal(established?.applied, 2, "the toggle to the containing document and the caret; no Escape");
});

test("the walk's start goes to the top with no Escape in browse mode", async () => {
  const { diag, holds } = reset();
  await startSeams(diag, []).cursorToTop();
  assert.deepEqual(world.state.keys, ["Control+Home"]);
  assert.deepEqual(holds().map((mark) => mark.where), ["focusOrder"]);
});

test("the check before a probe's landing key sends its Escape in browse mode", async () => {
  const { diag, holds } = reset();
  const page = fieldPage();
  await landOnControl({ to: {}, label: "typing", interaction: {}, diag, io: page.io });
  assert.equal(page.state.escapes, 1);
  assert.deepEqual(holds(), []);
});

test("a probe's own Escapes are sent in browse mode, as before", async () => {
  const { diag, holds } = reset();
  await probeFocusContext({ interaction: { sweepLog: [], stateChanges: [], formChanges: [] }, diag, deadline: Date.now() + 60_000 });
  assert.ok(world.state.keys.includes("Escape"), world.state.keys.join(","));
  assert.deepEqual(holds(), []);
});
