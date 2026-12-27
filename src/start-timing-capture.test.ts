// A11-1046: what `captureWithNvda` does with `timeStart`. A timed start is a start, NVDA with a debug log is not kept,
// and the capture says its total is not a speed figure. The browser and screen reader are stubs, as they are for the
// dialog watch's capture test.
import { expect, rs, test } from "@rstest/core";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };

import { captureWithNvda } from "./capture-core.ts";

const world = rs.hoisted(() => ({ starts: [] as unknown[], cleanups: [] as { keepScreenReader?: boolean }[] }));

rs.mock("./capture-setup.ts", () => ({
  reuseBrowserFor: () => false,
  openPage: async () => ({}),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async (_diag: unknown, options: unknown) => { world.starts.push(options); return true; },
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
  stopAndCleanup: async (_diag: unknown, _browser: unknown, options: { keepScreenReader?: boolean }) => { world.cleanups.push(options); },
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
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => ({ structure: {}, interaction: {}, media: null, formInputs: null, observed: {} }),
}));
rs.mock("./browser-session.ts", () => ({
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined,
  installFocusEventLog: async () => undefined,
  tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/",
  readOpenDialog: async () => null,
  installDialogWatch: async () => ({ installed: false, targetMatch: "matched" }),
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
}));

test.each([
  ["a timed capture", true, { reuse: false, timeStart: true }, false],
  ["an ordinary capture", undefined, { reuse: true, timeStart: false }, true],
])("%s: how NVDA is started and whether it is kept", async (_name, timeStart, start, kept) => {
  Object.assign(world, { starts: [], cleanups: [] });
  const result = await captureWithNvda("http://127.0.0.1/", { reuseScreenReader: true, timeStart }) as { diagnostics: { event: string }[] };
  expect(world.starts).toEqual([{ ...start, backend: "guidepup" }]);
  expect(world.cleanups.map((c) => c.keepScreenReader)).toEqual([kept]);
  const said = result.diagnostics.find((mark) => mark.event === "timeStart");
  if (timeStart) expect(said).toMatchObject({ nvdaLogLevel: "DEBUG", totalIsNotASpeedFigure: true });
  else expect(said).toBeUndefined();
});
