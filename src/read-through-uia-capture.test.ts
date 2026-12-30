// A11-1046: the capture itself fails a UIA read, with the real check, on each backend's signal.
import { afterAll, beforeAll, beforeEach, describe, expect, rs, test } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };
import * as actualSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as actualSession from "./own-nvda/session.ts" with { rstest: "importActual" };
import { captureWithNvda } from "./capture-core.ts";
import { readingWith } from "./screen-reader-backend.ts";
import { faultCode, FAULT } from "./capture-faults.ts";

/** What the capture's sweeps heard for the frame key, and what our add-on said the documents were read through. */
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
  finishLater: () => undefined,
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
  readWithRetry: async () => ["Title", "heading, Shop"],
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./capture-pure.ts", () => ({
  ...capturePure, failIfScreenReaderIsMute: () => undefined, failIfCaptureIsOnWrongWindow: () => undefined, screenReaderWasSilentAtStart: () => false,
}));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => ({ structure: { frames: read.frames }, interaction: {}, media: null, formInputs: null, observed: {} }),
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

const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(() => {
  writeFileSync(join(dir, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", dir);
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  read.frames = [];
  read.apis = [];
});

const capture = (screenReaderBackend: "own" | "guidepup") => captureWithNvda("http://127.0.0.1/", { screenReaderBackend });
const faultOf = (screenReaderBackend: "own" | "guidepup") => capture(screenReaderBackend).then(() => null, (error: unknown) => faultCode(error));

describe("a capture NVDA read through UIA fails", () => {
  test.each(["guidepup", "own"] as const)("%s: NVDA answered the frame key that it is not supported", async (backend) => {
    read.frames = ["Not supported in this document"];
    expect(await faultOf(backend)).toBe(FAULT.READ_THROUGH_UIA);
  });

  test("our add-on said a document was read through UIA, whatever the frames said", async () => {
    read.apis = ["virtualBuffer", "uia"];
    expect(await faultOf("own")).toBe(FAULT.READ_THROUGH_UIA);
  });

  test.each(["guidepup", "own"] as const)("%s: a virtual buffer's capture answers", async (backend) => {
    read.frames = ["frame, Map"];
    read.apis = backend === "own" ? ["virtualBuffer"] : [];
    await expect(capture(backend)).resolves.toMatchObject({ structure: { frames: ["frame, Map"] } });
  });
});

test("the capture hands the request's waits, and its focus place, to our reader (A11-1124)", async () => {
  await captureWithNvda("http://127.0.0.1/", { screenReaderBackend: "own", ownCatchUp: false, ownFocusPlace: "record" });
  // What the capture asked for is what the next session to read with it is given.
  const beginCapture = rs.fn();
  readingWith({ beginCapture } as never);
  expect(beginCapture).toHaveBeenLastCalledWith(expect.objectContaining({ catchUp: false, focusPlace: "record" }));
});
