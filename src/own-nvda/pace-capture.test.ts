// A11-1126: `captureWithNvda` itself runs its phases at the request's `ownPace`, and ends the pace with the capture. The
// capture's phases run for real over a stubbed page, screen reader and probes, as in `dialog-watch-capture-core.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as capturePure from "../capture-pure.ts" with { rstest: "importActual" };

import { captureWithNvda } from "../capture-core.ts";
import { runningPace } from "./pace.ts";

const world = rs.hoisted(() => ({ holdAtProbes: null as number | null, failProbes: false }));

rs.mock("../capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => ({}),
  openFrozenPage: async () => ({ browser: {}, guard: null }),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("pageSettled", { waitedMs: 0 }); },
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
rs.mock("../pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("../capture-pure.ts", () => ({
  ...capturePure,
  failIfScreenReaderIsMute: () => undefined,
  failIfCaptureIsOnWrongWindow: () => undefined,
  screenReaderWasSilentAtStart: () => false,
}));
rs.mock("../structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("../read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("../ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("../capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => {
    world.holdAtProbes = runningPace()?.nextKeyHoldMs() ?? null;
    if (world.failProbes) throw new Error("probes failed");
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));
rs.mock("../browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
  installFocusEventLog: async () => undefined,
  tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/",
  readOpenDialog: async () => null,
  installDialogWatch: async () => ({ installed: false, targetMatch: "matched" }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: false, targetMatch: "matched" }),
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
}));

const ownPace = { checkpoints: [{ event: "pageSettled", nth: 1, ageMs: 500_000, spanMs: 0, keys: 0 }, { event: "never", nth: 1, ageMs: 0, spanMs: 0, keys: 0 }] };
type Result = { diagnostics: { event: string; missing?: unknown; checkpoints?: unknown[] }[] };
const run = (opts: object) => captureWithNvda("http://127.0.0.1/", opts) as Promise<Result>;

test("a capture with `ownPace` is paced by its own marks, records it, and ends the pace", async () => {
  const result = await run({ ownPace });
  assert.ok(world.holdAtProbes! > 400_000, `${world.holdAtProbes}`);
  assert.equal(runningPace(), null);
  const mark = result.diagnostics.find((entry) => entry.event === "ownPace")!;
  assert.equal(mark.checkpoints!.length, 1);
  assert.deepEqual(mark.missing, [{ event: "never", nth: 1 }]);
});

test("a capture that fails ends its pace and still records it; one without the field has none", async () => {
  world.failProbes = true;
  const diagnosticsSink: { event: string }[] = [];
  await assert.rejects(run({ ownPace, diagnosticsSink }), /probes failed/);
  assert.equal(runningPace(), null);
  assert.ok(diagnosticsSink.some((entry) => entry.event === "ownPace"));
  world.failProbes = false;
  const result = await run({});
  assert.equal(world.holdAtProbes, null);
  assert.ok(result.diagnostics.every((entry) => entry.event !== "ownPace"));
});
