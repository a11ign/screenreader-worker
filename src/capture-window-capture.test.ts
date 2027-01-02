/**
 * A11-1262: `captureWithNvda` itself reads the viewport again after the probes, and says when a size changed. The page,
 * screen reader and probes are stubs; its own file, because the module mocks are per file.
 */
import assert from "node:assert/strict";

import { rs, test } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };
import { viewportFromMarks } from "./capture-pure.ts";
import type { Diag, Mark } from "./capture-window.types.ts";
import type { CaptureRecord, ProbeContext } from "./capture-window-capture.types.ts";

const world = rs.hoisted(() => ({ sized: 948, heights: [] as number[] }));

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async (_url: string, diag: Diag) => {
    diag.mark("windowSized", { ok: true, innerWidth: 1912, innerHeight: world.sized });
    return {};
  },
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async () => false,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async () => "Title",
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
  navigateByStructureThenAudit: async ({ diag }: ProbeContext) => {
    diag.mark("probes");
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1912, innerHeight: world.heights.shift(), devicePixelRatio: 1, targetMatch: "matched" }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
  installFocusEventLog: async () => undefined,
  tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/",
  readOpenDialog: async () => null,
  installDocumentWatches: async () => ({ installed: false, targetMatch: "matched" }),
  readLiveTextSnapshot: async () => null,
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
}));

async function capture({ sized, end }: Record<"sized" | "end", number>) {
  Object.assign(world, { sized, heights: [948, end] });
  const { diagnostics } = await captureWithNvda("http://127.0.0.1/", {}) as CaptureRecord;
  return { diagnostics, events: diagnostics.map((mark) => mark.event) };
}
const changes = (marks: Mark[]) => marks.filter((mark) => mark.event === "viewportChanged")
  .map((mark) => [mark.between, (mark.from as Mark).innerHeight, (mark.to as Mark).innerHeight]);

test("the end reading comes after the probes and before done, and one size throughout is marked the same", async () => {
  const { diagnostics, events } = await capture({ sized: 948, end: 948 });
  const at = events.indexOf("viewportAtEnd");
  assert.ok(events.indexOf("probes") < at && at < events.indexOf("done"), events.join(", "));
  assert.equal(diagnostics[at]?.same, true);
  assert.equal(diagnostics[at]?.innerHeight, 948);
  assert.deepEqual(changes(diagnostics), []);
});

test("a size that changed during the capture is said, and the record keeps the first reading's", async () => {
  const { diagnostics } = await capture({ sized: 948, end: 988 });
  assert.equal(diagnostics.find((mark) => mark.event === "viewportAtEnd")?.same, false);
  assert.deepEqual(changes(diagnostics), [["start and end", 948, 988]]);
  assert.equal(viewportFromMarks(diagnostics).innerHeight, 948);
});

test("a page read at another size than the window was sized to is said", async () => {
  const { diagnostics } = await capture({ sized: 914, end: 948 });
  assert.deepEqual(changes(diagnostics), [["opening and start", 914, 948]]);
});
