// A11-1046: what `captureWithNvda` does with `timeStart`, and when it ends what it started. A timed start says so,
// and the capture says its total is not a speed figure. The browser and screen reader are stubs, as they are for the
// dialog watch's capture test.
import { expect, rs, test } from "@rstest/core";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };

import { captureWithNvda } from "./capture-core.ts";
import { readingWith } from "./screen-reader-backend.ts";

const world = rs.hoisted(() => ({ order: [] as string[], starts: [] as unknown[], opened: [] as unknown[], cleanups: [] as string[], probes: [] as { loadBeforeEveryProbe?: boolean }[] }));

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => { world.cleanups.push("after the answer"); },
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, partsMs: {} }),
  openPage: async (_url: string, _diag: unknown, { treeRecording, beforeBrowser }: { treeRecording: boolean; beforeBrowser: () => Promise<void> }) => {
    world.opened.push(treeRecording);
    await beforeBrowser();
    world.order.push("browser");
    return {};
  },
  endPreparedStart: async (why: string) => { world.order.push(`end prepared: ${why}`); },
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async (_diag: unknown, options: unknown) => { world.starts.push(options); world.order.push("reader"); return "new"; },
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); return "Title"; },
  requestedPageTitle: async () => null,
  refreshBrowseBuffer: async () => undefined,
  anchorToTop: async () => undefined,
  markBufferQuiet: async () => undefined,
  markDocumentFocus: async () => undefined,
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => ["Title"],
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => { world.cleanups.push("before the answer"); },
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
  navigateByStructureThenAudit: async (options: { loadBeforeEveryProbe?: boolean }) => {
    world.probes.push(options);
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
  installDialogWatch: async () => ({ installed: false, targetMatch: "matched" }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: false, targetMatch: "matched" }),
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
}));

test.each([
  ["a timed capture", true, false, "before the answer"],
  ["an ordinary capture", undefined, false, "before the answer"],
  ["a capture whose caller ends it after answering", undefined, true, "after the answer"],
])("%s: how NVDA is started and when it is ended", async (_name, timeStart, finishAfterAnswer, ended) => {
  Object.assign(world, { order: [], starts: [], cleanups: [] });
  const result = await captureWithNvda("http://127.0.0.1/", { timeStart, finishAfterAnswer }) as { diagnostics: { event: string }[] };
  expect(world.starts).toEqual([{ timeStart: !!timeStart, backend: "own", treeRecording: false }]);
  expect(world.cleanups).toEqual([ended]);
  // A timed start has to be a start, and before Edge: a prepared pair is ended first.
  expect(world.order).toEqual([...(timeStart ? ["end prepared: a timed start"] : []), "reader", "browser"]);
  const said = result.diagnostics.find((mark) => mark.event === "timeStart");
  if (timeStart) expect(said).toMatchObject({ nvdaLogLevel: "DEBUG", totalIsNotASpeedFigure: true });
  else expect(said).toBeUndefined();
});

test.each([[true, true], [undefined, false]])("loadBeforeEveryProbe %s: the probes are told %s (A11-1046)", async (asked, told) => {
  Object.assign(world, { probes: [] });
  await captureWithNvda("http://127.0.0.1/", { loadBeforeEveryProbe: asked });
  expect(world.probes[0]!.loadBeforeEveryProbe).toBe(told);
});

test("a capture asked for the tree record says so to the start it takes and the one it makes (A11-1258)", async () => {
  Object.assign(world, { order: [], starts: [], opened: [] });
  await captureWithNvda("http://127.0.0.1/", { ownTreeRecording: true });
  expect(world.opened).toEqual([true]);
  expect(world.starts).toEqual([{ timeStart: false, backend: "own", treeRecording: true }]);
});

test("a capture asked for the tree record has our session collect the order of events, and no other capture does (A11-1296)", async () => {
  const asked: unknown[] = [];
  const optionsAfter = async (request: Parameters<typeof captureWithNvda>[1]) => {
    await captureWithNvda("http://127.0.0.1/", request);
    readingWith({ beginCapture: (options: unknown) => { asked.push(options); } } as never);
    readingWith(null);
  };
  await optionsAfter({ ownTreeRecording: true });
  await optionsAfter({ ownTreeRecording: false });
  expect(asked).toEqual([expect.objectContaining({ treeRecording: true }), expect.not.objectContaining({ treeRecording: expect.anything() })]);
});
