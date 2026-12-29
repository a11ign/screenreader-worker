// A11-1126: where a probe looks at the page and then presses at once, a paced capture waits BEFORE the look. The real probes
// run over a fake NVDA and a fake page; the pace's wait is a stand-in that says where it was taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as pace from "./pace.ts" with { rstest: "importActual" };
import * as standInTimers from "../stand-in-clock.ts" with { rstest: "importActual" };
import { anchorWith } from "../capture-setup.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  const log: string[] = [];
  const nvda = {
    keyboardCommands: {},
    press: async (key: string) => { log.push(`key ${key}`); },
    perform: async () => { log.push("command"); },
    act: async () => { log.push("key act"); },
    lastSpokenPhrase: async () => "stop, link",
    spokenPhraseLog: async () => [],
  };
  return { log, nvda };
});

// The probes wait out their own bounds, which no test here is about.
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
rs.mock("./pace.ts", () => ({ ...pace, pacedWait: () => { world.log.push("wait"); return null; } }));
rs.mock("../capture-setup.ts", () => ({
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: (holdEscape?: () => Promise<boolean>) => anchorWith({ press: (key) => world.nvda.press(key), settle: async () => undefined }, holdEscape),
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  waitForPageToSettle: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 100, QUERY_TIMEOUT_MS: 100, STATE_POLL_MS: 1,
}));
rs.mock("../browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  readOpenDialog: async () => { world.log.push("look dialog"); return { open: false, name: null }; },
  openPageSession: () => ({ evaluate: async () => ({ hasFocus: true, crossOrigin: false, tag: "a", type: "", role: "", editable: false }), close: () => undefined }),
  resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, startMoved: false, scope: "document" }),
  structuralCensus: async () => ({ formControl: 3, link: 3, graphic: 0, heading: 1, landmark: 0 }),
  documentTitle: async () => { world.log.push("look title"); return { title: "A page", targetMatch: "matched", candidates: 1 }; },
  currentPageUrl: async () => "http://pages.test/",
  tabbableCount: async () => 3,
  navigateExisting: async () => undefined,
  calmPage: async () => ({ error: null }),
  installFocusEventLog: async () => ({ installed: true }),
  installDialogWatch: async () => ({ installed: true }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: true }),
  collectDialogWatch: async () => ({ entries: [], frames: null }),
  installSubmitEventLog: async () => { world.log.push("look submits"); return { installed: false }; },
  collectSubmitEventLog: async () => ({ events: [] }),
}));

import { createDiagnostics } from "../capture-pure.ts";
import { escapeHoldFor } from "../pre-walk-dialog-state.ts";
import { activateAndCaptureDelta, probeDisclosure, probeFocusContext, probeRouteChange } from "../capture-probes.ts";

const interaction = () => ({ sweepLog: [] as string[], stateChanges: [] as unknown[], formChanges: [] as unknown[] });
const probing = () => {
  world.log.length = 0;
  const diag = createDiagnostics();
  diag.mark("dialogAtStart", { open: true, name: "div" });
  diag.mark("tabbableAtLoad", { count: 3, url: "http://pages.test/" });
  return { diag, interaction: interaction(), deadline: Date.now() + 60_000 };
};
standInTimers.useStandInClockForEachTest();

/** What stands just before the first `entry`. */
const before = (entry: string) => world.log[world.log.indexOf(entry) - 1];

test("the focus-context and route-change probes wait before the title they compare and before the look for a dialog", async () => {
  for (const probe of [probeFocusContext, probeRouteChange]) {
    await probe(probing());
    assert.equal(before("look title"), "wait", `${probe.name}: ${world.log.join(", ")}`);
    assert.equal(before("look dialog"), "wait", `${probe.name}: ${world.log.join(", ")}`);
  }
});

test("an Escape that a dialog can hold back waits before the look for the dialog", async () => {
  world.log.length = 0;
  const hold = escapeHoldFor([{ event: "dialogAtStart", open: true, name: "div" }],
    { readOpen: async () => { world.log.push("look dialog"); return { open: false, name: null }; }, readFocus: "anyFocus" }, () => {});
  await hold.pressUnlessHeld(async () => { world.log.push("key Escape"); });
  assert.deepEqual(world.log, ["wait", "look dialog", "key Escape"]);
});

test("a press that counts the page before its Enter waits before the count", async () => {
  world.log.length = 0;
  await probeDisclosure("Menu, button, collapsed", { interaction: interaction() });
  assert.equal(world.log[0], "wait", world.log.join(", "));
  world.log.length = 0;
  await activateAndCaptureDelta("Send, button", interaction(), "submit");
  assert.equal(before("look submits"), "wait", world.log.join(", "));
});
