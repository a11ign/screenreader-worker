// A11-1183: `captureWithNvda` itself with `walkReturnLoop`: the read-through and the probes are not run, and the answer is no reading.
import { expect, rs, test } from "@rstest/core";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };
import * as actualSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as actualSession from "./own-nvda/session.ts" with { rstest: "importActual" };
import { captureWithNvda } from "./capture-core.ts";

const world = rs.hoisted(() => ({ rounds: 0, ended: 0, leftForLater: 0 }));
const read = rs.hoisted(() => ({ frames: [] as string[], apis: [] as string[] }));

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {}, start: async () => undefined, stop: async () => undefined,
    press: async () => undefined, spokenPhraseLog: async () => [], lastSpokenPhrase: async () => "",
    clearSpokenPhraseLog: async () => undefined,
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ...actualSession,
  ownNvdaSession: () => ({
    start: async () => undefined, stop: async () => undefined, beginCapture: () => undefined, endCapture: () => undefined, record: () => ({ documentApis: read.apis }), fault: () => null,
    getSettings: () => null, spokenPhraseLog: async () => [], lastSpokenPhrase: async () => "", clearSpokenPhraseLog: async () => undefined,
    press: async () => undefined,
    documentFocus: { mode: async () => "browse" },
    quietBuffer: async () => ({ endedBy: "quiet", waitedMs: 6000, changes: 0, lastChangeMs: null, buffer: "ready" }),
  }),
}));
rs.mock("./capture-setup.ts", () => ({
  ...actualSetup,
  finishLater: () => { world.leftForLater += 1; },
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async (_url: string, _diag: unknown, { beforeBrowser }: { beforeBrowser: () => Promise<void> }) => { await beforeBrowser(); return {}; },
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); return "Title"; },
  requestedPageTitle: async () => null,
  refreshBrowseBuffer: async () => ({ documentReplaced: false }),
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => { throw new Error("the read-through ran"); },
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => { world.ended += 1; },
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./capture-pure.ts", () => ({
  ...capturePure, failIfScreenReaderIsMute: () => undefined, failIfCaptureIsOnWrongWindow: () => undefined, screenReaderWasSilentAtStart: () => false,
}));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  walkAndReturn: async () => { world.rounds += 1; return { stop: "left-page", by: "reload" }; },
  navigateByStructureThenAudit: async () => { throw new Error("the probes ran"); },
}));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null, installFocusEventLog: async () => undefined, tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/", readOpenDialog: async () => ({ open: false, name: null }),
  installDialogWatch: async () => ({ installed: false, targetMatch: null }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: false, targetMatch: null }),
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
  openPageSession: () => ({ evaluate: async () => ({ hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false }), close: () => undefined }),
}));


test("the loop's capture answers no transcript and says what it is, and its browser is ended before the answer", async () => {
  const answer = await captureWithNvda("http://127.0.0.1/", { walkReturnLoop: { seconds: 1 }, finishAfterAnswer: true, screenReaderBackend: "guidepup" });
  expect(answer).toMatchObject({ transcript: [], diagnosticOnly: "walkReturnLoop" });
  expect(world.rounds).toBeGreaterThan(0);
  expect((answer.diagnostics as { event: string }[]).filter((mark) => mark.event === "walkReturnRound").length).toBe(world.rounds);
  expect((answer.diagnostics as { event: string; transcript?: number }[]).find((mark) => mark.event === "done")?.transcript).toBe(0);
  expect([world.ended, world.leftForLater]).toEqual([1, 0]);
});
