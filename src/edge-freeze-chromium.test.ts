// A11-1161: A FROZEN BROWSER, FOR REAL. `captureWithNvda` runs with the real browser-session (CDP), the real reload and the real watch, over a real
// Chromium that is stopped with SIGSTOP (alive, its port silent) or killed. Only what needs Windows is stubbed: the screen reader, the probes and the
// look at the window thread. The times are short; the real ones are asserted in `edge-freeze.test.ts`.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, and on Windows, which has no SIGSTOP.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };

import { calmPage, currentPageUrl, navigateExisting, tabbableCount } from "./browser-session.ts";
import { captureWithNvda } from "./capture-core.ts";
import { FAULT } from "./capture-faults.ts";
import { armEdgeWatch, askDevToolsList, createEdgeWatch, watchAttempt } from "./edge-freeze.ts";
import { chromiumPath, connect, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { reloadBeforeWalk } from "./walk-start-reload.ts";

const world = rs.hoisted(() => {
  const port = Number(process.env.A11Y_CDP_PORT);
  return {
    port, url: "", browser: null as unknown, profile: "",
    /** What the stand-in probes do to the browser, as its forced reload is waiting for the page. */
    during: null as null | ((child: unknown) => void),
    marks: [] as { event: string; info?: unknown }[],
    reloadRecord: null as unknown,
    stoppedInReload: false,
  };
});

async function startChromium(): Promise<ChildProcess> {
  const chromium = (await chromiumPath())!;
  world.profile = mkdtempSync(join(tmpdir(), "edge-freeze-"));
  const child = spawn(chromium, [
    ...(chromium.includes("headless") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${world.port}`, `--user-data-dir=${world.profile}`, "about:blank",
  ], { stdio: "ignore" });
  await until("Chromium's debugging port", 20_000, () => fetch(`http://127.0.0.1:${world.port}/json/version`).then((r) => r.ok, () => false));
  return child;
}

rs.mock("./capture-setup.ts", () => ({
  ...captureSetup,
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => {
    const child = await startChromium();
    world.browser = child;
    armEdgeWatch(child, (event, info) => { world.marks.push({ event, info }); });
    const cdp = await connect(world.port);
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: world.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
    cdp.close();
    return child;
  },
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
  stopAndCleanup: async () => undefined,
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => {
    const child = world.browser as ChildProcess;
    const during = world.during;
    // The next request for the page is the reload's.
    if (during) onPageRequest = () => { world.stoppedInReload = true; during(child); };
    world.reloadRecord = await reloadBeforeWalk({ count: await tabbableCount(), url: await currentPageUrl() }, {
      tabbableCount, currentPageUrl, navigate: navigateExisting, settle: async () => undefined, prepare: async () => undefined, calm: calmPage,
      installFocusListener: async () => ({ installed: true }), installDialogWatch: async () => ({ installed: true }), installPageWatch: async () => undefined,
      refreshBuffer: async () => undefined, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now,
    }, { force: true });
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));

/** What the next request for the page does before it is answered. */
let onPageRequest: (() => void) | null = null;

async function page(script = ""): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/") { const act = onPageRequest; onPageRequest = null; act?.(); }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<title>Shop</title><h1>Shop</h1><a href="#a">Link one</a>${script}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

const LOOK = { ok: true as const, ms: 1, hung: true, chain: [], cycle: false, endsAt: null };

async function watchedCapture(
  { during, script, look = async () => LOOK, silenceMs = 2_000 }:
  { during: typeof world.during; script?: string; look?: (child: ChildProcess) => Promise<typeof LOOK>; silenceMs?: number },
  run: (capture: Promise<{ transcript: string[] }>) => Promise<void>,
) {
  const site = await page(script);
  Object.assign(world, { url: site.url, during, browser: null, marks: [], reloadRecord: null, stoppedInReload: false });
  onPageRequest = null;
  const watch = createEdgeWatch({ askList: askDevToolsList(world.port), look: () => look(world.browser as ChildProcess), askEveryMs: 100, silenceMs });
  const attempt = captureWithNvda(site.url, {});
  try {
    await run(watchAttempt(watch, attempt));
  } finally {
    // The stopped or killed browser lets the attempt end.
    (world.browser as ChildProcess | null)?.kill("SIGKILL");
    await attempt.catch(() => undefined);
    if (world.profile) rmSync(world.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await site.close();
  }
}

const skip = SKIP || (process.platform === "win32" ? "Windows has no SIGSTOP" : false);
const opts = { timeout: 90_000 };
const browserTest = test.skipIf(Boolean(skip));
const stopBrowser = (child: unknown) => { (child as ChildProcess).kill("SIGSTOP"); };
const frozenMarks = () => world.marks.filter((mark) => mark.event === "edgeFrozen");
const describeReload = () => `stopped in the reload: ${world.stoppedInReload}; the reload's record: ${JSON.stringify(world.reloadRecord)}`;

async function assertEndsFrozen(capture: Promise<unknown>) {
  try {
    await assert.rejects(capture, { code: FAULT.EDGE_FROZEN });
  } catch (error) {
    throw new Error(`${(error as Error).message}; ${describeReload()}`, { cause: error });
  }
}

browserTest("a browser stopped in the forced reload ends the capture as edge-frozen, with its mark", opts, async () => {
  await watchedCapture({ during: stopBrowser }, async (capture) => {
    const startedAt = Date.now();
    await assertEndsFrozen(capture);
    assert.ok(world.stoppedInReload, describeReload());
    assert.ok(Date.now() - startedAt < 30_000);
    assert.equal(frozenMarks().length, 1);
    assert.deepEqual((frozenMarks()[0]!.info as { look: unknown }).look, LOOK);
  });
});

browserTest("a browser killed during the silence is lost, not frozen", opts, async () => {
  const during = (child: unknown) => { stopBrowser(child); setTimeout(() => (child as ChildProcess).kill("SIGKILL"), 500); };
  await watchedCapture({ during }, async (capture) => {
    await assert.rejects(capture, { code: FAULT.BROWSER_LOST });
    assert.deepEqual(frozenMarks(), []);
  });
});

browserTest("a browser killed during the look is lost, not frozen", opts, async () => {
  const look = async (child: ChildProcess) => {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
    return LOOK;
  };
  await watchedCapture({ during: stopBrowser, look }, async (capture) => {
    await assert.rejects(capture, { code: FAULT.BROWSER_LOST });
    assert.deepEqual(frozenMarks(), []);
  });
});

browserTest("a browser that goes on inside the limit marks nothing, and the capture is answered", opts, async () => {
  const during = (child: unknown) => { stopBrowser(child); setTimeout(() => (child as ChildProcess).kill("SIGCONT"), 700); };
  await watchedCapture({ during }, async (capture) => {
    assert.deepEqual((await capture).transcript, ["Title", "heading, Shop"]);
    assert.ok(world.stoppedInReload, describeReload());
    assert.deepEqual(frozenMarks(), []);
  });
});

browserTest("a page whose own script is busy marks nothing", opts, async () => {
  const script = "<script>addEventListener('load', () => setTimeout(() => { const end = Date.now() + 1200; while (Date.now() < end); }, 0))</script>";
  // The page is busy for longer than the silence that would count.
  await watchedCapture({ during: null, script, silenceMs: 800 }, async (capture) => {
    assert.deepEqual((await capture).transcript, ["Title", "heading, Shop"]);
    assert.deepEqual(frozenMarks(), []);
  });
});
