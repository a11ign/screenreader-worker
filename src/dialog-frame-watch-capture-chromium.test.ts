// A11-867: THE REAL CAPTURE PATH OVER A DIALOG IN A CROSS-SITE FRAME. As `dialog-watch-capture-chromium.test.ts`: `captureWithNvda` runs
// for real over a real Chromium, and only what needs Windows is stubbed. The page adds a frame on another site after load, and the frame
// opens an aria-modal dialog 2 s later, as allbirds.com does. `--site-per-process` puts the frame in another process.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import { isDialogEvent, type DialogEvent } from "./capture-events.ts";
import { cdpSeams, connect, frameSite, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { runTabWalk } from "./tab-walk.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + (process.pid % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port, url: "" };
});

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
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
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
  errMsg: (error: Error) => error.message,
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async ({ diag }: { diag: { mark: (event: string, info?: object) => void } }) => {
    const cdp = await connect(world.port);
    try {
      // The frame's dialog cannot be read from the page: it opens 2 s after the frame loads, which this outlasts.
      const hold = () => new Promise<void>((resolve) => setTimeout(resolve, 3_000));
      const walk = await runTabWalk(cdpSeams(cdp, hold), Date.now() + 60_000, 4);
      diag.mark("walkPresses", { pressTimes: walk.pressTimes, walkEndedAtMs: walk.walkEndedAtMs });
      await cdp.evaluate("document.getElementById('offer').remove()");
      await until("the frame to go", 5_000, async () => (await cdp.evaluate("!document.getElementById('offer')")) === true);
    } finally { cdp.close(); }
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));

test("the real capture returns dialogOpened at step 3 for a modal in a cross-site frame, and dialogClosed when the frame goes", { skip: SKIP, timeout: 90_000 }, async () => {
  const site = await frameSite();
  world.url = `${site.url}shop.html?frame=${encodeURIComponent(`${site.otherUrl}dialog.html?name=Join+our+list&after=2000`)}`;
  const browser = await launch("about:blank", world.port, ["--site-per-process"]);
  try {
    const result = await captureWithNvda(world.url, {}) as { dialogEvents: DialogEvent[] | null; diagnostics: { event: string; frames?: { watched: number; failed: number } }[] };
    const events = result.dialogEvents!;
    assert.ok(events, "the capture returned dialogEvents");
    assert.deepEqual(events.map((e) => [e.event, e.name, e.modal]), [["dialogOpened", "Join our list", true], ["dialogClosed", "Join our list", true]]);
    assert.equal(events[0].step, 3);
    assert.ok(events.every(isDialogEvent));
    const frames = result.diagnostics.find((mark) => mark.event === "dialogWatch")?.frames;
    assert.equal(frames?.failed, 0);
    assert.ok(frames!.watched >= 1);
    // A11-969: a frame's dialog says what led up to it too, through the report that holds it to its shape.
    const mark = result.diagnostics.find((one) => one.event === "dialogWatch") as { opened?: { name: string; scrolls: unknown[] }[] };
    assert.deepEqual(mark.opened?.map((one) => [one.name, one.scrolls]), [["Join our list", []]]);
  } finally {
    await browser.stop();
    await site.close();
  }
});
