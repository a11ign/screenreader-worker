// A11-1151: A CAPTURE WHOSE BROWSER IS LOST IS NOT ANSWERED. `captureWithNvda` runs for real, with the real browser-session (CDP), the real reload
// and the real check before the answer, over a real Chromium that is killed. Only what needs Windows is stubbed: the screen reader and the probes.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do. The hung browser's tests need none.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };

import { browserAnswers, calmPage, currentPageUrl, navigateExisting, tabbableCount } from "./browser-session.ts";
import { captureWithNvda } from "./capture-core.ts";
import { FAULT } from "./capture-faults.ts";
import { chromiumPath, connect, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { reloadBeforeWalk } from "./walk-start-reload.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + ((process.pid + 7) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return {
    port, url: "", browser: null as unknown, profile: "",
    /** What the stand-in probes do to the browser. */
    lose: "never" as "never" | "during-reload" | "after-reload",
    reloadError: null as string | null, probesEnded: false,
    onPageRequest: undefined as (() => boolean) | undefined,
  };
});

async function startChromium(): Promise<ChildProcess> {
  const chromium = (await chromiumPath())!;
  world.profile = mkdtempSync(join(tmpdir(), "browser-ends-"));
  const child = spawn(chromium, [
    ...(chromium.includes("headless") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${world.port}`, `--user-data-dir=${world.profile}`, "about:blank",
  ], { stdio: "ignore" });
  await until("Chromium's debugging port", 20_000, () => fetch(`http://127.0.0.1:${world.port}/json/version`).then((r) => r.ok, () => false));
  return child;
}

async function kill(child: ChildProcess) {
  const exited = new Promise<void>((resolve) => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", () => resolve()); });
  child.kill("SIGKILL");
  await exited;
}

rs.mock("./capture-setup.ts", () => ({
  ...captureSetup,
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => {
    const child = await startChromium();
    world.browser = child;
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
    // The next request for the page is the reload's: the browser is killed while it waits for an answer that never comes.
    if (world.lose === "during-reload") world.onPageRequest = () => { void kill(child); return false; };
    const record = await reloadBeforeWalk({ count: await tabbableCount(), url: await currentPageUrl() }, {
      tabbableCount, currentPageUrl, navigate: navigateExisting, settle: async () => undefined, prepare: async () => undefined, calm: calmPage,
      installFocusListener: async () => ({ installed: true }), installDialogWatch: async () => ({ installed: true }), installPageWatch: async () => undefined,
      refreshBuffer: async () => undefined, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now,
    }, { force: true });
    world.reloadError = record.error;
    if (world.lose === "after-reload") await kill(child);
    world.probesEnded = true;
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));

async function page(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/" && world.onPageRequest && !world.onPageRequest()) return;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<title>Shop</title><h1>Shop</h1><a href=\"#a\">Link one</a>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

async function withCapture(lose: typeof world.lose, run: (capture: () => Promise<{ transcript: string[] }>) => Promise<void>) {
  const site = await page();
  Object.assign(world, { url: site.url, lose, browser: null, reloadError: null, probesEnded: false, onPageRequest: undefined });
  try {
    await run(() => captureWithNvda(site.url, {}));
  } finally {
    if (world.browser) await kill(world.browser as ChildProcess);
    if (world.profile) rmSync(world.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await site.close();
  }
}

const lost = { code: FAULT.BROWSER_LOST };

test.skipIf(Boolean(SKIP))("a capture whose browser lives to the end is answered", { timeout: 90_000 }, async () => {
  await withCapture("never", async (capture) => {
    assert.deepEqual((await capture()).transcript, ["Title", "heading, Shop"]);
    assert.equal(world.reloadError, null);
  });
});

test.skipIf(Boolean(SKIP))("a browser killed during a forced reload fails the capture there, as browser-lost", { timeout: 90_000 }, async () => {
  await withCapture("during-reload", async (capture) => {
    await assert.rejects(capture(), lost);
    assert.equal(world.probesEnded, false, "nothing runs after the load that lost the browser");
  });
});

test.skipIf(Boolean(SKIP))("a browser killed after the last reload is caught by the check before the answer", { timeout: 90_000 }, async () => {
  await withCapture("after-reload", async (capture) => {
    await assert.rejects(capture(), { ...lost, message: /ended \(signal SIGKILL\)/ });
    assert.equal(world.probesEnded, true);
    assert.equal(world.reloadError, null);
  });
});

/** A stand-in for the DevTools port whose `/json/list` answers after `delayMs`, or never. */
async function devtools(delayMs: number | null) {
  const asked = { count: 0 };
  const server: Server = createServer((_req, res) => {
    asked.count += 1;
    if (delayMs !== null) setTimeout(() => { res.writeHead(200); res.end("[]"); }, delayMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    asked, port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

const marks: { event: string; info?: object }[] = [];
const diag = { mark: (event: string, info?: object) => { marks.push({ event, info }); } };
const running = { exitCode: null, signalCode: null };

test("a browser that lives and answers nothing is lost, after every attempt", { timeout: 30_000 }, async () => {
  const port = await devtools(null);
  try {
    const answers = () => browserAnswers({ port: port.port, timeoutMs: 100, retryMs: 10 });
    await assert.rejects(captureSetup.failIfBrowserLost(running, diag, answers), { ...lost, message: /no longer answers/ });
    assert.equal(port.asked.count, 3);
    assert.deepEqual(marks.at(-1), { event: "browserLost", info: { ended: false } });
    // A browser with no process handle is judged by the port alone.
    await assert.rejects(captureSetup.failIfBrowserLost(null, diag, answers), lost);
  } finally {
    await port.close();
  }
});

test("a browser that answers late, inside the limit, is not lost", { timeout: 30_000 }, async () => {
  const port = await devtools(100);
  try {
    await captureSetup.failIfBrowserLost(running, diag, () => browserAnswers({ port: port.port, timeoutMs: 5_000, retryMs: 10 }));
    assert.equal(port.asked.count, 1);
  } finally {
    await port.close();
  }
});

test("a process that has ended is lost with its code whatever answers on the port", async () => {
  await assert.rejects(captureSetup.failIfBrowserLost({ exitCode: -1073741819, signalCode: null }, diag, async () => true),
    { ...lost, message: /ended \(exit code 0xc0000005\)/ });
  // A signal is named too, and a process that has ended is not waited on: its port is never asked.
  let asked = 0;
  await assert.rejects(captureSetup.failIfBrowserLost({ exitCode: null, signalCode: "SIGKILL" }, diag, async () => { asked += 1; return true; }),
    { ...lost, message: /ended \(signal SIGKILL\)/ });
  assert.equal(asked, 0);
  // Ended while it was being asked: the answer it gave on the way does not count.
  const going = { exitCode: null as number | null, signalCode: null };
  await assert.rejects(captureSetup.failIfBrowserLost(going, diag, async () => { going.exitCode = 0; return true; }), lost);
});
