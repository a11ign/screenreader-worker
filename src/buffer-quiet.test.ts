// A11-969: the wait for a quiet buffer, through our NVDA's session over the fake add-on, and where a capture takes it.
import { afterAll, beforeAll, describe, expect, rs, test } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };
import * as actualSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as actualSession from "./own-nvda/session.ts" with { rstest: "importActual" };
import { BUFFER_QUIET } from "./buffer-quiet.ts";
import { captureWithNvda } from "./capture-core.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { buffer, bufferChange, FakeAddon } from "./own-nvda/fake-addon.ts";

/** Keys and calls of one capture, in order, from either backend. */
const calls = rs.hoisted(() => [] as string[]);
/** A modal the page opens during our NVDA's wait, when a test asks for one. */
const page = rs.hoisted(() => ({ opensInWait: false, modalOpen: false }));

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {}, start: async () => undefined, stop: async () => undefined,
    press: async (key: string) => { calls.push(key); }, spokenPhraseLog: async () => [], lastSpokenPhrase: async () => "",
    clearSpokenPhraseLog: async () => undefined,
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ...actualSession,
  ownNvdaSession: () => ({
    start: async () => undefined, stop: async () => undefined, beginCapture: () => undefined, endCapture: () => undefined, record: () => ({}), fault: () => null,
    getSettings: () => null, spokenPhraseLog: async () => [], lastSpokenPhrase: async () => "", clearSpokenPhraseLog: async () => undefined,
    press: async (key: string) => { calls.push(key); },
    documentFocus: { mode: async () => { calls.push("document"); return "browse"; } },
    quietBuffer: async () => { calls.push("wait"); page.modalOpen = page.opensInWait; return { endedBy: "quiet", waitedMs: 6000, changes: 0, lastChangeMs: null, buffer: "ready" }; },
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
  refreshBrowseBuffer: async () => { calls.push("refresh"); return { documentReplaced: false }; },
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
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => ({ structure: {}, interaction: {}, media: null, formInputs: null, observed: {} }),
}));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null, installFocusEventLog: async () => undefined, tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/", readOpenDialog: async () => ({ open: page.modalOpen, name: page.modalOpen ? "Join our list" : null }),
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

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const QUIET_MS = 100;
const CEILING_MS = 300;

/** A session whose buffer NVDA reported ready before the wait, and the wait on it, with `during` sent while it runs. */
async function waited(during: (addon: FakeAddon) => void = () => undefined, before = [buffer("ready")]) {
  const addon = new FakeAddon();
  const session = actualSession.ownNvdaSession(OPTIONS, { start: addon.start, bounds: { bufferQuietMs: QUIET_MS, bufferCeilingMs: CEILING_MS } });
  await session.start();
  for (const event of before) addon.send(event);
  await new Promise((resolve) => setImmediate(resolve));
  const waiting = session.quietBuffer!();
  during(addon);
  return waiting;
}

describe("the wait for a quiet buffer", () => {
  test("the numbers are 6 s of quiet and a 12 s ceiling", () => {
    expect(BUFFER_QUIET).toEqual({ quietMs: 6_000, ceilingMs: 12_000 });
  });

  test("a still buffer ends it at the quiet time; an update from before it does not count", async () => {
    const wait = await waited(undefined, [buffer("ready"), bufferChange()]);
    expect(wait).toMatchObject({ endedBy: "quiet", changes: 0, lastChangeMs: null, buffer: "ready" });
    expect(wait.waitedMs).toBeGreaterThanOrEqual(QUIET_MS);
    expect(wait.waitedMs).toBeLessThan(CEILING_MS);
  });

  test("a late change starts the quiet time again; another document's does not", async () => {
    const wait = await waited((addon) => {
      setTimeout(() => addon.send(bufferChange()), 60);
      setTimeout(() => addon.send(bufferChange(7)), 130);
    });
    expect(wait).toMatchObject({ endedBy: "quiet", changes: 1 });
    expect(wait.waitedMs).toBeGreaterThanOrEqual(wait.lastChangeMs! + QUIET_MS);
    expect(wait.waitedMs).toBeLessThan(130 + QUIET_MS);
  });

  test("a buffer that never stops ends at the ceiling", async () => {
    let timer: NodeJS.Timeout | undefined;
    const wait = await waited((addon) => { timer = setInterval(() => addon.send(bufferChange()), 30); });
    clearInterval(timer);
    expect(wait).toMatchObject({ endedBy: "ceiling", buffer: "ready" });
    expect(wait.changes).toBeGreaterThan(3);
    expect(wait.waitedMs).toBeGreaterThanOrEqual(CEILING_MS);
  });

  test("a new document in the middle starts the quiet time again, from when it is ready", async () => {
    const wait = await waited((addon) => {
      setTimeout(() => addon.send(buffer("loading", 2)), 50);
      setTimeout(() => addon.send(buffer("ready", 2)), 140);
    });
    expect(wait).toMatchObject({ endedBy: "quiet", buffer: "ready" });
    expect(wait.waitedMs).toBeGreaterThanOrEqual(140 + QUIET_MS - 5);
  });

  test("with no document it waits for one up to the ceiling", async () => {
    const wait = await waited(undefined, []);
    expect(wait).toMatchObject({ endedBy: "ceiling", buffer: "none" });
    expect(wait.waitedMs).toBeGreaterThanOrEqual(CEILING_MS);
  });

  test("a build whose hello has no bufferChanges is refused by name, and the session is faulted", async () => {
    const addon = new FakeAddon();
    addon.sendsBufferChanges = false;
    const session = actualSession.ownNvdaSession(OPTIONS, { start: addon.start });
    const error = await session.start().then(() => null, (e: unknown) => e);
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
    expect(faultCode(session.fault())).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });
});

async function capture(screenReaderBackend: "own" | "guidepup") {
  calls.length = 0;
  page.modalOpen = false;
  const result = await captureWithNvda("http://127.0.0.1/", { screenReaderBackend });
  const marks = result.diagnostics as { event: string; endedBy?: string; waitedMs?: number }[];
  return { calls: [...calls], waits: marks.filter((mark) => mark.event === "bufferQuiet") };
}

describe("where a capture waits", () => {
  test("our NVDA: after the refresh and before Escape and Control+Home, and marked; the document is asked about first (A11-973)", async () => {
    const own = await capture("own");
    expect(own.calls).toEqual(["document", "refresh", "wait", "Escape", "Control+Home"]);
    expect(own.waits).toMatchObject([{ endedBy: "quiet", waitedMs: 6000 }]);
  });

  test("a modal that opened during the wait is not closed by the first anchor's Escape", async () => {
    page.opensInWait = true;
    try {
      const own = await capture("own");
      expect(own.calls).toEqual(["document", "refresh", "wait", "Control+Home"]);
      expect(own.waits).toMatchObject([{ modalOpened: true }]);
    } finally {
      page.opensInWait = false;
    }
  });

  test("guidepup: no wait, no key and no mark", async () => {
    const guidepup = await capture("guidepup");
    expect(guidepup.calls).toEqual(["refresh", "Escape", "Control+Home"]);
    expect(guidepup.waits).toEqual([]);
  });
});
