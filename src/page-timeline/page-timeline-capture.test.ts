/**
 * A11-1138: `captureWithNvda` itself starts the page timeline before the navigation and writes its mark before the browser
 * closes, on success and on failure, and with the option off it makes no DevTools call. The capture's phases run for real
 * over a stubbed page, screen reader and probes; the DevTools socket is the only recorder.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as capturePure from "../capture-pure.ts" with { rstest: "importActual" };

import { captureWithNvda } from "../capture-core.ts";

const world = rs.hoisted(() => ({ calls: [] as string[], failProbes: false, failServed: false }));

rs.mock("./devtools.ts", () => ({
  openDevtools: async (_port: number, onEvent: (method: string, params: object) => void) => ({
    close: () => undefined,
    send: async (method: string) => {
      world.calls.push(method);
      if (method === "Performance.getMetrics") return { metrics: [{ name: "Timestamp", value: 1 }] };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Runtime.evaluate") return { result: { objectId: "o" } };
      if (method === "DOM.getDocument") return { root: { nodeType: 9, nodeName: "#document", backendNodeId: 1 } };
      if (method === "DOMDebugger.getEventListeners") return { listeners: [] };
      if (method === "Tracing.end") onEvent("Tracing.tracingComplete", { dataLossOccurred: false });
      return {};
    },
  }),
}));
rs.mock("../capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async (_url: string, _diag: unknown, { recorder }: { recorder: { beforeNavigation: () => Promise<void> } | null }) => {
    await recorder?.beforeNavigation();
    world.calls.push("navigate");
    return {};
  },
  openFrozenPage: async () => ({ browser: {}, guard: null }),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => { if (world.failServed) throw new Error("not served"); },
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
  stopAndCleanup: async () => { world.calls.push("closeBrowser"); },
  endCaptureProfile: async () => { world.calls.push("closeBrowser"); },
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
  navigateByStructureThenAudit: async ({ diag }: { diag: { mark: (event: string, info?: object) => void } }) => {
    diag.mark("sweep", {});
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
  CDP_PORT: 9222,
    readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: false, targetMatch: "matched" }),
  collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
}));

const reset = () => { Object.assign(world, { calls: [], failProbes: false, failServed: false }); };
type Result = { diagnostics: { event: string; error?: string | null }[] };
const devtools = () => world.calls.filter((call) => call.includes("."));
const before = (first: string, then: string) => assert.ok(world.calls.indexOf(first) >= 0 && world.calls.indexOf(first) < world.calls.indexOf(then), world.calls.join(" "));

test("with the option off a capture makes no DevTools call and has no mark", async () => {
  reset();
  const result = await captureWithNvda("http://127.0.0.1/", {}) as unknown as Result;
  assert.deepEqual(devtools(), []);
  assert.ok(!result.diagnostics.some((mark) => mark.event === "pageTimeline"));
});

test("with it on the recorder starts before the navigation, lists at the capture's marks and writes before the browser closes", async () => {
  reset();
  const result = await captureWithNvda("http://127.0.0.1/", { pageTimeline: true }) as unknown as Result;
  before("Tracing.start", "navigate");
  before("Tracing.end", "closeBrowser");
  assert.deepEqual(result.diagnostics.filter((mark) => mark.event === "pageTimeline").map((mark) => mark.error), [null]);
  // At `documentReady` and at the end, never at `sweep`, which has keys right behind it.
  assert.equal(world.calls.filter((call) => call === "DOM.getDocument").length, 2);
});

test("a capture that fails in the probes, or before the page is read, keeps its timeline", async () => {
  for (const failure of ["failProbes", "failServed"] as const) {
    reset();
    world[failure] = true;
    const sink: { event: string }[] = [];
    await assert.rejects(captureWithNvda("http://127.0.0.1/", { pageTimeline: true, diagnosticsSink: sink }), /probes failed|not served/);
    assert.ok(sink.some((mark) => mark.event === "pageTimeline"), failure);
    before("Tracing.end", "closeBrowser");
  }
});

test("a capture asked for a timeline of a login is refused before anything is opened", async () => {
  reset();
  await assert.rejects(captureWithNvda("http://127.0.0.1/", { pageTimeline: true, auth: {} as never }), /combined with auth/);
  assert.deepEqual(world.calls, []);
});
