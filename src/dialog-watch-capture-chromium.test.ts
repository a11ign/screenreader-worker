// A11-743: THE REAL CAPTURE PATH OVER A REAL CHROMIUM. `captureWithNvda` runs for real, with the real browser-session (CDP) reading a real
// Chromium that holds the fixture page, which opens an aria-modal dialog 2 s after load. Only what needs Windows is stubbed: the screen
// reader and the probes. The stand-in probe walks Tab through CDP with the real `runTabWalk` and marks `walkPresses` as the live walk does,
// so what is asserted is what the capture itself installed, collected and returned. Remove the install or the collect in `capture-core.ts` and it goes red.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import { isDialogEvent, type DialogEvent } from "./capture-events.ts";
import { cdpSeams, connect, fixturePage, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { runTabWalk } from "./tab-walk.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + (process.pid % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port, url: "", stops: [] as string[], walkClosed: false };
});

rs.mock("./capture-setup.ts", () => ({
  reuseBrowserFor: () => false,
  openPage: async () => {
    const cdp = await connect(world.port);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.navigate", { url: world.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
    cdp.close();
    return {};
  },
  openFrozenPage: async () => ({ browser: {}, guard: null }),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async () => false,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); return "Title"; },
  requestedPageTitle: async () => null,
  refreshBrowseBuffer: async () => undefined,
  anchorToTop: async () => undefined,
  markBufferQuiet: async () => undefined,
  markDocumentFocus: async () => undefined,
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => ["Title", "heading, Shop"],
  stopAndCleanup: async () => undefined,
  errMsg: (error: Error) => error.message,
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async ({ diag }: { diag: { mark: (event: string, info?: object) => void } }) => {
    const cdp = await connect(world.port);
    try {
      const hold = () => until("the page's dialog", 5_000, async () => (await cdp.evaluate("!!document.querySelector('[role=dialog]')")) === true);
      const walk = await runTabWalk(cdpSeams(cdp, hold), Date.now() + 60_000, 8);
      world.stops = walk.stops;
      diag.mark("walkPresses", { pressTimes: walk.pressTimes, walkEndedAtMs: walk.walkEndedAtMs });
      await cdp.evaluate("document.getElementById('close').click()");
      await until("the dialog to go", 5_000, async () => (await cdp.evaluate("!document.querySelector('[role=dialog]')")) === true);
    } finally { cdp.close(); }
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));

test("the real capture returns dialogOpened at step 3 for a dialog the page opens 2 s after load, and dialogClosed when it goes", { skip: SKIP, timeout: 90_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "opens-after-2s.html");
  world.url = page.url;
  const browser = await launch("about:blank", world.port);
  try {
    const result = await captureWithNvda(page.url, {}) as { dialogEvents: DialogEvent[] | null; diagnostics: { event: string }[] };
    const events = result.dialogEvents!;
    assert.ok(events, "the capture returned dialogEvents");
    const opened = events.filter((e) => e.event === "dialogOpened");
    assert.equal(opened.length, 1);
    assert.deepEqual({ ...opened[0], atMs: undefined }, {
      event: "dialogOpened", step: 3, atMs: undefined, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer",
    });
    assert.deepEqual(world.stops.slice(0, 3), ["Link one", "Link two", "Link three"]);
    assert.ok(world.stops.slice(3).every((stop) => ["Email address", "Sign up", "Close"].includes(stop)), `the walk is held in the dialog: ${world.stops.join(" | ")}`);
    const closed = events.filter((e) => e.event === "dialogClosed");
    assert.equal(closed.length, 1);
    assert.equal(closed[0].name, "Join our list");
    assert.ok(closed[0].atMs > opened[0].atMs);
    assert.ok(events.every(isDialogEvent));
    assert.ok(result.diagnostics.some((mark) => mark.event === "dialogWatch"));
  } finally {
    await browser.stop();
    await page.close();
  }
});
