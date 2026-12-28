/**
 * THE ELEMENTS LIST CROSS-CHECK SETS BROWSE MODE ITSELF (A11-747).
 *
 * The focus pass's walk can end on an editable, leaving NVDA in focus mode. With `probeDialog`, `probeArrows`
 * and `probeTyping` all off, nothing between the walk and `probeElementsListCounts` gives the mode back, and
 * NVDA+F7 only opens the Elements List from browse mode.
 *
 * The first block runs the REAL `crossCheckAgainstElementsList` (with the real `restoreBrowseMode` and
 * `anchorWith`) over a fake NVDA that starts in focus mode, leaves it on Escape, and opens the list only
 * from browse mode, as pre-walk-probes-hold.test.ts does for its probes. Only the seams are stubbed.
 *
 * The second block is a SOURCE-TEXT guard, because it pins what is deliberately absent: `probeFocusOrder`
 * must NOT restore after its walk, since `probeDialogEscape` runs next and relies on the focus mode the
 * walk leaves (an anchor there would dismiss the dialog it observes).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { rs } from "@rstest/core";
import { anchorWith } from "./capture-setup.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  const state = { focusMode: true, keys: [] as string[], openedFrom: null as string | null };
  const nvda = {
    keyboardCommands: { browseModeElementsList: "browseModeElementsList" },
    press: async (key: string) => {
      state.keys.push(key);
      if (key === "Escape") state.focusMode = false;
    },
    perform: async (command: string) => {
      state.keys.push(`perform:${command}`);
      if (command === "browseModeElementsList") state.openedFrom = state.focusMode ? "focus" : "browse";
    },
    lastSpokenPhrase: async () => "",
    spokenPhraseLog: async () => (state.openedFrom === "browse" ? ["Elements List dialog"] : []),
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: (holdEscape?: () => Promise<boolean>) => anchorWith({ press: (key) => world.nvda.press(key), settle: async () => undefined }, holdEscape),
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  readOpenDialog: async () => ({ open: false, name: null }),
  resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, startMoved: false, scope: "document" }),
  structuralCensus: async () => ({ formControl: 0, link: 0, graphic: 0, heading: 0, landmark: 0 }),
  documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
}));

import { createDiagnostics } from "./capture-pure.ts";
import { crossCheckAgainstElementsList } from "./capture-probes.ts";

const EMPTY_STRUCTURE = { headings: [], landmarks: [], formFields: [] } as never;

async function crossCheckFrom(focusMode: boolean) {
  Object.assign(world.state, { focusMode, keys: [], openedFrom: null });
  const diag = createDiagnostics();
  await crossCheckAgainstElementsList({ structure: EMPTY_STRUCTURE, deadline: Date.now() + 60_000, diag });
  return diag;
}

test("a walk that left NVDA in focus mode: the Elements List is opened from browse mode, after the restore", async () => {
  const diag = await crossCheckFrom(true);
  const keys = world.state.keys;
  assert.equal(world.state.openedFrom, "browse", `keys: ${keys.join(",")}`);
  assert.ok(keys.indexOf("Escape") >= 0 && keys.indexOf("Escape") < keys.indexOf("perform:browseModeElementsList"),
    `Escape must come before the Elements List is opened; keys: ${keys.join(",")}`);
  assert.equal(diag.entries.filter((m) => m.event === "elementsListBrowseRestored").length, 1);
  assert.equal(diag.entries.filter((m) => m.event === "elementsList" && m.opened === false).length, 0, "the list opened");
});

test("already in browse mode: the restore still runs, and the list opens as before", async () => {
  const diag = await crossCheckFrom(false);
  assert.equal(world.state.openedFrom, "browse");
  assert.equal(diag.entries.filter((m) => m.event === "elementsListBrowseRestored").length, 1);
});

const SOURCE = readFileSync(resolve(import.meta.dirname, "./capture-probes.ts"), "utf8");

function functionBody(name: string): string {
  const start = SOURCE.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} not found in capture-probes.ts -- this test examines nothing until it is`);
  const rest = SOURCE.slice(start + 1);
  const nextFn = rest.search(/\n(?:export )?(?:async )?function /);
  return rest.slice(0, nextFn >= 0 ? nextFn : rest.length);
}

test("probeFocusOrder does not restore browse mode after its walk, which probeDialogEscape relies on", () => {
  const body = functionBody("probeFocusOrder");
  const walkAt = body.indexOf("walkTabOrder(");
  assert.ok(walkAt >= 0, "probeFocusOrder no longer calls walkTabOrder -- update this test");
  const afterWalk = body.slice(walkAt);
  assert.doesNotMatch(afterWalk, /restoreBrowseMode\(/, "a restore after the walk would dismiss the dialog probeDialogEscape observes");
  assert.doesNotMatch(afterWalk, /anchorToTop\(/, "an anchor after the walk would dismiss the dialog probeDialogEscape observes");
});
