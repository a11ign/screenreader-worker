/**
 * A11-820: the three RECOVERY anchors in `capture-setup.ts` leave the dialog the capture began in open. The real
 * `waitForDocument`, `refuseForeignWindow` (its live `returnToPage`) and `readWithRetry` over a fake NVDA whose Escape closes
 * the dialog; only what needs Windows or CDP is stubbed. It asserts nothing about what a real NVDA speaks.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { rs } from "@rstest/core";

import { readWithRetry, refuseForeignWindow, waitForDocument } from "./capture-setup.ts";
import { createDiagnostics } from "./capture-pure.ts";

const world = rs.hoisted(() => {
  const state = { dialog: false, dialogReads: 0, keys: [] as string[], titles: [] as string[], last: "" };
  const nvda = {
    keyboardCommands: { reportTitle: "reportTitle", readLine: "readLine" },
    press: async (key: string) => {
      state.keys.push(key);
      if (key === "Escape") state.dialog = false;
    },
    perform: async (command: string) => { if (command === "reportTitle") state.last = state.titles.shift() ?? "A page"; },
    itemText: async () => "Sale ends today",
    /** Every advance says nothing, so the read-through is one phrase. */
    next: async () => { state.last = ""; },
    lastSpokenPhrase: async () => state.last,
    spokenPhraseLog: async () => [],
  };
  return { state, nvda };
});

// guidepup is REDIRECTED, not `rs.mock`ed: `rs.mock` of a package still evaluates the real one, which throws on a host
// whose install finds no screen reader, and this file must load there.
/** The package by name, or as the file URL rstest hands Node for it. */
const GUIDEPUP = /^@guidepup\/guidepup$|\/node_modules\/@guidepup\/guidepup\/(lib\/)?index\.js$/;
Object.assign(globalThis, { recoveryFakeNvda: world.nvda });
registerHooks({
  resolve: (specifier, context, nextResolve) => !GUIDEPUP.test(specifier) ? nextResolve(specifier, context) : {
    shortCircuit: true,
    url: "data:text/javascript,export const nvda = globalThis.recoveryFakeNvda;"
      + "export const windowsActivate = async () => {}; export const windowsQuit = async () => {};",
  },
});
rs.mock("./window-focus.ts", () => ({
  activateVerified: async () => ({ ok: true, via: "fake", error: "", fastReason: "" }),
  focusExistingBrowserWindow: async () => ({ found: true, foreground: true }),
}));
rs.mock("./desktop-dialogs.ts", () => ({
  probeWindowOwner: async () => ({ title: "Copilot", owner: "copilot", handle: "4242", ok: true }),
  dismissForegroundBlocker: async () => true,
}));
rs.mock("./page-targets.ts", () => ({ readPageTargets: async () => ({}) }));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  documentTitle: async () => ({ title: "A page", targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 }),
  enterSealedModal: async () => ({ sealed: false, entered: false, moved: false, name: null, focused: null, why: "no modal seals the page" }),
  readOpenDialog: async () => {
    world.state.dialogReads += 1;
    return { open: world.state.dialog, name: world.state.dialog ? "consent" : null };
  },
  bringPageToFront: async () => undefined,
}));

type Diag = ReturnType<typeof createDiagnostics>;

const ANCHORS = [
  { where: "documentWait", titles: ["blank"], run: (diag: Diag) => waitForDocument(diag) },
  {
    where: "returnToPage", titles: ["Copilot"],
    run: (diag: Diag) => assert.rejects(refuseForeignWindow(diag), /another window holds the foreground/),
  },
  {
    where: "readThroughRetry", titles: [],
    run: (diag: Diag) => readWithRetry({ steps: 5, navStrategy: "line", deadline: Date.now() + 120_000, diag, title: "A page" }),
  },
];

async function recover(anchor: (typeof ANCHORS)[number], dialog: boolean) {
  Object.assign(world.state, { dialog, dialogReads: 0, keys: [], titles: [...anchor.titles], last: "" });
  const diag = createDiagnostics();
  diag.mark("dialogAtStart", { open: dialog, name: dialog ? "consent" : null });
  await anchor.run(diag);
  const held = diag.entries.filter((entry) => entry.event === "escapeHeld")
    .map((entry) => ({ where: entry.where, dialog: entry.dialog }));
  return { keys: world.state.keys, held, dialogReads: world.state.dialogReads };
}

for (const anchor of ANCHORS) {
  test(`${anchor.where}: the start dialog is still open afterwards`, async () => {
    const run = await recover(anchor, true);
    assert.deepEqual(run.keys, ["Control+Home"]);
    assert.equal(world.state.dialog, true);
    assert.deepEqual(run.held, [{ where: anchor.where, dialog: "consent" }]);
  });

  test(`${anchor.where}: with no dialog at the start it sends the same keys as before, and reads nothing more`, async () => {
    const run = await recover(anchor, false);
    assert.deepEqual(run.keys, ["Escape", "Control+Home"]);
    assert.deepEqual(run.held, []);
    assert.equal(run.dialogReads, 0);
  });
}
