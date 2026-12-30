// A11-743: `captureWithNvda` itself installs the dialog watch and returns what it collected. The capture's phases run for real over
// a stubbed page, screen reader and probes; the watch's two page calls are the only recorders, so removing either production call
// (the install in `runCapturePhases`, the collect and spread in `captureWithNvda`) turns a test here red.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };

import { captureWithNvda } from "./capture-core.ts";
import { isDialogEvent } from "./capture-events.ts";
import { pressWaitRequest } from "./screen-reader-backend.ts";

const world = rs.hoisted(() => ({
  abandonsAtMs: undefined as number | undefined,
  press: undefined as { signals: boolean; checkMs: number } | undefined,
  calls: [] as string[], entries: null as unknown, collectThrows: false, installThrows: false,
  failProbes: false, installed: true, replaced: false,
}));

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => ({}),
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
  refreshBrowseBuffer: async () => (world.replaced ? { documentReplaced: true } : undefined),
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
rs.mock("./capture-pure.ts", () => ({
  ...capturePure,
  failIfScreenReaderIsMute: () => undefined,
  failIfCaptureIsOnWrongWindow: () => undefined,
  screenReaderWasSilentAtStart: () => false,
}));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async ({ diag, abandonsAtMs }: { diag: { mark: (event: string, info?: object) => void }; abandonsAtMs?: number }) => {
    world.abandonsAtMs = abandonsAtMs;
    const { signals, checkMs, mark } = pressWaitRequest();
    world.press = { signals, checkMs };
    mark({ ms: 1 });
    if (world.failProbes) throw new Error("probes failed");
    // The walk pressed Tab at these times (epoch ms); the stubbed page's dialog is read back at 6 s.
    const now = Date.now();
    diag.mark("walkPresses", { pressTimes: [now - 3000, now - 2000, now - 1000], walkEndedAtMs: now + 60_000 });
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
  installFocusEventLog: async () => undefined,
  tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/",
  readOpenDialog: async () => null,
  installDialogWatch: async () => { world.calls.push("install"); return { installed: world.installed, targetMatch: "matched" }; },
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => { world.calls.push("install"); return { installed: world.installed, targetMatch: "matched" }; },
  collectDialogWatch: async () => {
    world.calls.push("collect");
    if (world.collectThrows) throw new Error("socket closed");
    return { entries: world.entries, targetMatch: "matched" };
  },
}));

const reset = () => { Object.assign(world, { calls: [], entries: null, collectThrows: false, installThrows: false, failProbes: false, installed: true, replaced: false }); };
const open = { kind: "opened", id: 0, role: "dialog", name: "Join our list", modal: true, trigger: "timer", focusMovedIn: true };

test("a capture installs the watch before its probes and returns the dialogs it collected, placed at a step by the walk's presses", async () => {
  reset();
  world.entries = [{ ...open, atEpochMs: Date.now() - 500 }];
  const result = await captureWithNvda("http://127.0.0.1/", {}) as { dialogEvents: { step: number | null }[] | null; diagnostics: { event: string }[] };
  assert.deepEqual(world.calls, ["install", "collect"]);
  assert.equal(result.dialogEvents?.length, 1);
  assert.ok(isDialogEvent(result.dialogEvents![0]));
  assert.equal(result.dialogEvents![0].step, 3);
  assert.ok(result.diagnostics.some((mark) => mark.event === "dialogWatch"));
});

test("a page with no dialog returns [] and a log that cannot be read returns null: the capture still succeeds", async () => {
  reset();
  world.entries = [];
  assert.deepEqual((await captureWithNvda("http://127.0.0.1/", {}) as { dialogEvents: unknown }).dialogEvents, []);
  reset();
  world.collectThrows = true;
  assert.equal((await captureWithNvda("http://127.0.0.1/", {}) as { dialogEvents: unknown }).dialogEvents, null);
});

test("a key that reloaded the page before the first read has the document's watches installed again (A11-1122)", async () => {
  reset();
  world.replaced = true;
  await captureWithNvda("http://127.0.0.1/", {});
  assert.deepEqual(world.calls, ["install", "install", "collect"]);
});

test("a capture that fails after the install still takes the watch off the page, and one that never installed makes no call", async () => {
  reset();
  world.failProbes = true;
  await assert.rejects(captureWithNvda("http://127.0.0.1/", {}), /probes failed/);
  assert.deepEqual(world.calls, ["install", "collect"]);
  reset();
  world.failProbes = true;
  world.installed = false;
  await assert.rejects(captureWithNvda("http://127.0.0.1/", {}), /probes failed/);
  assert.deepEqual(world.calls, ["install"]);
});

test("the probes are told when the worker will abandon the capture, so the Tab walk can stop first (A11-1071)", async () => {
  reset();
  await captureWithNvda("http://127.0.0.1/", { abandonsAtMs: 1_234_567 });
  assert.equal(world.abandonsAtMs, 1_234_567);
});

test("how a press is waited for reaches the probes, and each press's mark reaches the diagnostics (A11-1049)", async () => {
  reset();
  await captureWithNvda("http://127.0.0.1/", {});
  assert.deepEqual(world.press, { signals: false, checkMs: 0 });
  const result = await captureWithNvda("http://127.0.0.1/", { pressEnd: "signals", pressEndCheckMs: 300 }) as { diagnostics: { event: string }[] };
  assert.deepEqual(world.press, { signals: true, checkMs: 300 });
  assert.ok(result.diagnostics.some((mark) => mark.event === "pressWait"));
});
